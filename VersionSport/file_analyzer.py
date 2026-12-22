import base64
import math
import os
import tempfile
from typing import Any, Dict, Optional

import cv2
import numpy as np
from motion_session import MotionSession, VideoClock, target_fps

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
    photo_targets = {
        "squat": "下蹲时的侧面",
        "pushup": "屈肘下放时的侧面",
        "lunge": "前后分腿、屈膝下蹲的姿势",
        "shoulder_press": "手臂向上推举的姿势",
        "bicep_curl": "屈肘弯举的姿势",
        "jumping_jack": "手脚同时打开的姿势",
    }

    analyzer_factories = {
        "squat": SquatAnalyzer,
        "pushup": PushupAnalyzer,
        "plank": PlankAnalyzer,
        "lunge": LungeAnalyzer,
        "jumping_jack": JumpingJackAnalyzer,
        "shoulder_press": ShoulderPressAnalyzer,
        "bicep_curl": BicepCurlAnalyzer,
    }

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
            return {"error": result["feedback"], "success": False}
        if result.get("at_start"):
            return {"error": f"仅检测到起始姿势，请拍摄{self.photo_targets[exercise_type]}", "success": False}

        _, orig_buffer = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])
        original_image = "data:image/jpeg;base64," + base64.b64encode(orig_buffer).decode("utf-8")

        _, buffer = cv2.imencode(".jpg", result["img"], [cv2.IMWRITE_JPEG_QUALITY, 85])
        img_base64 = "data:image/jpeg;base64," + base64.b64encode(buffer).decode("utf-8")

        response_data = {
            "success": True,
            "exercise_type": exercise_type,
            "count": result.get("count", 0),
            "feedback": result.get("pose_feedback", result["feedback"]),
            "score": result["score"],
            "score_basis": "pose",
            "stage": result.get("stage", ""),
            "processed_image": img_base64,
            "original_image": original_image,
            "angles": result.get("angles", {}),
            "detailed_scores": result["detailed_scores"],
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
            fps = fps if math.isfinite(fps) and fps > 0 else 0
            clock = VideoClock(fps)
            if max_duration_seconds and fps and total_frames / fps > max_duration_seconds:
                return {"error": f"视频时长超过 {max_duration_seconds} 秒，请裁剪后再上传", "success": False}

            analyzer = self.analyzer_factories[exercise_type]()
            work = MotionSession(analyzer, exercise_type)
            frame_interval = self._choose_frame_interval(total_frames)
            # 与跟练的低帧率提示一致。长视频不能仅因帧数多就丢掉快速动作的峰值。
            min_fps = target_fps(exercise_type)
            frame_interval = min(frame_interval, max(1, int(fps / min_fps))) if fps > 0 else 1
            last_sample_index = max(total_frames - 1, 0) // frame_interval
            summary_indices = {
                index * frame_interval
                for index in np.linspace(0, last_sample_index, num=min(5, last_sample_index + 1), dtype=int)
            }

            video_cover = None
            raw_frame_index = -1
            analyzed_frames = 0
            summary_frames = []
            review = None
            last_hint = ""
            pending = None

            while True:
                ret, frame = cap.read()
                if ret:
                    raw_frame_index += 1
                    ms = clock.read(raw_frame_index, cap.get(cv2.CAP_PROP_POS_MSEC))
                    if ms is None:
                        break
                    if max_duration_seconds and ms >= max_duration_seconds * 1000:
                        return {"error": f"视频时长超过 {max_duration_seconds} 秒，请裁剪后再上传",
                                "success": False, "result_quality": work.quality(truncated=True)}
                    # 文件声明的帧数未必准确。只保留最后一张未采样帧到下一次读取。
                    if raw_frame_index % frame_interval:
                        pending = (frame, ms)
                        continue
                elif pending is not None:
                    frame, ms = pending
                else:
                    break
                pending = None
                result = work.process(frame, ms, draw=True)
                review = result.get("form_review")
                if not result["pose_detected"]:
                    last_hint = result["feedback"]
                    continue

                if video_cover is None:
                    _, cover_buffer = cv2.imencode(".jpg", result["img"], [cv2.IMWRITE_JPEG_QUALITY, 80])
                    video_cover = "data:image/jpeg;base64," + base64.b64encode(cover_buffer).decode("utf-8")
                analyzed_frames += 1
                if (not summary_frames or raw_frame_index in summary_indices) and len(summary_frames) < 5:
                    _, buffer = cv2.imencode(".jpg", result["img"], [cv2.IMWRITE_JPEG_QUALITY, 80])
                    summary_frames.append(
                        {
                            "frame_number": raw_frame_index,
                            "count": result.get("count", 0),
                            "feedback": result["feedback"],
                            "score": result["score"],
                            "stage": result.get("stage", ""),
                            "processed_image": "data:image/jpeg;base64," + base64.b64encode(buffer).decode("utf-8"),
                            "angles": result.get("angles", {}),
                            "detailed_scores": result["detailed_scores"],
                        }
                    )

            final = work.finish(truncated=total_frames > raw_frame_index + 1, missing_clock=clock.broken)
            summary = final["summary"]
            failure = {"success": False, "result_quality": final["result_quality"]}
            if raw_frame_index < 0:
                return {**failure, "error": "无法从视频中提取可分析帧"}
            if clock.broken:
                return {**failure, "error": "视频时间戳异常，请重新录制"}
            if analyzed_frames == 0:
                return {**failure, "error": last_hint or "未识别到清晰的动作，请重新拍摄"}
            if not summary:
                reason = ("有效支撑不足 1 秒，请保持姿势并确保全身入镜" if exercise_type == "plank"
                          else "未识别到完整动作，请从起始姿势开始，完成动作后回到起始姿势")
                return {**failure, "error": reason}

            duration_seconds = clock.last / 1000 + (1 / fps if fps else 0)
            return {
                "success": True,
                "result_quality": final["result_quality"],
                "timestamp_source": clock.source,
                "exercise_type": exercise_type,
                "summary": {
                    **summary,
                    "form_review": review,
                    "total_frames": raw_frame_index + 1,
                    "analyzed_frames": analyzed_frames,
                    "fps": fps,
                    "video_duration_seconds": round(duration_seconds, 2),
                    "frame_interval": frame_interval,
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
