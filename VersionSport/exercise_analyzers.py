"""基于可见关节链的二维姿态评估。单帧只描述姿势，完整成绩见 summary。"""

import math
import time
from statistics import mean

from form_review import FormWindow
from strength_motion import consistent_heights, front_support, measure_support
from motion_scoring import MAX_FRAME_GAP, Observation, Repetitions, Summary, score
from vision_core import AngleCalculator, PoseDetector, ScoringSystem, chain_visibility, visible_chain


class _CaptureIssue(Exception):
    """不可靠的帧不会参与角度、姿态或时间汇总。"""

    def __init__(self, hint="", status="unstable", *, angle_conflict=False):
        self.hint = hint
        self.status = status
        self.angle_conflict = angle_conflict


def _anchors(img, points, sides):
    """以肩髋中点和躯干长度检测明显的画面切换，避免拼接两段轨迹。"""
    # 跟练会根据延迟动态缩放画面。按长边归一化，避免降分辨率导致中心点假跳变。
    scale = max(img.shape[:2]) if hasattr(img, "shape") else 1
    result = {}
    for s in sides:
        shoulder, hip = points[11+s], points[23+s]
        center = tuple((shoulder[i] + hip[i]) / (2 * scale) for i in (1, 2))
        result[s] = (center, _distance(points, 11+s, 23+s) / scale)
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


JOINT_NAMES = {11: "肩部", 13: "手肘", 15: "手腕", 23: "髋部", 25: "膝盖", 27: "脚踝"}
JOINT_THRESHOLD = .65


class _JointSet:
    """诊断和测角共用一份关节定义。侧拍只要求同一侧完整，不能拼接两侧。"""

    def __init__(self, *chains, extra=(), both=False, asymmetric=False):
        self.chains = chains
        self.indices = sorted({i for chain in chains for i in chain}.union(extra))
        self.both = both
        self.asymmetric = asymmetric
        self.required = len(self.indices) * (2 if both else 1)

    def quality(self, status, img=None, points=None):
        reason = status if status in ("unstable", "adjust") else "clear"
        missing = []
        if status == "missing":
            # 选择可见点最多的一侧，避免远侧遮挡造成误报。双侧动作则逐侧列出。
            sides = [(0, 1)] if self.both else [(0,), (1,)]
            candidates = [
                [(i, s) for i in self.indices for s in group
                 if chain_visibility(points, (i+s,)) < JOINT_THRESHOLD]
                for group in sides
            ]
            absent = min(candidates, key=len)
            missing = [(("左", "右")[s] if self.both else "") + JOINT_NAMES[i] for i, s in absent]
            reason = "occluded" if points else "no_person"
            # MediaPipe 会推测画外位置，检测器已将这些点的可见度置零。
            if points and hasattr(img, "shape"):
                h, w = img.shape[:2]
                for i, s in absent:
                    if i+s < len(points) and len(points[i+s]) >= 3:
                        x, y = points[i+s][1:3]
                        if x < 0 or x >= w or y < 0 or y >= h:
                            reason = "out_of_frame"
                            break
        return {"required": self.required, "visible": self.required - len(missing),
                "missing": missing, "reason": reason}

    def measure(self, img, points, draw, preferred=frozenset()):
        confidence = {s: chain_visibility(points, (i+s for i in self.indices)) for s in (0, 1)}
        sides = [s for s, value in confidence.items() if value >= JOINT_THRESHOLD]
        if not sides or (self.both and len(sides) < 2):
            raise _CaptureIssue(status="missing")
        if not self.both and len(sides) == 2 and abs(confidence[0]-confidence[1]) >= .18:
            if len(preferred) == 1:
                sides = list(preferred)
            else:
                sides.remove(min(confidence, key=confidence.get))
        values = [{} for _ in self.chains]
        for side in sides:
            angles = [AngleCalculator.find_angle(img, points, *(p + side for p in chain), draw=draw)
                      for chain in self.chains]
            if None not in angles:
                for column, value in zip(values, angles):
                    column[side] = value
        primary = values[0]
        if not primary or (self.both and len(primary) < 2):
            raise _CaptureIssue("关节重叠，请调整拍摄角度")
        if not self.asymmetric and len(primary) == 2 and abs(primary[0] - primary[1]) > 48:
            raise _CaptureIssue("左右关节位置不一致，请保持身体入镜")
        return values

    def confidence(self, points, sides):
        return chain_visibility(points, (i+s for s in sides for i in self.indices))


def _horizontal(points, side):
    shoulder, ankle = points[11 + side], points[27 + side]
    length = _distance(points, 11 + side, 27 + side)
    return length > 0 and abs(shoulder[2] - ankle[2]) / length <= .60


def _upright(points, side):
    return points[23 + side][2] - points[11 + side][2] > .35 * _distance(points, 11 + side, 23 + side)


def _missing(img, summary, hint, status, quality):
    if quality["reason"] == "no_person":
        hint = "未检测到人，请进入画面并保持光线充足"
    elif quality["missing"]:
        parts = "、".join(quality["missing"][:2])
        if len(quality["missing"]) > 2:
            parts += "等部位"
        hint = (f"请拉远镜头，让{parts}入镜" if quality["reason"] == "out_of_frame"
                else f"{parts}看不清，请调整角度或移开遮挡")
    return dict(img=img, pose_detected=False, count=summary.count, feedback=hint,
                capture_status=status, capture_hint=hint, capture_ready=False, capture_quality=quality,
                score=0, stage="ready", angles={}, detailed_scores={}, summary=summary.result())


class BaseRepAnalyzer:
    def __init__(self):
        self.detector = PoseDetector()
        self.reset()

    def reset(self):
        self.reps = Repetitions(self.exercise_type)
        self.form = FormWindow(self.exercise_type)
        self.anchors = {}

    def begin_work(self, timestamp):
        self.form = FormWindow(self.exercise_type)
        self.reps.begin_work(timestamp)
        if not self.reps.start:
            self.anchors = {}

    def analyze(self, frame, draw=True, *, timestamp=None):
        now = time.monotonic() if timestamp is None else timestamp
        img = self.detector.find_pose(frame, draw)
        points = self.detector.find_position(img, draw)
        reps = self.reps
        review = self.form.update(points, img, now)

        def reject(hint, status, *, angle_conflict=False):
            joints = self.knee_joints if reps.start and reps.start.knee_support else self.joints
            quality = joints.quality(status, img, points)
            # 只延续仍能确认同一躯干的短时局部遮挡。不能用缺失帧触发峰值或计次。
            partial = quality["reason"] == "occluded"
            if angle_conflict and self._supported_conflict(img, points):
                reps.miss(now, supported=True)
            elif partial and reps.start and self._supported_gap(img, points, quality):
                reps.miss(now, supported=True)
            elif partial and len(quality["missing"]) == 1:
                reps.miss(now)
            else:
                reps.interrupt()
            return _missing(img, reps.summary, hint, status, quality)

        try:
            pose = self.measure(img, points, draw)
        except _CaptureIssue as issue:
            return reject(issue.hint or self.hint, issue.status, angle_conflict=issue.angle_conflict)
        if pose is None:
            return reject(self.hint, "adjust")
        anchors = _anchors(img, points, pose.sides)
        if pose.front:
            # 正面俯卧撑会缩短投影躯干，用实测肩宽校验镜头连续性。
            anchors = {s: (center, pose.support[s].torso) for s, (center, _) in anchors.items()}
        if reps.start and not _same_view(self.anchors, anchors):
            return reject("画面变化较大，请站稳后重新开始", "unstable")
        completed = reps.observe(pose, now)
        if reps.rejected:
            # observe 内部已执行防抖或中断，不重复清除短暂抖动前的可信点。
            return _missing(img, reps.summary, reps.rejected, "unstable", self.joints.quality("unstable"))
        self.anchors = anchors
        details = completed or pose.details
        feedback = pose.feedback
        cycle = reps.cycle
        at_start = reps.at_start(pose)
        ready = at_start and pose.start_ok
        status = "ready" if ready else "tracking" if reps.start else "adjust"
        if completed:
            feedback = f"已完成 {reps.summary.count} 次"
        elif reps.start is None:
            feedback = self.start_hint
        elif reps.peak and reps.motion_samples >= 2:
            feedback = cycle.return_hint
        if pose.front:
            confidence = chain_visibility(points, (0, 11, 12, 13, 14, 15, 16, 23, 24))
            quality = dict(required=9, visible=9, missing=[], reason="clear", basis="upper_body")
        else:
            joints = self.knee_joints if pose.knee_support else self.joints
            confidence = joints.confidence(points, pose.sides)
            quality = joints.quality(status)
            if pose.knee_support:
                quality["basis"] = "upper_body"
        return {
            "img": img, "pose_detected": True, "count": reps.summary.count,
            "form_review": review,
            "score": score(self.exercise_type, details), "feedback": feedback,
            "stage": reps.stage, "angles": pose.angles, "detailed_scores": details,
            "pose_feedback": pose.feedback, "at_start": at_start,
            "chain_confidence": confidence, "capture_status": status, "capture_quality": quality,
            "capture_ready": ready, "capture_hint": "起始姿势已就绪" if ready else feedback,
            "summary": reps.summary.result(),
        }

    def _supported_conflict(self, img, points):
        """只在同侧躯干和支点仍可核实时保留已观察到的起势，不采纳冲突角度。"""
        reps = self.reps
        if not reps.reference or reps.start.front or reps.start.knee_support:
            return False
        squat = self.exercise_type == "squat"
        anchors = _anchors(img, points, reps.sides)
        current = measure_support(img, points, reps.sides, squat)
        return bool(reps.sides) and _same_view(self.anchors, anchors) and all(
            side in self.anchors and side in reps.reference and
            math.dist(self.anchors[side][0], anchors[side][0]) <= self.anchors[side][1] and
            math.hypot(p.x - reps.reference[side].x, p.y - reps.reference[side].y)
            <= .25 * reps.reference[side].torso for side, p in current.items())

    def _supported_gap(self, img, points, quality):
        if self.exercise_type not in ("squat", "pushup", "jumping_jack", "bicep_curl"):
            return False
        if not 1 <= len(quality['missing']) <= 2:
            return False
        sides = {s for s in self.reps.sides if chain_visibility(points, (11+s, 23+s)) >= JOINT_THRESHOLD}
        if not sides or (len(quality['missing']) > 1 and len(sides) < 2):
            return False
        # 至少一个支撑端仍可见。排除完全切换人体和相机跳动。
        end = 27 if self.exercise_type in ('squat', 'jumping_jack') else 15
        if len(quality['missing']) > 1 and not any(visible_chain(points, (end+s,)) for s in sides):
            return False
        current = _anchors(img, points, sides)
        if self.reps.start.front:
            scale = max(img.shape[:2]) if hasattr(img, 'shape') else 1
            width = abs(points[11][1] - points[12][1]) / scale
            current = {s: (center, width) for s, (center, _) in current.items()}
        common = current.keys() & self.anchors.keys()
        return bool(common) and _same_view(self.anchors, current) and all(
            math.dist(current[s][0], self.anchors[s][0]) <= self.anchors[s][1] for s in common)


class SquatAnalyzer(BaseRepAnalyzer):
    exercise_type = "squat"
    joints = _JointSet((23, 25, 27), (11, 23, 25), asymmetric=True)
    hint = "请侧身入镜，保持肩、髋、膝和脚踝清晰可见"
    start_hint = "请先站直，保持膝盖和脚踝入镜"

    def measure(self, img, points, draw):
        knees, hips = self.joints.measure(img, points, draw, self.reps.sides)
        if not knees or not all(_upright(points, s) for s in knees):
            return None
        knee, hip = mean(knees.values()), mean(hips.values())
        if len(knees) == 2:
            if abs(knees[0]-knees[1]) > 48 and not consistent_heights(points):
                raise _CaptureIssue("左右关节位置不一致，请保持身体入镜", angle_conflict=True)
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
                           peak_ok=hip < 145, sides=frozenset(knees),
                           support=measure_support(img, points, knees, True))


class PushupAnalyzer(BaseRepAnalyzer):
    exercise_type = "pushup"
    joints = _JointSet((11, 13, 15), (11, 23, 27), asymmetric=True)
    knee_joints = _JointSet((11, 13, 15), (11, 23, 25), asymmetric=True)
    hint = "请侧身展示俯卧撑，确保肩、肘、手腕、髋和脚踝入镜"
    start_hint = "请先撑起身体，回到直臂支撑位置"

    def measure(self, img, points, draw):
        start = self.reps.start
        if self.reps.depth and chain_visibility(points, (0, 11, 12, 13, 14, 15, 16, 23, 24)) >= JOINT_THRESHOLD:
            # 保持同一种机位判定，单帧踝点恢复不能把正面轨迹切换成侧面轨迹。
            use_front = (self.reps.start.front if self.reps.start else not any(
                chain_visibility(points, (27+s,)) >= JOINT_THRESHOLD and _horizontal(points, s)
                for s in (0, 1)))
            if use_front:
                support = front_support(img, points)
                if support:
                    elbows = {s: AngleCalculator.find_angle(img, points, 11+s, 13+s, 15+s, draw=draw)
                              for s in (0, 1)}
                    if None not in elbows.values() and abs(elbows[0]-elbows[1]) <= 48:
                        details = _details(elbows, mean(_angle(a, 90, 12) for a in elbows.values()))
                        return Observation(mean(elbows.values()), details, _side_angles("elbow", elbows),
                                           "正面仅评估屈伸，侧拍可检查躯干", front=True, support=support)
        # 斜侧拍近景可能裁掉脚踝。膝关节仍清晰时单独核验肩髋膝，不推断脚踝位置。
        # 连续跟踪期间固定参照，不能在半程或同一次回位时混算两套高度。
        knee = start.knee_support if start else (
            self.reps.depth is not None and
            not any(chain_visibility(points, (27+s,)) >= JOINT_THRESHOLD for s in (0, 1)) and
            any(self.knee_joints.confidence(points, [s]) >= JOINT_THRESHOLD for s in (0, 1)))
        joints = self.knee_joints if knee else self.joints
        elbows, body = joints.measure(img, points, draw, self.reps.sides)
        if knee:
            if not all(body[s] >= 145 and
                       abs(points[11+s][2]-points[25+s][2]) < .55 * _distance(points, 11+s, 25+s)
                       and _distance(points, 23+s, 25+s) >= .35 * _distance(points, 11+s, 23+s)
                       for s in elbows):
                return None
        elif not all(_horizontal(points, s) for s in elbows):
            return None
        if len(elbows) == 2 and abs(elbows[0]-elbows[1]) > 48 and not consistent_heights(points):
            raise _CaptureIssue("左右关节位置不一致，请保持身体入镜", angle_conflict=True)
        # 区分手掌支撑和前臂贴地的平板支撑。
        if not any(points[15+s][2] - points[13+s][2] > .35 * _distance(points, 13+s, 15+s)
                   for s in elbows):
            return None
        elbow, line = mean(elbows.values()), mean(body.values())
        if knee:
            # 没有踝部佐证，不能仅凭肘角变化计次，须由两条实测高度共同确认转折。
            return Observation(elbow, _details(elbows, mean(_angle(a, 90, 12) for a in elbows.values())),
                               {**_side_angles("elbow", elbows), "shoulder_hip_knee": round(line, 2)},
                               "仅评估上肢屈伸，拉远镜头可检查全身", sides=frozenset(elbows),
                               support=measure_support(img, points, elbows, False, knee_support=True),
                               knee_support=True, peak_ok=False)
        details = _details(elbows, mean(_angle(a, 90, 12) for a in elbows.values()),
                           alignment=_angle(line, 180, 10))
        hint = "保持肩、髋和脚踝一线" if line < 155 else "请展示下放位置" if elbow > 110 else "保持躯干稳定"
        return Observation(elbow, details, {**_side_angles("elbow", elbows), "body_line": round(line, 2)},
                           hint, sides=frozenset(elbows), support=measure_support(img, points, elbows, False))


class LungeAnalyzer(BaseRepAnalyzer):
    exercise_type = "lunge"
    joints = _JointSet((23, 25, 27), (11, 23, 25), both=True, asymmetric=True)
    hint = "请从斜侧方拍摄，双腿和两侧脚踝都需入镜"
    start_hint = "请先起身站稳，让两侧膝盖都入镜"

    def measure(self, img, points, draw):
        knees, hips = self.joints.measure(img, points, draw)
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
    joints = _JointSet((11, 13, 15), (23, 11, 13))
    hint = "请正面拍摄肩上推举，确保肩部、手肘和双手清晰可见"
    start_hint = "请先屈肘，让手臂回到肩侧起始位置"

    def measure(self, img, points, draw):
        elbows, shoulders = self.joints.measure(img, points, draw)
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
    joints = _JointSet((11, 13, 15), (23, 11, 13), asymmetric=True)
    hint = "请让肩、肘、腕和髋部入镜，保持上臂靠近躯干"
    start_hint = "请先放下前臂，上臂靠近身体"

    def measure(self, img, points, draw):
        elbows, arms = self.joints.measure(img, points, draw)
        if not elbows or not all(_upright(points, s) for s in elbows):
            return None
        # 交替弯举时只跟踪正在弯曲的一侧。另一臂必须已下放。
        # 两臂同时运动沿用双侧计一次的规则，不能跨臂拼出一个周期。
        if len(elbows) == 2:
            moving = min(elbows, key=elbows.get)
            other = 1 - moving
            difference = elbows[other] - elbows[moving]
            if difference > 20 and elbows[other] >= 145 and arms[other] <= 60:
                elbows, arms = {moving: elbows[moving]}, {moving: arms[moving]}
            elif difference > 48:
                raise _CaptureIssue("请完整下放一侧手臂后再交替")
        elbow, arm = mean(elbows.values()), mean(arms.values())
        if arm > 80:
            return None
        details = _details(elbows, mean(_angle(a, 60, 12) for a in elbows.values()),
                           alignment=_angle(arm, 20, 20))
        hint = "固定上臂，减少摆动" if arm > 50 else "请展示弯举顶点" if elbow > 85 else "保持上臂稳定"
        # 在摆臂或弓步中也可能测得较小的肘角。顶点要求手腕确实高于肘部。
        lifted = all(points[13+s][2] - points[15+s][2] > .10 * _distance(points, 11+s, 23+s)
                     for s in elbows)
        return Observation(elbow, details, {**_side_angles("elbow", elbows), "upper_arm": round(arm, 2)},
                           hint, peak_ok=lifted and arm <= 60, sides=frozenset(elbows))


class JumpingJackAnalyzer(BaseRepAnalyzer):
    exercise_type = "jumping_jack"
    joints = _JointSet((23, 11, 15), extra=(27,), both=True)
    hint = "请正面拍摄开合跳，双手和双脚都要入镜"
    start_hint = "请先收拢双脚，双手放在身体两侧"

    def measure(self, img, points, draw):
        arms, = self.joints.measure(img, points, draw)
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
        return Observation(arm, details, {"arm_open": round(arm, 2), "leg_ratio": round(spread, 3),
                                          "lower_arm_open": round(min(arms.values()), 2)},
                           hint, start_ok=spread < 1.35 and max(arms.values()) <= 55,
                           peak_ok=spread >= 1.8 and min(arms.values()) >= 130, sides=frozenset(arms))


class PlankAnalyzer:
    exercise_type = "plank"
    joints = _JointSet((11, 23, 27), extra=(13,))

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
            quality = self.joints.quality(status, img, points)
            return {**_missing(img, self.summary, hint, status, quality), "hold_time": self.summary.count}

        guide = "请侧拍支撑姿势，确保肩、肘、髋和脚踝清晰可见"
        try:
            body, = self.joints.measure(img, points, draw)
        except _CaptureIssue as issue:
            return reject(issue.hint or guide, issue.status)
        if not math.isfinite(now) or (self.last_time is not None and now <= self.last_time):
            return reject("画面时间异常，请保持姿势", "unstable")
        self.last_time = now
        # 单靠肩、髋、踝共线也会把平躺当作支撑。至少一侧需看到肩下的支点。
        supported = any(
            visible_chain(points, (13+s,)) and
            points[13+s][2] - points[11+s][2] > .18 * _distance(points, 11+s, 23+s)
            for s in body
        )
        if not supported or not all(_horizontal(points, s) for s in body):
            return reject(guide, "adjust")
        anchors = _anchors(img, points, body)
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
            "capture_hint": hint, "capture_quality": self.joints.quality("ready" if holding else "adjust"),
            "hold_time": self.summary.count, "summary": self.summary.result(),
            "chain_confidence": self.joints.confidence(points, body),
            "angles": {"body_angle": round(line, 2), "hip_offset_ratio": round(offset, 4),
                       "body_tilt": round(slope, 2)},
            "detailed_scores": details,
        }
