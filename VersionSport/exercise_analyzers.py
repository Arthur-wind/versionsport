import time
from typing import Dict, List, Optional

import numpy as np

from vision_core import ActionAnalyzer, AngleCalculator, PoseDetector, ScoringSystem


def _average(values: List[float]) -> float:
    return float(sum(values) / len(values)) if values else 0.0


def _distance(point_a, point_b) -> float:
    return float(np.linalg.norm(np.array(point_a) - np.array(point_b)))


def _ratio_score(current: float, target: float, tolerance: float, penalty: float = 35.0) -> float:
    diff = abs(current - target)
    if diff <= tolerance:
        return 100.0
    return max(0.0, 100.0 - (diff - tolerance) * penalty)


class BaseRepAnalyzer:
    def __init__(
        self,
        exercise_type: str,
        up_threshold: float,
        down_threshold: float,
        amplitude_target_range: float,
        speed_points: List[int],
        rep_direction: str = "up_to_down",
    ):
        self.detector = PoseDetector()
        self.angle_calculator = AngleCalculator()
        self.exercise_type = exercise_type
        self.up_threshold = up_threshold
        self.down_threshold = down_threshold
        self.amplitude_target_range = amplitude_target_range
        self.speed_points = speed_points
        self.rep_direction = rep_direction
        self.reset()

    def reset(self):
        self.count = 0
        self.stage = "ready"
        self.prev_lm_list = None
        self.speed_measurements: List[float] = []
        self.min_primary_angle = 180.0
        self.max_primary_angle = 0.0

    def _missing_pose_result(self, img):
        return {
            "img": img,
            "pose_detected": False,
            "count": self.count,
            "feedback": "请完整显示身体",
            "score": 0,
            "stage": self.stage,
            "angles": {},
            "detailed_scores": {},
        }

    def _update_speed_score(self, lm_list: List[List[int]]) -> float:
        speed = ActionAnalyzer.calculate_movement_speed(self.prev_lm_list, lm_list, self.speed_points, dt=1.0)
        self.speed_measurements.append(speed)
        if len(self.speed_measurements) > 10:
            self.speed_measurements.pop(0)
        avg_speed = float(np.mean(self.speed_measurements)) if self.speed_measurements else 0.0
        return min(100.0, avg_speed * 10.0)

    def _update_rep_state(self, primary_angle: float) -> bool:
        completed = False
        if self.rep_direction == "up_to_down":
            if primary_angle >= self.up_threshold:
                self.stage = "up"
            elif primary_angle <= self.down_threshold and self.stage == "up":
                self.stage = "down"
                self.count += 1
                completed = True
        else:
            if primary_angle <= self.down_threshold:
                self.stage = "down"
            elif primary_angle >= self.up_threshold and self.stage == "down":
                self.stage = "up"
                self.count += 1
                completed = True
        return completed

    def _build_total_score(self, detailed_scores: Dict[str, float], weights: Dict[str, float]) -> float:
        total_weight = 0.0
        total_score = 0.0
        for key, value in detailed_scores.items():
            if key not in weights:
                continue
            total_weight += weights[key]
            total_score += weights[key] * float(value)
        if total_weight == 0:
            return 0.0
        return round(total_score / total_weight, 1)


class SquatAnalyzer(BaseRepAnalyzer):
    def __init__(self):
        super().__init__(
            exercise_type="squat",
            up_threshold=160,
            down_threshold=95,
            amplitude_target_range=85,
            speed_points=[25, 26],
        )

    def analyze(self, frame, draw=True):
        img = self.detector.find_pose(frame, draw)
        lm_list = self.detector.find_position(img, draw)
        if len(lm_list) < 29:
            return self._missing_pose_result(img)

        left_knee_angle = self.angle_calculator.find_angle(img, lm_list, 23, 25, 27, draw)
        right_knee_angle = self.angle_calculator.find_angle(img, lm_list, 24, 26, 28, draw)
        left_hip_angle = self.angle_calculator.find_angle(img, lm_list, 11, 23, 25, draw)
        right_hip_angle = self.angle_calculator.find_angle(img, lm_list, 12, 24, 26, draw)

        avg_knee_angle = _average([left_knee_angle, right_knee_angle])
        avg_hip_angle = _average([left_hip_angle, right_hip_angle])

        self.min_primary_angle = min(self.min_primary_angle, avg_knee_angle)
        self.max_primary_angle = max(self.max_primary_angle, avg_knee_angle)

        speed_score = self._update_speed_score(lm_list)
        symmetry_score = ActionAnalyzer.calculate_symmetry(lm_list, [23, 25, 27], [24, 26, 28])
        angle_score = round(
            ScoringSystem.calculate_angle_score(avg_knee_angle, 95, tolerance=18) * 0.7
            + ScoringSystem.calculate_angle_score(avg_hip_angle, 100, tolerance=20) * 0.3,
            2,
        )
        amplitude_score = ScoringSystem.calculate_amplitude_score(
            self.max_primary_angle,
            self.min_primary_angle,
            target_range=self.amplitude_target_range,
        )

        detailed_scores = {
            "angle": round(angle_score, 2),
            "amplitude": round(amplitude_score, 2),
            "speed": round(speed_score, 2),
            "symmetry": round(symmetry_score, 2),
        }
        total_score = self._build_total_score(
            detailed_scores,
            {"angle": 0.5, "amplitude": 0.3, "speed": 0.15, "symmetry": 0.05},
        )

        rep_complete = self._update_rep_state(avg_knee_angle)
        if rep_complete:
            self.min_primary_angle = 180.0
            self.max_primary_angle = 0.0

        self.prev_lm_list = lm_list
        feedback = self._generate_feedback(avg_knee_angle, avg_hip_angle, total_score)

        return {
            "img": img,
            "pose_detected": True,
            "count": self.count,
            "feedback": feedback,
            "score": total_score,
            "stage": self.stage,
            "angles": {
                "left_knee": round(left_knee_angle, 2),
                "right_knee": round(right_knee_angle, 2),
                "left_hip": round(left_hip_angle, 2),
                "right_hip": round(right_hip_angle, 2),
            },
            "detailed_scores": detailed_scores,
        }

    def _generate_feedback(self, knee_angle: float, hip_angle: float, score: float) -> str:
        if knee_angle > 140:
            return "继续下蹲"
        if knee_angle < 70:
            return "下蹲过深，注意膝髋控制"
        if hip_angle < 80:
            return "保持上半身挺直"
        if score >= 90:
            return "动作标准"
        if score >= 75:
            return "动作良好，继续保持"
        return "注意膝盖与脚尖方向一致"


class PushupAnalyzer(BaseRepAnalyzer):
    def __init__(self):
        super().__init__(
            exercise_type="pushup",
            up_threshold=160,
            down_threshold=90,
            amplitude_target_range=80,
            speed_points=[13, 14, 15, 16],
        )

    def analyze(self, frame, draw=True):
        img = self.detector.find_pose(frame, draw)
        lm_list = self.detector.find_position(img, draw)
        if len(lm_list) < 29:
            return self._missing_pose_result(img)

        left_elbow_angle = self.angle_calculator.find_angle(img, lm_list, 11, 13, 15, draw)
        right_elbow_angle = self.angle_calculator.find_angle(img, lm_list, 12, 14, 16, draw)
        left_body_angle = self.angle_calculator.find_angle(img, lm_list, 11, 23, 27, draw)
        right_body_angle = self.angle_calculator.find_angle(img, lm_list, 12, 24, 28, draw)

        avg_elbow_angle = _average([left_elbow_angle, right_elbow_angle])
        avg_body_angle = _average([left_body_angle, right_body_angle])

        self.min_primary_angle = min(self.min_primary_angle, avg_elbow_angle)
        self.max_primary_angle = max(self.max_primary_angle, avg_elbow_angle)

        speed_score = self._update_speed_score(lm_list)
        symmetry_score = ActionAnalyzer.calculate_symmetry(lm_list, [11, 13, 15], [12, 14, 16])
        alignment_score = ScoringSystem.calculate_angle_score(avg_body_angle, 175, tolerance=15)
        angle_score = round(
            ScoringSystem.calculate_angle_score(avg_elbow_angle, 90, tolerance=18) * 0.7
            + alignment_score * 0.3,
            2,
        )
        amplitude_score = ScoringSystem.calculate_amplitude_score(
            self.max_primary_angle,
            self.min_primary_angle,
            target_range=self.amplitude_target_range,
        )

        detailed_scores = {
            "angle": round(angle_score, 2),
            "amplitude": round(amplitude_score, 2),
            "speed": round(speed_score, 2),
            "symmetry": round(symmetry_score, 2),
            "alignment": round(alignment_score, 2),
        }
        total_score = self._build_total_score(
            detailed_scores,
            {"angle": 0.4, "amplitude": 0.25, "speed": 0.15, "symmetry": 0.1, "alignment": 0.1},
        )

        rep_complete = self._update_rep_state(avg_elbow_angle)
        if rep_complete:
            self.min_primary_angle = 180.0
            self.max_primary_angle = 0.0

        self.prev_lm_list = lm_list
        feedback = self._generate_feedback(avg_elbow_angle, avg_body_angle, score=total_score)

        return {
            "img": img,
            "pose_detected": True,
            "count": self.count,
            "feedback": feedback,
            "score": total_score,
            "stage": self.stage,
            "angles": {
                "left_elbow": round(left_elbow_angle, 2),
                "right_elbow": round(right_elbow_angle, 2),
                "body_line": round(avg_body_angle, 2),
            },
            "detailed_scores": detailed_scores,
        }

    def _generate_feedback(self, elbow_angle: float, body_angle: float, score: float) -> str:
        if elbow_angle > 150:
            return "开始下放"
        if elbow_angle < 70:
            return "下放过深，控制节奏"
        if body_angle < 160:
            return "收紧核心，保持身体成一直线"
        if score >= 90:
            return "动作标准"
        if score >= 75:
            return "保持稳定发力"
        return "注意肘部角度和躯干稳定"


class LungeAnalyzer(BaseRepAnalyzer):
    def __init__(self):
        super().__init__(
            exercise_type="lunge",
            up_threshold=150,
            down_threshold=100,
            amplitude_target_range=55,
            speed_points=[25, 26, 27, 28],
        )

    def analyze(self, frame, draw=True):
        img = self.detector.find_pose(frame, draw)
        lm_list = self.detector.find_position(img, draw)
        if len(lm_list) < 29:
            return self._missing_pose_result(img)

        left_knee_angle = self.angle_calculator.find_angle(img, lm_list, 23, 25, 27, draw)
        right_knee_angle = self.angle_calculator.find_angle(img, lm_list, 24, 26, 28, draw)
        left_torso_angle = self.angle_calculator.find_angle(img, lm_list, 11, 23, 25, draw)
        right_torso_angle = self.angle_calculator.find_angle(img, lm_list, 12, 24, 26, draw)

        front_leg_angle = min(left_knee_angle, right_knee_angle)
        back_leg_angle = max(left_knee_angle, right_knee_angle)
        torso_angle = _average([left_torso_angle, right_torso_angle])

        self.min_primary_angle = min(self.min_primary_angle, front_leg_angle)
        self.max_primary_angle = max(self.max_primary_angle, front_leg_angle)

        speed_score = self._update_speed_score(lm_list)
        symmetry_score = ActionAnalyzer.calculate_symmetry(lm_list, [23, 25, 27], [24, 26, 28])
        alignment_score = ScoringSystem.calculate_angle_score(torso_angle, 165, tolerance=18)
        angle_score = round(
            ScoringSystem.calculate_angle_score(front_leg_angle, 95, tolerance=15) * 0.65
            + ScoringSystem.calculate_angle_score(back_leg_angle, 110, tolerance=20) * 0.35,
            2,
        )
        amplitude_score = ScoringSystem.calculate_amplitude_score(
            self.max_primary_angle,
            self.min_primary_angle,
            target_range=self.amplitude_target_range,
        )

        detailed_scores = {
            "angle": round(angle_score, 2),
            "amplitude": round(amplitude_score, 2),
            "speed": round(speed_score, 2),
            "symmetry": round(symmetry_score, 2),
            "alignment": round(alignment_score, 2),
        }
        total_score = self._build_total_score(
            detailed_scores,
            {"angle": 0.45, "amplitude": 0.25, "speed": 0.15, "symmetry": 0.05, "alignment": 0.1},
        )

        rep_complete = self._update_rep_state(front_leg_angle)
        if rep_complete:
            self.min_primary_angle = 180.0
            self.max_primary_angle = 0.0

        self.prev_lm_list = lm_list
        feedback = self._generate_feedback(front_leg_angle, torso_angle, total_score)

        return {
            "img": img,
            "pose_detected": True,
            "count": self.count,
            "feedback": feedback,
            "score": total_score,
            "stage": self.stage,
            "angles": {
                "left_knee": round(left_knee_angle, 2),
                "right_knee": round(right_knee_angle, 2),
                "torso": round(torso_angle, 2),
            },
            "detailed_scores": detailed_scores,
        }

    def _generate_feedback(self, front_leg_angle: float, torso_angle: float, score: float) -> str:
        if front_leg_angle > 135:
            return "继续下蹲，前膝对准脚尖"
        if front_leg_angle < 75:
            return "后膝不要落得过低"
        if torso_angle < 145:
            return "保持躯干直立"
        if score >= 90:
            return "弓步蹲动作标准"
        if score >= 75:
            return "保持前后腿稳定发力"
        return "注意前腿角度和身体平衡"


class ShoulderPressAnalyzer(BaseRepAnalyzer):
    def __init__(self):
        super().__init__(
            exercise_type="shoulder_press",
            up_threshold=155,
            down_threshold=105,
            amplitude_target_range=55,
            speed_points=[13, 14, 15, 16],
            rep_direction="down_to_up",
        )

    def analyze(self, frame, draw=True):
        img = self.detector.find_pose(frame, draw)
        lm_list = self.detector.find_position(img, draw)
        if len(lm_list) < 29:
            return self._missing_pose_result(img)

        left_elbow_angle = self.angle_calculator.find_angle(img, lm_list, 11, 13, 15, draw)
        right_elbow_angle = self.angle_calculator.find_angle(img, lm_list, 12, 14, 16, draw)
        left_shoulder_angle = self.angle_calculator.find_angle(img, lm_list, 23, 11, 13, draw)
        right_shoulder_angle = self.angle_calculator.find_angle(img, lm_list, 24, 12, 14, draw)

        avg_elbow_angle = _average([left_elbow_angle, right_elbow_angle])
        avg_shoulder_angle = _average([left_shoulder_angle, right_shoulder_angle])

        self.min_primary_angle = min(self.min_primary_angle, avg_elbow_angle)
        self.max_primary_angle = max(self.max_primary_angle, avg_elbow_angle)

        speed_score = self._update_speed_score(lm_list)
        symmetry_score = ActionAnalyzer.calculate_symmetry(lm_list, [11, 13, 15], [12, 14, 16])
        alignment_score = ScoringSystem.calculate_angle_score(avg_shoulder_angle, 160, tolerance=20)
        angle_score = round(
            ScoringSystem.calculate_angle_score(avg_elbow_angle, 170, tolerance=18) * 0.65
            + alignment_score * 0.35,
            2,
        )
        amplitude_score = ScoringSystem.calculate_amplitude_score(
            self.max_primary_angle,
            self.min_primary_angle,
            target_range=self.amplitude_target_range,
        )

        detailed_scores = {
            "angle": round(angle_score, 2),
            "amplitude": round(amplitude_score, 2),
            "speed": round(speed_score, 2),
            "symmetry": round(symmetry_score, 2),
            "alignment": round(alignment_score, 2),
        }
        total_score = self._build_total_score(
            detailed_scores,
            {"angle": 0.4, "amplitude": 0.2, "speed": 0.15, "symmetry": 0.1, "alignment": 0.15},
        )

        rep_complete = self._update_rep_state(avg_elbow_angle)
        if rep_complete:
            self.min_primary_angle = 180.0
            self.max_primary_angle = 0.0

        self.prev_lm_list = lm_list
        feedback = self._generate_feedback(avg_elbow_angle, avg_shoulder_angle, total_score)

        return {
            "img": img,
            "pose_detected": True,
            "count": self.count,
            "feedback": feedback,
            "score": total_score,
            "stage": self.stage,
            "angles": {
                "left_elbow": round(left_elbow_angle, 2),
                "right_elbow": round(right_elbow_angle, 2),
                "shoulder_drive": round(avg_shoulder_angle, 2),
            },
            "detailed_scores": detailed_scores,
        }

    def _generate_feedback(self, elbow_angle: float, shoulder_angle: float, score: float) -> str:
        if elbow_angle < 110:
            return "从肩部稳定发力向上推起"
        if shoulder_angle < 125:
            return "双手继续推至头顶"
        if score >= 90:
            return "推举动作标准"
        if score >= 75:
            return "注意保持双臂同步"
        return "避免耸肩，保持推举轨迹稳定"


class BicepCurlAnalyzer(BaseRepAnalyzer):
    def __init__(self):
        super().__init__(
            exercise_type="bicep_curl",
            up_threshold=150,
            down_threshold=70,
            amplitude_target_range=80,
            speed_points=[13, 14, 15, 16],
        )

    def analyze(self, frame, draw=True):
        img = self.detector.find_pose(frame, draw)
        lm_list = self.detector.find_position(img, draw)
        if len(lm_list) < 29:
            return self._missing_pose_result(img)

        left_elbow_angle = self.angle_calculator.find_angle(img, lm_list, 11, 13, 15, draw)
        right_elbow_angle = self.angle_calculator.find_angle(img, lm_list, 12, 14, 16, draw)
        left_upper_arm_angle = self.angle_calculator.find_angle(img, lm_list, 23, 11, 13, draw)
        right_upper_arm_angle = self.angle_calculator.find_angle(img, lm_list, 24, 12, 14, draw)

        avg_elbow_angle = _average([left_elbow_angle, right_elbow_angle])
        avg_upper_arm_angle = _average([left_upper_arm_angle, right_upper_arm_angle])

        self.min_primary_angle = min(self.min_primary_angle, avg_elbow_angle)
        self.max_primary_angle = max(self.max_primary_angle, avg_elbow_angle)

        speed_score = self._update_speed_score(lm_list)
        symmetry_score = ActionAnalyzer.calculate_symmetry(lm_list, [11, 13, 15], [12, 14, 16])
        alignment_score = ScoringSystem.calculate_angle_score(avg_upper_arm_angle, 25, tolerance=20)
        angle_score = round(
            ScoringSystem.calculate_angle_score(avg_elbow_angle, 60, tolerance=15) * 0.7
            + alignment_score * 0.3,
            2,
        )
        amplitude_score = ScoringSystem.calculate_amplitude_score(
            self.max_primary_angle,
            self.min_primary_angle,
            target_range=self.amplitude_target_range,
        )

        detailed_scores = {
            "angle": round(angle_score, 2),
            "amplitude": round(amplitude_score, 2),
            "speed": round(speed_score, 2),
            "symmetry": round(symmetry_score, 2),
            "alignment": round(alignment_score, 2),
        }
        total_score = self._build_total_score(
            detailed_scores,
            {"angle": 0.4, "amplitude": 0.25, "speed": 0.15, "symmetry": 0.1, "alignment": 0.1},
        )

        rep_complete = self._update_rep_state(avg_elbow_angle)
        if rep_complete:
            self.min_primary_angle = 180.0
            self.max_primary_angle = 0.0

        self.prev_lm_list = lm_list
        feedback = self._generate_feedback(avg_elbow_angle, avg_upper_arm_angle, total_score)

        return {
            "img": img,
            "pose_detected": True,
            "count": self.count,
            "feedback": feedback,
            "score": total_score,
            "stage": self.stage,
            "angles": {
                "left_elbow": round(left_elbow_angle, 2),
                "right_elbow": round(right_elbow_angle, 2),
                "upper_arm": round(avg_upper_arm_angle, 2),
            },
            "detailed_scores": detailed_scores,
        }

    def _generate_feedback(self, elbow_angle: float, upper_arm_angle: float, score: float) -> str:
        if elbow_angle > 140:
            return "开始向上弯举"
        if elbow_angle < 55:
            return "顶点稍作停顿再下放"
        if upper_arm_angle > 55:
            return "固定大臂，避免前后摆动"
        if score >= 90:
            return "弯举动作标准"
        if score >= 75:
            return "保持稳定节奏"
        return "注意肘部夹紧身体两侧"


class JumpingJackAnalyzer(BaseRepAnalyzer):
    def __init__(self):
        super().__init__(
            exercise_type="jumping_jack",
            up_threshold=150,
            down_threshold=45,
            amplitude_target_range=110,
            speed_points=[15, 16, 27, 28],
        )
        self.min_leg_ratio = 10.0
        self.max_leg_ratio = 0.0

    def reset(self):
        super().reset()
        self.min_leg_ratio = 10.0
        self.max_leg_ratio = 0.0

    def analyze(self, frame, draw=True):
        img = self.detector.find_pose(frame, draw)
        lm_list = self.detector.find_position(img, draw)
        if len(lm_list) < 29:
            return self._missing_pose_result(img)

        left_arm_angle = self.angle_calculator.find_angle(img, lm_list, 23, 11, 15, draw)
        right_arm_angle = self.angle_calculator.find_angle(img, lm_list, 24, 12, 16, draw)
        avg_arm_angle = _average([left_arm_angle, right_arm_angle])

        shoulder_width = max(
            _distance((lm_list[11][1], lm_list[11][2]), (lm_list[12][1], lm_list[12][2])),
            1.0,
        )
        ankle_distance = _distance((lm_list[27][1], lm_list[27][2]), (lm_list[28][1], lm_list[28][2]))
        leg_ratio = ankle_distance / shoulder_width

        self.min_primary_angle = min(self.min_primary_angle, avg_arm_angle)
        self.max_primary_angle = max(self.max_primary_angle, avg_arm_angle)
        self.min_leg_ratio = min(self.min_leg_ratio, leg_ratio)
        self.max_leg_ratio = max(self.max_leg_ratio, leg_ratio)

        speed_score = self._update_speed_score(lm_list)
        symmetry_score = ActionAnalyzer.calculate_symmetry(lm_list, [11, 15, 27], [12, 16, 28])
        angle_score = ScoringSystem.calculate_angle_score(avg_arm_angle, 170, tolerance=20)
        leg_width_score = _ratio_score(leg_ratio, 2.2, tolerance=0.35, penalty=35)
        arm_amplitude_score = ScoringSystem.calculate_amplitude_score(
            self.max_primary_angle,
            self.min_primary_angle,
            target_range=self.amplitude_target_range,
        )
        leg_amplitude = max(0.0, self.max_leg_ratio - self.min_leg_ratio)
        leg_amplitude_score = _ratio_score(leg_amplitude, 1.1, tolerance=0.2, penalty=45)
        amplitude_score = round((arm_amplitude_score + leg_amplitude_score) / 2.0, 2)

        detailed_scores = {
            "angle": round(angle_score, 2),
            "amplitude": round(amplitude_score, 2),
            "speed": round(speed_score, 2),
            "symmetry": round(symmetry_score, 2),
            "leg_width": round(leg_width_score, 2),
        }
        total_score = self._build_total_score(
            detailed_scores,
            {"angle": 0.35, "amplitude": 0.25, "speed": 0.2, "symmetry": 0.1, "leg_width": 0.1},
        )

        rep_complete = self._update_rep_state(avg_arm_angle, leg_ratio)
        if rep_complete:
            self.min_primary_angle = 180.0
            self.max_primary_angle = 0.0
            self.min_leg_ratio = 10.0
            self.max_leg_ratio = 0.0

        self.prev_lm_list = lm_list
        feedback = self._generate_feedback(avg_arm_angle, leg_ratio, total_score)

        return {
            "img": img,
            "pose_detected": True,
            "count": self.count,
            "feedback": feedback,
            "score": total_score,
            "stage": self.stage,
            "angles": {
                "arm_open": round(avg_arm_angle, 2),
                "leg_ratio": round(leg_ratio, 2),
            },
            "detailed_scores": detailed_scores,
        }

    def _update_rep_state(self, arm_angle: float, leg_ratio: float) -> bool:
        if arm_angle < self.down_threshold and leg_ratio < 1.35:
            self.stage = "closed"
            return False
        if arm_angle > self.up_threshold and leg_ratio > 1.95 and self.stage == "closed":
            self.stage = "open"
            self.count += 1
            return True
        return False

    def _generate_feedback(self, arm_angle: float, leg_ratio: float, score: float) -> str:
        if arm_angle < 130:
            return "双手继续举过头顶"
        if leg_ratio < 1.8:
            return "双脚打开更宽一些"
        if score >= 90:
            return "开合跳动作标准"
        if score >= 75:
            return "节奏稳定，继续保持"
        return "注意手脚同时打开和回收"


class PlankAnalyzer:
    def __init__(self):
        self.detector = PoseDetector()
        self.angle_calculator = AngleCalculator()
        self.reset()

    def reset(self):
        self.hold_start_time: Optional[float] = None
        self.total_hold_time = 0.0
        self.posture_scores: List[float] = []

    def analyze(self, frame, draw=True, *, timestamp: Optional[float] = None):
        current_time = time.monotonic() if timestamp is None else timestamp
        img = self.detector.find_pose(frame, draw)
        lm_list = self.detector.find_position(img, draw)
        if len(lm_list) < 29:
            self._finish_hold(current_time)
            return {
                "img": img,
                "pose_detected": False,
                "count": 0,
                "feedback": "请完整显示身体",
                "score": 0,
                "stage": "ready",
                "hold_time": 0,
                "angles": {},
                "detailed_scores": {},
            }

        left_shoulder = (lm_list[11][1], lm_list[11][2])
        left_hip = (lm_list[23][1], lm_list[23][2])
        left_ankle = (lm_list[27][1], lm_list[27][2])
        body_angle = self.angle_calculator.calculate_angle(left_shoulder, left_hip, left_ankle)

        diff_shoulder_hip = abs(lm_list[11][2] - lm_list[23][2])
        diff_hip_ankle = abs(lm_list[23][2] - lm_list[27][2])
        total_height = diff_shoulder_hip + diff_hip_ankle
        body_percentage = (diff_hip_ankle / total_height) * 100 if total_height > 0 else 50

        angle_score = ScoringSystem.calculate_angle_score(body_angle, 180, tolerance=15)
        alignment_score = ScoringSystem.calculate_angle_score(body_percentage, 50, tolerance=10)
        symmetry_score = ActionAnalyzer.calculate_symmetry(lm_list, [11, 23, 27], [12, 24, 28])
        total_score = round(angle_score * 0.5 + alignment_score * 0.3 + symmetry_score * 0.2, 1)

        self.posture_scores.append(total_score)
        if len(self.posture_scores) > 30:
            self.posture_scores.pop(0)

        avg_posture_score = round(float(np.mean(self.posture_scores)) if self.posture_scores else 0.0, 1)
        if total_score >= 70:
            if self.hold_start_time is None:
                self.hold_start_time = current_time
            current_hold_time = current_time - self.hold_start_time
        else:
            self._finish_hold(current_time)
            current_hold_time = 0.0

        feedback = self._generate_feedback(body_angle, body_percentage, avg_posture_score)
        hold_time = int(self.total_hold_time + current_hold_time)

        return {
            "img": img,
            "pose_detected": True,
            "count": hold_time,
            "feedback": feedback,
            "score": avg_posture_score,
            "stage": "holding" if self.hold_start_time is not None else "adjust",
            "hold_time": hold_time,
            "angles": {
                "body_angle": round(body_angle, 2),
                "body_percentage": round(body_percentage, 2),
            },
            "detailed_scores": {
                "angle": round(angle_score, 2),
                "alignment": round(alignment_score, 2),
                "symmetry": round(symmetry_score, 2),
            },
        }

    def _finish_hold(self, current_time: float):
        if self.hold_start_time is not None:
            self.total_hold_time += current_time - self.hold_start_time
            self.hold_start_time = None

    def _generate_feedback(self, body_angle: float, body_percentage: float, score: float) -> str:
        if body_angle < 165:
            return "注意头肩髋踝保持一条直线"
        if body_percentage < 45:
            return "臀部略高，向下收紧核心"
        if body_percentage > 55:
            return "臀部略低，避免塌腰"
        if score >= 90:
            return "平板支撑姿势标准"
        if score >= 70:
            return "保持核心稳定"
        return "继续调整姿势"
