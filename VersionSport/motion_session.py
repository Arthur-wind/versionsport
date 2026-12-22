"""三入口的工作段。协议、图片、用户和计划都不参与评分。见 docs/motion-contract.md。"""
from math import isfinite

from motion_scoring import MAX_FRAME_GAP, SUPPORTED_GAP


def target_fps(exercise):
    # 快速开合需要更密的转折点。静态支撑不要求捕捉屈伸峰值。
    return {"jumping_jack": 6, "plank": 2}.get(exercise, 4)


def record_seconds(exercise, summary):
    if exercise == "plank":
        return summary["final_count"]
    return max(1, int(summary["duration_seconds"] + .5))


def public_summary(summary):
    return {k: summary[k] for k in ("final_count", "avg_score", "duration_seconds")} if summary else None


class VideoClock:
    """优先容器时间戳。无 PTS 的恒帧率视频才按原始帧号恢复时间。"""
    def __init__(self, fps):
        self.fps = fps
        self.origin = None
        self.last = -1
        self.source = None
        self.broken = False

    def read(self, index, pts):
        valid = isinstance(pts, (int, float)) and isfinite(pts) and pts >= 0
        if index == 0:
            self.origin = pts if valid else None
            self.last = 0
            return 0
        relative = round(pts - self.origin) if valid and self.origin is not None else 0
        if self.source is None:
            self.source = "pts" if relative > 0 else "frame_index"
        if self.source == "frame_index":
            if not self.fps:
                self.broken = True
                return None
            expected = round(1000 * index / self.fps)
            if relative != 0 and abs(relative - expected) > 1:
                self.broken = True
                return None
            relative = expected
        if relative <= self.last:
            self.broken = True
            return None
        self.last = relative
        return relative


class MotionSession:
    """每次连接或视频一个实例。工作首帧为零点，质量只使用后端实际处理的观测。"""
    def __init__(self, analyzer, exercise):
        self.analyzer, self.exercise = analyzer, exercise
        self.first = self.last = self.last_valid = None
        self.frames = self.valid = self.occluded = self.unstable = 0
        self.losses = self.interruptions = self.max_gap = self.max_blind = 0
        self.visible = self.required = 0
        self.confidence_sum = self.confidence_frames = 0
        self.in_loss = self.unfinished = self.untimed = False
        self.summary = self.final = None

    def process(self, image, capture_ms, draw=False):
        if self.final is not None:
            raise ValueError("工作段已经结束")
        if capture_ms is None:
            # 旧客户端未提供采集时间只能预览单帧，不按服务器处理速度积分。
            self.untimed = True
            self.analyzer.reset()
            result = self.analyzer.analyze(image, draw=draw, timestamp=0)
            self.summary = None
            result["result_quality"] = self.quality()
            return result
        if (type(capture_ms) is not int or capture_ms < 0 or self.untimed
                or (self.last is not None and capture_ms <= self.last)):
            raise ValueError("采集时间异常")
        if self.first is None:
            self.first = capture_ms
        gap = 0 if self.last is None else capture_ms - self.last
        self.last = capture_ms
        self.max_gap = max(self.max_gap, gap)
        result = self.analyzer.analyze(image, draw=draw, timestamp=(capture_ms - self.first) / 1000)
        self.frames += 1
        q = result.get("capture_quality") or {}
        self.visible += q.get("visible", 0)
        self.required += q.get("required", 0)
        if result.get("chain_confidence") is not None:
            self.confidence_sum += result["chain_confidence"]
            self.confidence_frames += 1
        ok = bool(result.get("pose_detected")) and q.get("visible", 0) >= q.get("required", 1)
        self.occluded += q.get("reason") in ("occluded", "no_person", "out_of_frame")
        self.unstable += result.get("capture_status") == "unstable"
        since = capture_ms - (self.first if self.last_valid is None else self.last_valid)
        if self.in_loss or not ok:
            self.max_blind = max(self.max_blind, since)
        if ok:
            # 中断按连续丢失区间计，不能把每张黑帧都算一次。
            if gap > MAX_FRAME_GAP * 1000 or (self.in_loss and since > SUPPORTED_GAP * 1000):
                self.interruptions += 1
            self.valid += 1
            self.last_valid = capture_ms
            self.in_loss = False
        elif not self.in_loss:
            self.in_loss = True
            self.losses += 1
        reps = getattr(self.analyzer, "reps", None)
        self.unfinished = bool(reps and (reps.peak or reps.pending_peak))
        self.summary = result.get("summary")
        result["result_quality"] = self.quality()
        return result

    def quality(self, *, truncated=False, missing_clock=False):
        span = (self.last - self.first) if self.frames else 0
        valid = self.valid
        coverage = valid / max(1, self.frames)
        fps = 1000 * max(0, valid - 1) / max(1, span)
        target = target_fps(self.exercise)
        blind_tail = 0
        if self.in_loss:
            blind_tail = self.last - (self.first if self.last_valid is None else self.last_valid)
        breaks = self.interruptions + int(blind_tail > SUPPORTED_GAP * 1000)
        reasons = []
        if self.untimed or missing_clock:
            reasons.append("missing_clock")
        if not self.summary:
            reasons.append("no_complete_motion")
        if truncated:
            reasons.append("truncated")
        if self.frames >= 2 and 1000 * max(0, valid - 1) < target * (span - 1):
            reasons.append("low_fps")
        if coverage < .80 or self.max_blind > SUPPORTED_GAP * 1000:
            reasons.append("occlusion")
        if breaks >= 2 or self.losses >= 3:
            reasons.append("frequent_loss")
        if self.max_gap > MAX_FRAME_GAP * 1000:
            reasons.append("long_gap")
        # MM-Fit 独立验证分区的完整深蹲/俯卧撑组，计次准确时有效周期至少占 51%。
        # 超过一个慢周期仍大半段没有闭合动作，宁可展示为参考结果。
        completed_ms = round((self.summary or {}).get("duration_seconds", 0) * 1000)
        sparse = self.exercise in ("squat", "pushup") and span > 6000 and completed_ms * 2 < span
        if self.unfinished or blind_tail > SUPPORTED_GAP * 1000 or sparse:
            reasons.append("incomplete")
        invalid = (not self.summary or self.untimed or missing_clock or truncated or coverage < .5
                   or self.max_blind > MAX_FRAME_GAP * 1000 or fps < target / 2)
        return {
            "status": "unavailable" if invalid else "review" if reasons else "trusted",
            "reasons": reasons,
            "observations": {
                "frames": self.frames, "valid_frames": valid, "span_ms": span,
                "effective_fps": round(fps, 3), "target_fps": target, "coverage": round(coverage, 4),
                "joint_coverage": round(self.visible / max(1, self.required), 4),
                "mean_chain_confidence": (round(self.confidence_sum / self.confidence_frames, 4)
                                          if self.confidence_frames else None),
                "completed_ms": completed_ms,
                "occluded_frames": self.occluded, "unstable_frames": self.unstable,
                "loss_runs": self.losses, "interruptions": breaks, "max_gap_ms": self.max_gap,
                "max_blind_ms": self.max_blind,
            },
        }

    def finish(self, **flags):
        if self.final is None:
            self.final = {"summary": self.summary, "result_quality": self.quality(**flags)}
        return self.final


def trusted(result):
    return bool(result.get("summary") and (result.get("result_quality") or {}).get("status") == "trusted")
