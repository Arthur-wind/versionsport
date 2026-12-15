import base64
import os
import tempfile
from typing import Any, Dict, Optional, Tuple

import cv2
import numpy as np

from exercise_analyzers import (
    BicepCurlAnalyzer,
    JumpingJackAnalyzer,
    LungeAnalyzer,
    PlankAnalyzer,
    PushupAnalyzer,
    ShoulderPressAnalyzer,
    SquatAnalyzer,
)


class FileAnalyzer:
    analyzer_factories = {
        "squat": SquatAnalyzer,
        "pushup": PushupAnalyzer,
        "plank": PlankAnalyzer,
        "lunge": LungeAnalyzer,
        "jumping_jack": JumpingJackAnalyzer,
        "shoulder_press": ShoulderPressAnalyzer,
        "bicep_curl": BicepCurlAnalyzer,
    }

    def _build_image_scores(self, exercise_type: str, result: Dict[str, Any]) -> Tuple[float, Dict[str, Any]]:
        detailed_scores = dict(result.get("detailed_scores") or {})
        if not detailed_scores:
            return float(result.get("score", 0) or 0), detailed_scores

        if exercise_type == "plank":
            return float(result.get("score", 0) or 0), detailed_scores

        # 静态图片无法可靠反映动作幅度，因此图片分析不计入幅度权重。
        weight_map = {
            "angle": 0.4,
            "alignment": 0.15,
            "symmetry": 0.1,
            "leg_width": 0.1,
        }

        filtered_scores = {}
        used_weight = 0.0
        total_score = 0.0
        for key, value in detailed_scores.items():
            if key in ("speed", "amplitude") or key not in weight_map:
                continue
            numeric = round(float(value or 0), 2)
            filtered_scores[key] = numeric
            total_score += numeric * weight_map[key]
            used_weight += weight_map[key]

        if used_weight == 0:
            return float(result.get("score", 0) or 0), detailed_scores

        image_score = round(total_score / used_weight, 2)
        return image_score, filtered_scores

    def analyze_image(self, image_bytes: bytes, exercise_type: str = "squat") -> Dict[str, Any]:
        if exercise_type not in self.analyzer_factories:
            return {"error": f"不支持的运动类型: {exercise_type}", "success": False}

        if not image_bytes:
            return {"error": "无法解码图像", "success": False}
        nparr = np.frombuffer(image_bytes, np.uint8)
        img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        if img is None:
            return {"error": "无法解码图像", "success": False}

        analyzer = self.analyzer_factories[exercise_type]()
        try:
            result = analyzer.analyze(img.copy(), draw=True)
        finally:
            analyzer.detector.close()

        if not result["pose_detected"]:
            return {"error": "图片中未识别到人体，请确保全身入镜后重试", "success": False}

        _, orig_buffer = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])
        original_image = "data:image/jpeg;base64," + base64.b64encode(orig_buffer).decode("utf-8")
        image_score, image_detailed_scores = self._build_image_scores(exercise_type, result)

        _, buffer = cv2.imencode(".jpg", result["img"], [cv2.IMWRITE_JPEG_QUALITY, 85])
        img_base64 = "data:image/jpeg;base64," + base64.b64encode(buffer).decode("utf-8")

        response_data = {
            "success": True,
            "exercise_type": exercise_type,
            "count": result.get("count", 0),
            "feedback": result.get("feedback", ""),
            "score": image_score,
            "stage": result.get("stage", ""),
            "processed_image": img_base64,
            "original_image": original_image,
            "angles": result.get("angles", {}),
            "detailed_scores": image_detailed_scores,
        }

        if exercise_type == "plank":
            response_data["hold_time"] = result.get("hold_time", 0)

        return response_data

    def _choose_frame_interval(self, total_frames: int) -> int:
        if total_frames > 900:
            return 4
        if total_frames > 450:
            return 3
        if total_frames > 240:
            return 2
        return 1

    def analyze_video(
        self,
        video_bytes: bytes,
        exercise_type: str = "squat",
        max_duration_seconds: Optional[int] = None,
    ) -> Dict[str, Any]:
        if exercise_type not in self.analyzer_factories:
            return {"error": f"不支持的运动类型: {exercise_type}", "success": False}

        temp_video_path = None
        cap = None
        analyzer = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=".mp4") as temp_file:
                temp_video_path = temp_file.name
                temp_file.write(video_bytes)

            cap = cv2.VideoCapture(temp_video_path)
            if not cap.isOpened():
                return {"error": "无法打开视频文件", "success": False}

            total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 0)
            duration_seconds = (total_frames / fps) if fps > 0 else 0
            if max_duration_seconds and duration_seconds > max_duration_seconds:
                return {
                    "error": f"视频时长超过 {max_duration_seconds} 秒，请裁剪后再上传",
                    "success": False,
                }

            analyzer = self.analyzer_factories[exercise_type]()
            frame_interval = self._choose_frame_interval(total_frames)
            last_sample_index = max(total_frames - 1, 0) // frame_interval
            summary_indices = {
                index * frame_interval
                for index in np.linspace(0, last_sample_index, num=min(5, last_sample_index + 1), dtype=int)
            }

            video_cover = None
            raw_frame_index = -1
            analyzed_frames = 0
            scores = []
            feedback_counts: Dict[str, int] = {}
            summary_frames = []
            last_count = 0

            detailed_keys = ("angle", "amplitude", "speed", "symmetry", "alignment", "leg_width")
            detailed_sum = {k: 0.0 for k in detailed_keys}
            detailed_count = {k: 0 for k in detailed_keys}

            while True:
                ret, frame = cap.read()
                if not ret:
                    break
                raw_frame_index += 1

                frame_timestamp = (
                    raw_frame_index / fps
                    if fps > 0
                    else max(0, cap.get(cv2.CAP_PROP_POS_MSEC)) / 1000
                )
                if max_duration_seconds and frame_timestamp >= max_duration_seconds:
                    return {
                        "error": f"视频时长超过 {max_duration_seconds} 秒，请裁剪后再上传",
                        "success": False,
                    }
                if raw_frame_index % frame_interval != 0:
                    continue

                if exercise_type == "plank":
                    result = analyzer.analyze(frame, draw=True, timestamp=frame_timestamp)
                else:
                    result = analyzer.analyze(frame, draw=True)
                if not result["pose_detected"]:
                    continue

                if video_cover is None:
                    _, cover_buffer = cv2.imencode(".jpg", result["img"], [cv2.IMWRITE_JPEG_QUALITY, 80])
                    video_cover = "data:image/jpeg;base64," + base64.b64encode(cover_buffer).decode("utf-8")
                analyzed_frames += 1
                last_count = int(result.get("count", last_count) or 0)

                score = float(result.get("score", 0) or 0)
                scores.append(score)

                feedback = result.get("feedback", "")
                feedback_counts[feedback] = feedback_counts.get(feedback, 0) + 1

                detailed_scores = result.get("detailed_scores") or {}
                for key, value in detailed_scores.items():
                    if key in detailed_sum:
                        detailed_sum[key] += float(value or 0)
                        detailed_count[key] += 1

                if (not summary_frames or raw_frame_index in summary_indices) and len(summary_frames) < 5:
                    _, buffer = cv2.imencode(".jpg", result["img"], [cv2.IMWRITE_JPEG_QUALITY, 80])
                    summary_frames.append(
                        {
                            "frame_number": raw_frame_index,
                            "count": result.get("count", 0),
                            "feedback": feedback,
                            "score": score,
                            "stage": result.get("stage", ""),
                            "processed_image": "data:image/jpeg;base64," + base64.b64encode(buffer).decode("utf-8"),
                            "angles": result.get("angles", {}),
                            "detailed_scores": detailed_scores,
                        }
                    )

            if raw_frame_index < 0:
                return {"error": "无法从视频中提取可分析帧", "success": False}
            if analyzed_frames == 0:
                return {"error": "视频中未识别到人体，请确保全身入镜后重试", "success": False}

            duration_seconds = (raw_frame_index + 1) / fps if fps > 0 else frame_timestamp
            avg_score = float(np.mean(scores))
            max_score = float(np.max(scores))
            min_score = float(np.min(scores))
            most_common_feedback = max(feedback_counts, key=feedback_counts.get)

            detailed_scores_avg = {}
            for key in detailed_keys:
                if detailed_count[key] > 0:
                    detailed_scores_avg[key] = round(detailed_sum[key] / detailed_count[key], 2)

            return {
                "success": True,
                "exercise_type": exercise_type,
                "summary": {
                    "total_frames": raw_frame_index + 1,
                    "analyzed_frames": analyzed_frames,
                    "fps": fps,
                    "duration_seconds": round(duration_seconds, 2),
                    "frame_interval": frame_interval,
                    "final_count": last_count,
                    "avg_score": round(avg_score, 2),
                    "max_score": round(max_score, 2),
                    "min_score": round(min_score, 2),
                    "most_common_feedback": most_common_feedback,
                    "feedback_distribution": feedback_counts,
                    "detailed_scores_avg": detailed_scores_avg,
                },
                "frames": summary_frames,
                "video_cover": video_cover,
            }
        finally:
            try:
                if cap is not None:
                    cap.release()
                if temp_video_path:
                    os.remove(temp_video_path)
            finally:
                if analyzer is not None:
                    analyzer.detector.close()

    def reset_analyzer(self, exercise_type: str = "squat") -> Dict[str, Any]:
        if exercise_type not in self.analyzer_factories:
            return {"error": f"不支持的运动类型: {exercise_type}", "success": False}

        # 保留旧调用方式，每次上传已经使用独立的分析器。
        return {"success": True, "message": f"{exercise_type} 分析器已重置"}
