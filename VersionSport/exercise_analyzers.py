"""基于可见关节链的二维姿态评估。单帧只描述姿势，完整成绩见 summary。"""

import math
import time
from statistics import mean

from motion_scoring import MAX_FRAME_GAP, Observation, Repetitions, Summary, score
from vision_core import AngleCalculator, PoseDetector, ScoringSystem, visible_chain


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


def _joints(img, points, draw, *chains):
    """返回每条关节链的角度，只保留所有必需关节都可辨认的那一侧。"""
    values = [{} for _ in chains]
    for side in (0, 1):
        angles = [AngleCalculator.find_angle(img, points, *(p + side for p in chain), draw=draw)
                  for chain in chains]
        if None not in angles:
            for column, value in zip(values, angles):
                column[side] = value
    return values


def _horizontal(points, side):
    shoulder, ankle = points[11 + side], points[27 + side]
    length = _distance(points, 11 + side, 27 + side)
    return length > 0 and abs(shoulder[2] - ankle[2]) / length <= .60


def _upright(points, side):
    return points[23 + side][2] - points[11 + side][2] > .35 * _distance(points, 11 + side, 23 + side)


def _missing(img, summary, hint):
    return dict(img=img, pose_detected=False, count=summary.count, feedback=hint,
                score=0, stage="ready", angles={}, detailed_scores={}, summary=summary.result())


class BaseRepAnalyzer:
    def __init__(self):
        self.detector = PoseDetector()
        self.reset()

    def reset(self):
        self.reps = Repetitions(self.exercise_type)

    def analyze(self, frame, draw=True, *, timestamp=None):
        now = time.monotonic() if timestamp is None else timestamp
        img = self.detector.find_pose(frame, draw)
        points = self.detector.find_position(img, draw)
        pose = self.measure(img, points, draw)
        reps = self.reps
        if pose is None:
            reps.interrupt()
            return _missing(img, reps.summary, self.hint)
        completed = reps.observe(pose, now)
        details = completed or pose.details
        feedback = pose.feedback
        cycle = reps.cycle
        at_start = (pose.primary - cycle.start) * (cycle.peak - cycle.start) <= 0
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
        knees, hips = _joints(img, points, draw, (23, 25, 27), (11, 23, 25))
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
                           hint, start_ok=min(knees.values()) >= 140, peak_ok=separated, sides=frozenset(knees))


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
        arms, = _joints(img, points, draw, (23, 11, 15))
        if len(arms) != 2 or not visible_chain(points, (27, 28)) or not all(_upright(points, s) for s in arms):
            return None
        shoulder_width = _distance(points, 11, 12)
        torso = mean(_distance(points, 11+s, 23+s) for s in arms)
        if shoulder_width < .35 * torso:
            return None
        spread = _distance(points, 27, 28) / shoulder_width
        arm = mean(arms.values())
        quality = mean(_angle(a, 170, 15) for a in arms.values())
        width_score = max(0., 100 - 45 * max(0., abs(spread - 2.2) - .35))
        details = _details(arms, quality, leg_width=round(width_score, 2))
        hint = "双手和双脚同步打开" if spread < 1.8 or arm < 145 else "保持手脚同步"
        return Observation(arm, details, {"arm_open": round(arm, 2), "leg_ratio": round(spread, 3)},
                           hint, start_ok=spread < 1.35, peak_ok=spread >= 1.8, sides=frozenset(arms))


class PlankAnalyzer:
    exercise_type = "plank"

    def __init__(self):
        self.detector = PoseDetector()
        self.reset()

    def reset(self):
        self.summary = Summary(self.exercise_type)
        self.previous = None

    def analyze(self, frame, draw=True, *, timestamp=None):
        now = time.monotonic() if timestamp is None else timestamp
        img = self.detector.find_pose(frame, draw)
        points = self.detector.find_position(img, draw)
        body, = _joints(img, points, draw, (11, 23, 27))
        # 单靠肩、髋、踝共线也会把平躺当作支撑。至少一侧需看到肩下的支点。
        supported = any(
            visible_chain(points, (13+s,)) and
            points[13+s][2] - points[11+s][2] > .18 * _distance(points, 11+s, 23+s)
            for s in body
        )
        if not supported or not all(_horizontal(points, s) for s in body):
            self.previous = None
            return {**_missing(img, self.summary, "请侧拍支撑姿势，确保肩、肘、髋和脚踝清晰可见"),
                    "hold_time": self.summary.count}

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
            "hold_time": self.summary.count, "summary": self.summary.result(),
            "angles": {"body_angle": round(line, 2), "hip_offset_ratio": round(offset, 4),
                       "body_tilt": round(slope, 2)},
            "detailed_scores": details,
        }
