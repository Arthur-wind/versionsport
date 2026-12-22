"""One follow-along websocket carries one uninterrupted segment of one set."""
import secrets
import struct

import cv2
import numpy as np

from follow_scores import credited_centiseconds, issue_receipt
from motion_session import MotionSession, public_summary, trusted


HEADER = struct.Struct("<4sHHIIIHBB")


def decode_header(data):
    if len(data) < HEADER.size:
        raise ValueError("画面不完整")
    tag, w, h, seq, ms, plan, group, work, reserved = HEADER.unpack_from(data)
    if (tag != b"VSF1" or reserved or work not in (0, 1) or not plan or group >= 160
            or not seq or ms > 86_400_000 or not 64 <= min(w, h) <= max(w, h) <= 480
            or w % 2 or h % 2 or len(data) != HEADER.size + w * h * 3 // 2):
        raise ValueError("相机帧格式错误，请重新开启跟练")
    return w, h, seq, ms, plan, group, bool(work)


class FollowStream:
    def __init__(self, key, uid, exercise, analyzer, read_duration):
        self.key, self.uid, self.exercise = key, uid, exercise
        self.analyzer = analyzer
        self.read_duration = read_duration
        self.stream_id = secrets.token_hex(12)
        self.binding = None
        self.seq, self.ms = 0, -1
        self.first_work_ms = None
        self.ready_frames = 0
        self.last_stable = None
        self.session = MotionSession(analyzer, exercise)
        self.deferred = False
        self.final = None

    def negotiate(self):
        if self.first_work_ms is not None or not self.binding:
            raise ValueError("请在定位阶段确认结算方式")
        self.deferred = True

    def _receipt(self, result):
        if not trusted(result):
            return None
        plan, group = self.binding
        return issue_receipt(self.key, self.uid, plan, group, self.exercise, self.stream_id, result["summary"])

    def _credits(self, summary):
        return credited_centiseconds(self.exercise, summary) / 100 if summary else None

    def finish(self, seq):
        if not self.deferred or type(seq) is not int or seq != self.seq:
            raise ValueError("末帧未确认，请重新定位")
        if self.final is None:
            result = self.session.finish()
            self.final = {
                "type": "final_result", "seq": seq, "capture_ms": self.ms,
                "work": self.first_work_ms is not None, "summary": public_summary(result["summary"]),
                "credited_seconds": self._credits(result["summary"]),
                "result_quality": result["result_quality"], "receipt": self._receipt(result),
            }
        return self.final

    def process(self, data):
        if self.final is not None:
            raise ValueError("当前组已结算")
        w, h, seq, ms, plan, group, work = decode_header(data)
        if self.binding is None:
            self.limit_ms = self.read_duration(self.uid, plan, group, self.exercise) * 1000
            self.binding = (plan, group)
        if self.binding != (plan, group) or seq <= self.seq or ms <= self.ms:
            raise ValueError("画面顺序或训练组次有误，请重新定位")
        if work and self.first_work_ms is None:
            if self.last_stable is None or ms - self.last_stable > 800:
                raise ValueError("起始姿势已变化，请重新定位")
            self.first_work_ms = ms
            # 定位仅授权开始。不能将准备期的最高点、滤波历史或关节轨迹带到工作段。
            self.analyzer.reset()
            self.analyzer.detector.reset_tracking()
        if self.first_work_ms is not None and (not work or ms - self.first_work_ms > self.limit_ms + 250):
            raise ValueError("当前组已结束，请检查跟练进度")

        yuv = np.frombuffer(data, np.uint8, offset=HEADER.size).reshape(h * 3 // 2, w)
        image = cv2.cvtColor(yuv, cv2.COLOR_YUV2BGR_I420)
        result = (self.session.process(image, ms) if work else
                  self.analyzer.analyze(image, draw=False, timestamp=ms / 1000))
        if not work:
            if ms - self.ms > 500 or not result.get("capture_ready"):
                self.ready_frames = 0
                self.last_stable = None
            if result.get("capture_ready"):
                self.ready_frames += 1
            if self.ready_frames >= 3:
                self.last_stable = ms
        self.seq, self.ms = seq, ms
        # No images or landmarks in responses, score receipts or storage.
        summary = result.get("summary") if work else None
        # 老版本可保存已确认的可信前缀。协商后只在 finish 时签一次，预览不能用于打卡。
        receipt = self._receipt(result) if work and not self.deferred else None
        return {
            "type": "analysis_result", "seq": seq, "capture_ms": ms, "work": work,
            "stage": result.get("stage", ""), "feedback": result.get("feedback", ""),
            "capture_ready": bool(result.get("capture_ready")), "stable": not work and self.ready_frames >= 3,
            "capture_status": result.get("capture_status", "missing"),
            "capture_quality": result.get("capture_quality"),
            "form_review": result.get("form_review") if work else None,
            "capture_hint": result.get("capture_hint", ""), "pose_detected": bool(result.get("pose_detected")),
            "supports_finish": True, "result_quality": result.get("result_quality"),
            "credited_seconds": self._credits(summary),
            "summary": public_summary(summary) if self.deferred or receipt else None,
            "receipt": receipt,
        }
