"""按动作周期或有效支撑时间汇总，视频和实时训练使用同一套逻辑。"""

from dataclasses import dataclass
from math import isfinite
import json
from pathlib import Path
import strength_motion


def _jump_model():
    # 缺少权重时仍可识别原本的标准开合跳。
    try:
        model = json.loads(Path(__file__).with_name("models").joinpath("jump-v1.json").read_text("utf-8"))
        angle, spread, factor = model["thresholds"]
        if (model["version"] == "jump-v1" and 105 <= angle <= 145 and
                1.4 <= spread <= 2.2 and 2.25 <= factor <= 4):
            return angle, spread, factor
    except (OSError, KeyError, ValueError, TypeError):
        pass
    return None


JUMP_MODEL = _jump_model()

# 沿用各动作的分项权重，无法观测的分项在分母中一并剔除。
WEIGHTS = {
    "squat": dict(angle=.5, amplitude=.3, speed=.15, symmetry=.05),
    "pushup": dict(angle=.4, amplitude=.25, speed=.15, symmetry=.1, alignment=.1),
    "lunge": dict(angle=.45, amplitude=.25, speed=.15, alignment=.15),
    "shoulder_press": dict(angle=.4, amplitude=.2, speed=.15, symmetry=.1, alignment=.15),
    "bicep_curl": dict(angle=.4, amplitude=.25, speed=.15, symmetry=.1, alignment=.1),
    "jumping_jack": dict(angle=.35, amplitude=.25, speed=.2, symmetry=.1, leg_width=.1),
    "plank": dict(angle=.5, alignment=.3, symmetry=.2),
}
MAX_FRAME_GAP = 1.25  # 超过此间隔，不能假定中间姿势或动作连续。
BRIEF_DROPOUT = .32   # 只允许一帧关节缺失，前后两个实测点还需通过同侧和角速度检查。
SUPPORTED_GAP = .43  # 躯干始终清晰的局部遮挡，含恢复实测帧的最大间隔。


def minimum_half_centiseconds(exercise):
    """计次和凭证下限共用同一单位，避免重复维护秒与百分秒阈值。"""
    return 8 if exercise == "jumping_jack" else 15


def score(exercise, details):
    weights = WEIGHTS[exercise]
    total = sum(weights[k] for k in details)
    return round(sum(weights[k] * v for k, v in details.items()) / total, 2)


@dataclass
class Observation:
    primary: float
    details: dict
    angles: dict
    feedback: str
    # 屈伸角之外的动作特征，例如手脚必须同时打开。
    start_ok: bool = True
    peak_ok: bool = True
    sides: frozenset = frozenset((0, 1))
    support: dict | None = None
    phase: float | None = None
    front: bool = False
    knee_support: bool = False


class Summary:
    """固定内存，动态动作每次等权，静态支撑按照相邻有效帧的时间加权。"""

    def __init__(self, exercise):
        self.exercise = exercise
        self.units = self.total = self.duration = 0.
        self.minimum, self.maximum = 100., 0.
        self.sums, self.weights, self.feedback = {}, {}, {}

    def add(self, details, feedback, duration, units=1):
        value = score(self.exercise, details)
        self.units += units
        self.duration += duration
        self.total += value * units
        self.minimum = min(self.minimum, value)
        self.maximum = max(self.maximum, value)
        for key, item in details.items():
            self.sums[key] = self.sums.get(key, 0.) + item * units
            self.weights[key] = self.weights.get(key, 0.) + units
        self.feedback[feedback] = self.feedback.get(feedback, 0.) + units

    @property
    def count(self):
        return int(self.units + 1e-8)

    def result(self):
        if not self.count:
            return None
        return {
            "score_basis": "hold" if self.exercise == "plank" else "repetitions",
            "final_count": self.count,
            "avg_score": round(self.total / self.units, 2),
            "min_score": self.minimum,
            "max_score": self.maximum,
            "duration_seconds": round(self.duration, 2),
            "detailed_scores_avg": {k: round(v / self.weights[k], 2) for k, v in self.sums.items()},
            "most_common_feedback": max(self.feedback, key=self.feedback.get),
            "feedback_distribution": {k: round(v, 3) for k, v in self.feedback.items()},
        }


@dataclass(frozen=True)
class Cycle:
    start: float
    peak: float
    target_range: float
    start_stage: str = "up"
    peak_stage: str = "down"
    return_hint: str = "回到起始姿势完成本次动作"


CYCLES = {
    "squat": Cycle(160, 100, 70, return_hint="站起回到起始姿势"),
    "pushup": Cycle(155, 100, 65, return_hint="撑起回到起始姿势"),
    "lunge": Cycle(150, 105, 60, return_hint="站起回到起始姿势"),
    "shoulder_press": Cycle(110, 155, 60, "down", "up", "回落至起始位置"),
    "bicep_curl": Cycle(150, 75, 90, return_hint="下放回到起始位置"),
    "jumping_jack": Cycle(45, 145, 125, "closed", "open", "手脚同时收回"),
}


class Repetitions:
    def __init__(self, exercise):
        self.exercise = exercise
        self.cycle = CYCLES[exercise]
        self.jump_model = JUMP_MODEL if exercise == "jumping_jack" else None
        self.depth = strength_motion.DEPTHS.get(exercise)
        self.stance = strength_motion.Stance() if exercise == 'squat' else None
        self.summary = Summary(exercise)
        self.interrupt()

    def interrupt(self):
        self.reference = None
        self.stage = "ready"
        self.start = self.peak = None
        self.last_time = self.previous = None
        self.pending_peak = None
        self.last_step = 0.
        self.lost = False
        self.gap_limit = BRIEF_DROPOUT
        self.missing_time = None
        self.rejected = ""
        self.integrals, self.intervals = {}, {}
        self.motion_samples = 0
        self.sides = frozenset()

    def _arm(self, pose, now):
        ref = pose.support
        if ref and self.reference and self.previous is self.start:
            # 连续处于起势时，保留最高的实测点，防止逐帧重置吃掉缓慢下降段。
            change = strength_motion.displacement(self.reference, ref)
            if change and change[0] + change[1] > 0 and change[2] < .25:
                ref = self.reference
        self.interrupt()
        self.reference = ref
        self.stage = self.cycle.start_stage
        self.start = pose
        self.start_time = now
        self.sides = pose.sides

    def begin_work(self, now):
        # 只保留校准结束时实测的起势。计时从工作阶段首帧开始，不跨阶段积分。
        ready = (self.start is not None and self.previous is self.start and not self.lost
                 and not self.rejected and self.last_time is not None
                 and 0 <= now - self.last_time <= MAX_FRAME_GAP)
        start = self.start if ready else None
        if self.stance:
            self.stance.recent.clear()
        self.summary = Summary(self.exercise)
        self.interrupt()
        if start:
            self._arm(start, now)

    def miss(self, now, supported=False):
        limit = SUPPORTED_GAP if supported else BRIEF_DROPOUT
        if (self.last_time is None or not 0 < now - self.last_time <= limit or
                (self.lost and (not supported or self.gap_limit != limit or now <= self.missing_time))):
            self.interrupt()
        else:
            self.lost = True
            self.pending_peak = None
            self.gap_limit, self.missing_time = limit, now

    def _progress(self, pose):
        if pose.phase is not None:
            return pose.phase
        c = self.cycle
        return (pose.primary - c.start) / (c.peak - c.start)

    def at_start(self, pose):
        return self._progress(pose) <= 0

    def _coordinated_jump(self, pose):
        # 整组标注弱监督训练的峰值判别器。双臂均抬过肩且双脚相对起势
        # 明显打开才接受。保留实测角度计算动作质量，不补帧或改写角度。
        if not self.jump_model or self.start is None:
            return False
        arm, width, factor = self.jump_model
        ratio = pose.angles.get("leg_ratio", 0.)
        resting = self.start.angles.get("leg_ratio", 0.)
        return (pose.angles.get("lower_arm_open", 0.) >= arm and ratio >= width
                and ratio >= factor * max(.5, resting))

    def _check_peak(self, pose, now, progress, before):
        # 单帧进入目标区先暂存。相邻帧也接近目标，或进出峰值两侧均有
        # 连贯的运动轨迹，才可确认。浅幅动作中静止时的一帧抖动不足以计次。
        if self.pending_peak:
            candidate, time, depth, approaching, plateau = self.pending_peak
            self.pending_peak = None
            # 浅幅停留时，偶尔一帧超过目标线又回到原位置，不能把它当作转折。
            spike = plateau is not None and abs(progress - plateau) < .08 and progress < 1
            if not spike and (progress >= .70 or (approaching and progress >= .30 * depth)):
                if not self.peak or depth > self.peak_progress:
                    self.peak, self.peak_time, self.peak_progress = candidate, time, depth
        if (progress >= 1 and pose.peak_ok) or self._coordinated_jump(pose):
            approaching = before >= .30 * progress and self.last_step >= .1
            plateau = before if .35 <= before < 1 and abs(self.last_step) < .08 else None
            # 快速开合跳的峰值可能仅有一帧。双臂和双脚须同时打开，
            # 仍需本周期内至少两次实际移动观测，避免丢掉低帧率下的正常开合。
            if plateau is None and (before >= .70 or self.exercise == "jumping_jack"):
                if not self.peak or progress > self.peak_progress:
                    self.peak, self.peak_time, self.peak_progress = pose, now, progress
            else:
                self.pending_peak = (pose, now, progress, approaching, plateau)
        self.stage = self.cycle.peak_stage if self.peak or self.pending_peak else self.cycle.start_stage
        self.last_step = progress - before

    def observe(self, pose, now):
        """必须经过起点、目标区、回位。反复等待时刷新起点，排除站立休息。"""
        self.rejected = ""
        if (not isfinite(now) or not 0 <= pose.primary <= 180 or not pose.sides
                or not all(isfinite(x) for x in pose.angles.values())
                or not all(0 <= x <= 100 for x in pose.details.values())):
            self.interrupt()
            self.rejected = "关节位置不稳定，请调整机位"
            return None
        if self.last_time is not None and now <= (self.missing_time if self.lost else self.last_time):
            self.interrupt()
            self.rejected = "画面时间异常，请重新回到起始位置"
            return None
        limit = self.gap_limit if self.lost else MAX_FRAME_GAP
        if self.last_time is not None and now - self.last_time > limit:
            self.interrupt()
        if self.start and (now - self.start_time > 15 or self.sides.isdisjoint(pose.sides)):
            self.interrupt()
        if self.start and (self.start.front != pose.front or self.start.knee_support != pose.knee_support):
            self.interrupt()
        progress = self._progress(pose)
        if self.depth and pose.support:
            if self.stance and not self.stance.stable(pose.support, now):
                self.interrupt()
                self.rejected = "请保持双脚位置稳定"
                return None
            if self.reference and (self.exercise == 'squat' or pose.front):
                change = strength_motion.displacement(self.reference, pose.support)
                if change and change[2] > (.32 if pose.front else .48):
                    self.interrupt()
                    self.rejected = "请保持双手支撑稳定" if pose.front else "请保持双脚位置稳定"
                    return None
            progress, corroborated = strength_motion.progress(
                pose, self.reference, progress, self.depth, self.exercise == 'squat', self.peak)
            pose.phase = progress
            pose.peak_ok = corroborated if pose.front else (pose.peak_ok or corroborated)
        if self.previous:
            dt = now - self.last_time
            # 快速采样时排除瞬间跳变。保留上一可信点，下一帧仍按实际时间差计算。
            max_rate = 1000 if self.exercise == "jumping_jack" else 500
            if abs(pose.primary - self.previous.primary) > max(32, max_rate * dt):
                self.miss(now)
                self.rejected = "关节位置跳变，请保持相机稳定"
                return None
            # 对齐和对称要看整个往返。肩推的肩角只在推到顶点时才应接近目标。
            for key in ("alignment", "symmetry"):
                if key == "alignment" and self.exercise == "shoulder_press":
                    continue
                if not self.lost and key in self.previous.details and key in pose.details:
                    avg = (self.previous.details[key] + pose.details[key]) / 2
                    self.integrals[key] = self.integrals.get(key, 0.) + avg * dt
                    self.intervals[key] = self.intervals.get(key, 0.) + dt
        self.lost = False
        if progress <= 0 and pose.start_ok:
            completed = None
            if self.peak and self.motion_samples >= 2:
                completed = self._finish(pose, now)
            self._arm(pose, now)
            self.previous, self.last_time = pose, now
            return completed
        if self.start is None:
            return None
        self._check_peak(pose, now, progress, self._progress(self.previous or self.start))
        self.previous, self.last_time = pose, now
        self.sides = self.sides.intersection(pose.sides)
        if progress >= .35:
            self.motion_samples += 1
        return None

    def _finish(self, end, now):
        outbound = self.peak_time - self.start_time
        inbound = now - self.peak_time
        jump = self.exercise == "jumping_jack"
        # 拒绝瞬间跳变。这里是采样防抖阈值，不是处方节奏。
        if min(outbound, inbound) < minimum_half_centiseconds(self.exercise) / 100:
            return None
        duration = outbound + inbound
        # 使用起点区的边界，避免不同帧率下回位时越过阈值的角度差影响幅度得分。
        excursion = abs(self.peak.primary - self.cycle.start)
        amplitude = min(1., excursion / self.cycle.target_range)
        if jump:
            spread = self.peak.angles["leg_ratio"] - max(p.angles["leg_ratio"] for p in (self.start, end))
            amplitude = (amplitude + min(1., max(0., spread) / 1.1)) / 2
        # 采用完整周期的真实秒数，不以像素移动量或处理视频的机器速度加分。
        fast, slow = (.5, 2.5) if jump else (1.2, 6.)
        tempo = 100 * min(1., duration / fast, slow / duration)
        details = {**self.peak.details, "amplitude": round(100 * amplitude, 2), "speed": round(tempo, 2)}
        for key in self.intervals:
            details[key] = round(self.integrals[key] / self.intervals[key], 2)
        feedback = self.peak.feedback
        if tempo < 75:
            feedback = "动作较快，放慢一些" if duration < fast else "动作间停顿较长，注意节奏"
        self.summary.add(details, feedback, duration)
        return details
