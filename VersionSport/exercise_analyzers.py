"""基于可见关节链的二维姿态评估。单帧只描述姿势，完整成绩见 summary。"""

import math
import time
from statistics import mean

from motion_scoring import MAX_FRAME_GAP, Observation, Repetitions, Summary, score
from vision_core import AngleCalculator, PoseDetector, ScoringSystem, chain_visibility, visible_chain


class _CaptureIssue(Exception):
    """不可靠的帧不会参与角度、姿态或时间汇总。"""

    def __init__(self, hint="", status="unstable"):
        self.hint = hint
        self.status = status


def _anchors(points, sides):
    """以肩髋中点和躯干长度检测明显的画面切换，避免拼接两段轨迹。"""
    result = {}
    for s in sides:
        shoulder, hip = points[11+s], points[23+s]
        result[s] = (tuple((shoulder[i]+hip[i])/2 for i in (1, 2)), _distance(points, 11+s, 23+s))
    return result


def _same_view(before, current):
    for side in before.keys() & current.keys():
        old, old_size = before[side]
        center, size = current[side]
        scale = max(old_size, size)
        if min(old_size, size) < .5 * scale or math.dist(old, center) > 1.6 * scale:
            return False
    return True


def _distance(points, a, b):
    return math.dist(points[a][1:3], points[b][1:3])


def _angle(value, target, tolerance):
    return round(ScoringSystem.calculate_angle_score(value, target, tolerance), 2)


def _details(primary, angle, **extras):
    details = {"angle": round(angle, 2), **extras}
    if len(primary) == 2:
        # 以左右关节角差取代像素高度差，单侧可见时不猜测对称性。
        details["symmetry"] = _angle(primary[0], primary[1], 6)
    return details


def _side_angles(label, values):
    return {("left_" if side == 0 else "right_") + label: round(value, 2)
            for side, value in values.items()}


def _joints(img, points, draw, *chains, extra=(), both=False, asymmetric=False):
    """返回每条关节链的角度，只保留所有必需关节都可辨认的那一侧。"""
    indices = {i for chain in chains for i in chain}.union(extra)
    confidence = {s: chain_visibility(points, (i+s for i in indices)) for s in (0, 1)}
    # 侧拍时远侧关节容易被遮挡。排除不清晰的一侧，不将其推测角度与清晰侧平均。
    sides = [s for s, value in confidence.items() if value >= .65]
    if not sides or (both and len(sides) < 2):
        raise _CaptureIssue(status="missing")
    if not both and len(sides) == 2 and abs(confidence[0]-confidence[1]) >= .18:
        sides.remove(min(confidence, key=confidence.get))
    values = [{} for _ in chains]
    for side in sides:
        angles = [AngleCalculator.find_angle(img, points, *(p + side for p in chain), draw=draw)
                  for chain in chains]
        if None not in angles:
            for column, value in zip(values, angles):
                column[side] = value
    primary = values[0]
    if not primary or (both and len(primary) < 2):
        raise _CaptureIssue("关节重叠，请调整拍摄角度")
    if not asymmetric and len(primary) == 2 and abs(primary[0] - primary[1]) > 48:
        raise _CaptureIssue("左右关节位置不一致，请保持身体入镜")
    return values


def _horizontal(points, side):
    shoulder, ankle = points[11 + side], points[27 + side]
    length = _distance(points, 11 + side, 27 + side)
    return length > 0 and abs(shoulder[2] - ankle[2]) / length <= .60


def _upright(points, side):
    return points[23 + side][2] - points[11 + side][2] > .35 * _distance(points, 11 + side, 23 + side)


def _missing(img, summary, hint, status="missing"):
    return dict(img=img, pose_detected=False, count=summary.count, feedback=hint,
                capture_status=status, capture_hint=hint, capture_ready=False,
                score=0, stage="ready", angles={}, detailed_scores={}, summary=summary.result())


class BaseRepAnalyzer:
    def __init__(self):
        self.detector = PoseDetector()
        self.reset()

    def reset(self):
        self.reps = Repetitions(self.exercise_type)
        self.anchors = {}

    def begin_work(self, timestamp):
        self.reps.begin_work(timestamp)
        if not self.reps.start:
            self.anchors = {}

    def analyze(self, frame, draw=True, *, timestamp=None):
        now = time.monotonic() if timestamp is None else timestamp
        img = self.detector.find_pose(frame, draw)
        points = self.detector.find_position(img, draw)
        reps = self.reps
        try:
            pose = self.measure(img, points, draw)
        except _CaptureIssue as issue:
            if points and issue.status == "missing":
                reps.miss(now)
            else:
                reps.interrupt()
            return _missing(img, reps.summary, issue.hint or self.hint, issue.status)
        if pose is None:
            reps.interrupt()
            return _missing(img, reps.summary, self.hint, "adjust")
        anchors = _anchors(points, pose.sides)
        if reps.start and not _same_view(self.anchors, anchors):
            reps.interrupt()
            return _missing(img, reps.summary, "画面变化较大，请站稳后重新开始", "unstable")
        completed = reps.observe(pose, now)
        if reps.rejected:
            return _missing(img, reps.summary, reps.rejected, "unstable")
        self.anchors = anchors
        details = completed or pose.details
        feedback = pose.feedback
        cycle = reps.cycle
        at_start = (pose.primary - cycle.start) * (cycle.peak - cycle.start) <= 0
        ready = at_start and pose.start_ok
        if completed:
            feedback = f"已完成 {reps.summary.count} 次"
        elif reps.start is None:
            feedback = "请先回到起始姿势，再完成一次往返"
        elif reps.peak and reps.motion_samples >= 2:
            feedback = cycle.return_hint
        return {
            "img": img, "pose_detected": True, "count": reps.summary.count,
            "score": score(self.exercise_type, details), "feedback": feedback,
            "stage": reps.stage, "angles": pose.angles, "detailed_scores": details,
            "pose_feedback": pose.feedback, "at_start": at_start,
            "capture_status": "ready" if ready else "tracking" if reps.start else "adjust",
            "capture_ready": ready, "capture_hint": "起始姿势已就绪" if ready else feedback,
            "summary": reps.summary.result(),
        }


class SquatAnalyzer(BaseRepAnalyzer):
    exercise_type = "squat"
    hint = "请侧身入镜，保持肩、髋、膝和脚踝清晰可见"

    def measure(self, img, points, draw):
        knees, hips = _joints(img, points, draw, (23, 25, 27), (11, 23, 25))
        if not knees or not all(_upright(points, s) for s in knees):
            return None
        knee, hip = mean(knees.values()), mean(hips.values())
        if len(knees) == 2:
            torso = mean(_distance(points, 11+s, 23+s) for s in knees)
            # 前后明显分腿的弓步不作为双腿深蹲。
            if _distance(points, 27, 28) > 1.3 * torso and abs(hips[0] - hips[1]) > 35:
                return None
        quality = mean(.7 * _angle(knees[s], 95, 12) + .3 * _angle(hips[s], 100, 18) for s in knees)
        if knee > 110:
            hint = "请展示下蹲位置"
        elif hip < 65:
            hint = "注意躯干前倾幅度"
        elif knee < 70:
            hint = "注意控制下蹲深度"
        else:
            hint = "保持膝髋协调"
        return Observation(knee, _details(knees, quality),
                           {**_side_angles("knee", knees), **_side_angles("hip", hips)}, hint,
                           peak_ok=hip < 145, sides=frozenset(knees))


class PushupAnalyzer(BaseRepAnalyzer):
    exercise_type = "pushup"
    hint = "请侧身展示俯卧撑，确保肩、肘、手腕、髋和脚踝入镜"

    def measure(self, img, points, draw):
        elbows, body = _joints(img, points, draw, (11, 13, 15), (11, 23, 27))
        if not elbows or not all(_horizontal(points, s) for s in elbows):
            return None
        # 区分手掌支撑和前臂贴地的平板支撑。
        if not any(points[15+s][2] - points[13+s][2] > .35 * _distance(points, 13+s, 15+s)
                   for s in elbows):
            return None
        elbow, line = mean(elbows.values()), mean(body.values())
        details = _details(elbows, mean(_angle(a, 90, 12) for a in elbows.values()),
                           alignment=_angle(line, 180, 10))
        hint = "保持肩、髋和脚踝一线" if line < 155 else "请展示下放位置" if elbow > 110 else "保持躯干稳定"
        return Observation(elbow, details, {**_side_angles("elbow", elbows), "body_line": round(line, 2)},
                           hint, sides=frozenset(elbows))


class LungeAnalyzer(BaseRepAnalyzer):
    exercise_type = "lunge"
    hint = "请从斜侧方拍摄，双腿和两侧脚踝都需入镜"

    def measure(self, img, points, draw):
        knees, hips = _joints(img, points, draw, (23, 25, 27), (11, 23, 25), both=True, asymmetric=True)
        if len(knees) != 2 or not all(_upright(points, s) for s in knees):
            return None
        # 屈髋较多的一侧作为前腿，躯干用肩髋连线相对竖直方向的倾角衡量。
        front = min(hips, key=hips.get)
        tilt = mean(math.degrees(math.atan2(abs(points[11+s][1] - points[23+s][1]),
                                           points[23+s][2] - points[11+s][2])) for s in knees)
        spread = _distance(points, 27, 28) / mean(_distance(points, 11+s, 23+s) for s in knees)
        separated = spread > .75 and abs(hips[0] - hips[1]) > 15
        knee, back = knees[front], knees[1-front]
        if min(knees.values()) < 110 and not separated:
            return None
        quality = .65 * _angle(knee, 95, 12) + .35 * _angle(back, 110, 20)
        details = {"angle": round(quality, 2), "alignment": _angle(tilt, 0, 15)}
        hint = "保持躯干稳定" if tilt > 25 else "请展示弓步下蹲位置" if knee > 115 else "保持前后腿稳定"
        return Observation(knee, details, {**_side_angles("knee", knees), "torso": round(180-tilt, 2)},
                           hint, start_ok=min(knees.values()) >= 140, peak_ok=separated,
                           sides=frozenset([front] if separated else knees))


class ShoulderPressAnalyzer(BaseRepAnalyzer):
    exercise_type = "shoulder_press"
    hint = "请正面拍摄肩上推举，确保肩部、手肘和双手清晰可见"

    def measure(self, img, points, draw):
        elbows, shoulders = _joints(img, points, draw, (11, 13, 15), (23, 11, 13))
        if not elbows or not all(_upright(points, s) for s in elbows):
            return None
        if not all(points[15+s][2] < points[13+s][2] - .25 * _distance(points, 13+s, 15+s)
                   for s in elbows):
            return None
        torso = mean(_distance(points, 11+s, 23+s) for s in elbows)
        if visible_chain(points, (27, 28)) and _distance(points, 27, 28) > 1.35 * torso:
            return None
        elbow, drive = mean(elbows.values()), mean(shoulders.values())
        details = _details(elbows, mean(_angle(a, 170, 10) for a in elbows.values()),
                           alignment=_angle(drive, 160, 20))
        hint = "请展示推举至头顶的位置" if elbow < 150 or drive < 135 else "注意双臂同步"
        return Observation(elbow, details, {**_side_angles("elbow", elbows), "shoulder_drive": round(drive, 2)},
                           hint, start_ok=drive > 45, peak_ok=drive >= 130, sides=frozenset(elbows))


class BicepCurlAnalyzer(BaseRepAnalyzer):
    exercise_type = "bicep_curl"
    hint = "请让肩、肘、腕和髋部入镜，保持上臂靠近躯干"

    def measure(self, img, points, draw):
        elbows, arms = _joints(img, points, draw, (11, 13, 15), (23, 11, 13))
        if not elbows or not all(_upright(points, s) for s in elbows):
            return None
        elbow, arm = mean(elbows.values()), mean(arms.values())
        if arm > 80:
            return None
        details = _details(elbows, mean(_angle(a, 60, 12) for a in elbows.values()),
                           alignment=_angle(arm, 20, 20))
        hint = "固定上臂，减少摆动" if arm > 50 else "请展示弯举顶点" if elbow > 85 else "保持上臂稳定"
        return Observation(elbow, details, {**_side_angles("elbow", elbows), "upper_arm": round(arm, 2)},
                           hint, sides=frozenset(elbows))


class JumpingJackAnalyzer(BaseRepAnalyzer):
    exercise_type = "jumping_jack"
    hint = "请正面拍摄开合跳，双手和双脚都要入镜"

    def measure(self, img, points, draw):
        arms, = _joints(img, points, draw, (23, 11, 15), extra=(27,), both=True)
        if len(arms) != 2 or not visible_chain(points, (27, 28)) or not all(_upright(points, s) for s in arms):
            return None
        shoulder_width = _distance(points, 11, 12)
        torso = mean(_distance(points, 11+s, 23+s) for s in arms)
        if shoulder_width < .35 * torso:
            return None
        # 脚踝连线在肩线上的投影。仅抬起一只脚不能当成双脚分开。
        spread = abs(sum((points[28][i]-points[27][i]) * (points[12][i]-points[11][i])
                         for i in (1, 2))) / shoulder_width ** 2
        arm = mean(arms.values())
        quality = mean(_angle(a, 170, 15) for a in arms.values())
        width_score = max(0., 100 - 45 * max(0., abs(spread - 2.2) - .35))
        details = _details(arms, quality, leg_width=round(width_score, 2))
        hint = "双手和双脚同步打开" if spread < 1.8 or arm < 145 else "保持手脚同步"
        return Observation(arm, details, {"arm_open": round(arm, 2), "leg_ratio": round(spread, 3)},
                           hint, start_ok=spread < 1.35 and max(arms.values()) <= 55,
                           peak_ok=spread >= 1.8 and min(arms.values()) >= 130, sides=frozenset(arms))


class PlankAnalyzer:
    exercise_type = "plank"

    def __init__(self):
        self.detector = PoseDetector()
        self.reset()

    def reset(self):
        self.summary = Summary(self.exercise_type)
        self.previous = None
        self.anchors = {}
        self.last_time = None

    def begin_work(self, timestamp):
        # 支撑仅在两个工作帧之间积分。准备阶段的计时和姿势分都在这里清空。
        self.reset()

    def analyze(self, frame, draw=True, *, timestamp=None):
        now = time.monotonic() if timestamp is None else timestamp
        img = self.detector.find_pose(frame, draw)
        points = self.detector.find_position(img, draw)
        def reject(hint, status):
            self.previous = None
            self.anchors = {}
            return {**_missing(img, self.summary, hint, status), "hold_time": self.summary.count}

        if not math.isfinite(now) or (self.last_time is not None and now <= self.last_time):
            return reject("画面时间异常，请保持姿势", "unstable")
        self.last_time = now
        guide = "请侧拍支撑姿势，确保肩、肘、髋和脚踝清晰可见"
        try:
            body, = _joints(img, points, draw, (11, 23, 27), extra=(13,))
        except _CaptureIssue as issue:
            return reject(issue.hint or guide, issue.status)
        # 单靠肩、髋、踝共线也会把平躺当作支撑。至少一侧需看到肩下的支点。
        supported = any(
            visible_chain(points, (13+s,)) and
            points[13+s][2] - points[11+s][2] > .18 * _distance(points, 11+s, 23+s)
            for s in body
        )
        if not supported or not all(_horizontal(points, s) for s in body):
            return reject(guide, "adjust")
        anchors = _anchors(points, body)
        if self.previous and not _same_view(self.anchors, anchors):
            return reject("画面变化较大，请稳定机位", "unstable")
        self.anchors = anchors

        # 髋部到肩踝线的有向垂距 / 肩踝距离。镜像不改变高低方向，水平线也不会除零。
        offsets, slopes = [], []
        for side in body:
            x, y = points[11+side][1:3]
            hx, hy = points[23+side][1:3]
            ax, ay = points[27+side][1:3]
            dx, dy = ax-x, ay-y
            cross = dx * (hy-y) - dy * (hx-x)
            offsets.append(cross * (1 if dx > 0 else -1) / (dx*dx + dy*dy))
            slopes.append(math.degrees(math.atan2(abs(dy), abs(dx))))
        if max(offsets) - min(offsets) > .12:
            return reject("髋部两侧位置不一致，请侧身入镜", "unstable")
        offset, slope, line = mean(offsets), mean(slopes), mean(body.values())
        alignment = max(0., 100 - 900 * max(0., abs(offset) - .025) - 3 * max(0., slope - 15))
        details = _details(body, _angle(line, 180, 8), alignment=round(alignment, 2))
        value = score(self.exercise_type, details)
        holding = value >= 70 and slope <= 30 and abs(offset) <= .085
        if slope > 30:
            hint = "请调整拍摄角度，保持身体接近水平"
        elif abs(offset) > .045:
            hint = "髋部偏高" if offset < 0 else "髋部偏低"
        else:
            hint = "保持当前姿势" if holding else "请调整肩、髋和脚踝的位置"

        if holding and math.isfinite(now):
            if self.previous:
                then, before, sides = self.previous
                dt = now - then
                if 0 < dt <= MAX_FRAME_GAP and sides.intersection(body):
                    average = {k: (v + before[k]) / 2 for k, v in details.items() if k in before}
                    self.summary.add(average, hint, dt, units=dt)
            self.previous = (now, details, set(body))
        else:
            self.previous = None

        return {
            "img": img, "pose_detected": True, "count": self.summary.count,
            "score": value, "stage": "holding" if holding else "adjust", "feedback": hint,
            "capture_ready": holding, "capture_status": "ready" if holding else "adjust",
            "capture_hint": hint,
            "hold_time": self.summary.count, "summary": self.summary.result(),
            "angles": {"body_angle": round(line, 2), "hip_offset_ratio": round(offset, 4),
                       "body_tilt": round(slope, 2)},
            "detailed_scores": details,
        }
