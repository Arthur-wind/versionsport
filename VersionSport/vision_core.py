import cv2
import mediapipe as mp
import numpy as np
import math
from typing import Dict, List, Tuple, Optional


class PoseDetector:
    def __init__(self, mode=False, complexity=1, smooth=True, detection_conf=0.5, track_conf=0.5):
        self.mp_pose = mp.solutions.pose
        self.mp_draw = mp.solutions.drawing_utils
        self.pose = self.mp_pose.Pose(
            static_image_mode=mode,
            model_complexity=complexity,
            smooth_landmarks=smooth,
            min_detection_confidence=detection_conf,
            min_tracking_confidence=track_conf
        )
        self.results = None

    def close(self):
        self.pose.close()

    def reset_tracking(self):
        """新工作段不能沿用定位阶段的平滑和跟踪窗口。"""
        if getattr(self, "pose", None) is not None:
            self.pose.reset()
        self.results = None

    def find_pose(self, img, draw=True):
        img_rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        self.results = self.pose.process(img_rgb)
        
        if self.results.pose_landmarks and draw:
            self.mp_draw.draw_landmarks(
                img, 
                self.results.pose_landmarks, 
                self.mp_pose.POSE_CONNECTIONS
            )
        return img

    def find_position(self, img, draw=True):
        lm_list = []
        if self.results.pose_landmarks:
            h, w = img.shape[:2]
            for idx, lm in enumerate(self.results.pose_landmarks.landmark):
                # 保留亚像素坐标和可见度，画面外的推测位置不能用于评分。
                x, y = lm.x * w, lm.y * h
                visibility = lm.visibility if 0 <= x < w and 0 <= y < h else 0.0
                lm_list.append([idx, x, y, visibility])
                if draw and visibility >= MIN_VISIBILITY:
                    cv2.circle(img, (round(x), round(y)), 5, (255, 0, 0), cv2.FILLED)
        return lm_list


MIN_VISIBILITY = 0.55


def chain_visibility(points, indices):
    """关节链的可信度取最弱的一点。兼容仅提供 [id, x, y] 的旧调用。"""
    quality = 1.
    for index in indices:
        if index >= len(points) or len(points[index]) < 3:
            return 0.
        point = points[index]
        if not all(math.isfinite(v) for v in point[1:3]):
            return 0.
        if len(point) > 3:
            if not 0 <= point[3] <= 1:
                return 0.
            quality = min(quality, point[3])
    return quality


def visible_chain(points, indices):
    return chain_visibility(points, indices) >= MIN_VISIBILITY


class AngleCalculator:
    @staticmethod
    def calculate_angle(a, b, c):
        a = np.array(a)
        b = np.array(b)
        c = np.array(c)
        
        radians = np.arctan2(c[1]-b[1], c[0]-b[0]) - np.arctan2(a[1]-b[1], a[0]-b[0])
        angle = np.abs(radians * 180.0 / np.pi)
        
        if angle > 180.0:
            angle = 360 - angle
            
        return angle

    @staticmethod
    def find_angle(img, lm_list, p1, p2, p3, draw=True):
        if not visible_chain(lm_list, (p1, p2, p3)):
            return None
        
        x1, y1 = lm_list[p1][1], lm_list[p1][2]
        x2, y2 = lm_list[p2][1], lm_list[p2][2]
        x3, y3 = lm_list[p3][1], lm_list[p3][2]
        
        if min(math.hypot(x1-x2, y1-y2), math.hypot(x2-x3, y2-y3)) < 2:
            return None
        angle = float(AngleCalculator.calculate_angle((x1, y1), (x2, y2), (x3, y3)))
        
        if draw:
            x1, y1, x2, y2, x3, y3 = map(round, (x1, y1, x2, y2, x3, y3))
            cv2.line(img, (x1, y1), (x2, y2), (255, 255, 255), 3)
            cv2.line(img, (x2, y2), (x3, y3), (255, 255, 255), 3)
            cv2.circle(img, (x1, y1), 5, (0, 0, 255), cv2.FILLED)
            cv2.circle(img, (x2, y2), 5, (0, 0, 255), cv2.FILLED)
            cv2.circle(img, (x3, y3), 5, (0, 0, 255), cv2.FILLED)
            
            cv2.putText(img, str(int(angle)), (x2-50, y2+50), 
                       cv2.FONT_HERSHEY_SIMPLEX, 1, (255, 255, 255), 2)
        
        return angle


class ActionAnalyzer:
    @staticmethod
    def calculate_symmetry(lm_list, left_points, right_points):
        if len(lm_list) < 33:
            return 0
        
        symmetry_score = 0
        count = 0
        
        for left_idx, right_idx in zip(left_points, right_points):
            if left_idx < len(lm_list) and right_idx < len(lm_list):
                left_y = lm_list[left_idx][2]
                right_y = lm_list[right_idx][2]
                diff = abs(left_y - right_y)
                symmetry_score += max(0, 100 - diff)
                count += 1
        
        return symmetry_score / count if count > 0 else 0

    @staticmethod
    def calculate_movement_speed(prev_lm_list, curr_lm_list, point_indices, dt):
        if not prev_lm_list or not curr_lm_list or dt <= 0:
            return 0
        
        total_movement = 0
        count = 0
        
        for idx in point_indices:
            if idx < len(curr_lm_list) and idx < len(prev_lm_list):
                dx = curr_lm_list[idx][1] - prev_lm_list[idx][1]
                dy = curr_lm_list[idx][2] - prev_lm_list[idx][2]
                distance = math.sqrt(dx**2 + dy**2)
                total_movement += distance
                count += 1
        
        return total_movement / count / dt if count > 0 else 0


class ExerciseCounter:
    def __init__(self, exercise_type):
        self.exercise_type = exercise_type
        self.count = 0
        self.stage = None
        self.feedback = "准备开始"

    def update(self, angle, body_percentage=None):
        if self.exercise_type == "squat":
            return self._analyze_squat(angle)
        elif self.exercise_type == "pushup":
            return self._analyze_pushup(angle)
        elif self.exercise_type == "plank":
            return self._analyze_plank(body_percentage)
        return False

    def _analyze_squat(self, knee_angle):
        if knee_angle > 160:
            self.stage = "up"
            self.feedback = "下蹲"
        
        if knee_angle < 90 and self.stage == "up":
            self.stage = "down"
            self.count += 1
            self.feedback = f"完成 {self.count} 次"
            return True
        return False

    def _analyze_pushup(self, elbow_angle):
        if elbow_angle > 160:
            self.stage = "up"
            self.feedback = "下放"
        
        if elbow_angle < 90 and self.stage == "up":
            self.stage = "down"
            self.count += 1
            self.feedback = f"完成 {self.count} 次"
            return True
        return False

    def _analyze_plank(self, body_percentage):
        if body_percentage and 80 <= body_percentage <= 95:
            self.feedback = "姿势标准"
            return True
        elif body_percentage:
            if body_percentage < 80:
                self.feedback = "臀部太高"
            else:
                self.feedback = "臀部过低"
        return False


class ScoringSystem:
    @staticmethod
    def calculate_action_score(angle_score, amplitude_score, speed_score, symmetry_score, 
                             weights={'angle': 0.4, 'amplitude': 0.3, 'speed': 0.2, 'symmetry': 0.1}):
        total_score = (
            weights['angle'] * angle_score +
            weights['amplitude'] * amplitude_score +
            weights['speed'] * speed_score +
            weights['symmetry'] * symmetry_score
        )
        return round(total_score, 1)

    @staticmethod
    def get_grade(score):
        if score >= 90:
            return "优秀", (0, 255, 0)
        elif score >= 75:
            return "良好", (136, 255, 0)
        elif score >= 60:
            return "合格", (0, 255, 255)
        else:
            return "需要改进", (0, 0, 255)

    @staticmethod
    def calculate_angle_score(current_angle, target_angle, tolerance=15):
        diff = abs(current_angle - target_angle)
        if diff <= tolerance:
            return 100
        else:
            return max(0, 100 - (diff - tolerance) * 2)

    @staticmethod
    def calculate_amplitude_score(max_angle, min_angle, target_range):
        actual_range = max_angle - min_angle
        diff = abs(actual_range - target_range)
        if diff <= 10:
            return 100
        else:
            return max(0, 100 - diff * 2)
