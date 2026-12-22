"""同一工作窗口的三入口回归。替换关节检测和输入容器，保留解码、计分和结算。"""

import asyncio
import base64
from datetime import datetime, timedelta, timezone
import json
import unittest
from unittest.mock import AsyncMock, patch

import cv2
import numpy as np

from file_analyzer import FileAnalyzer
from follow_frames import HEADER
from vision_core import PoseDetector

with patch("dotenv.load_dotenv", return_value=False):
    import api_server as api
    from test_scoring_pipeline import MOVEMENTS, jumping_jack, plank, squat


def track(poses, *, times=None, step=150, resize_at=None):
    """用灰度块标记帧序号。抽帧、乱序或重复解码都按实际图像取关节。"""
    times = times if times is not None else [step * i for i in range(len(poses))]
    rows = []
    for i, (ms, points) in enumerate(zip(times, poses, strict=True)):
        side = 192 if resize_at is not None and i < resize_at else 160
        pixels = np.full((side, side, 3), (i + 1) * 10, np.uint8)
        joints = [[j, x * side / 320, y * side / 320, v] for j, x, y, v in points]
        rows.append((ms, pixels, joints))
    return rows


def packet(row, offset, *, seq=None, work=True, settle=False):
    ms, pixels, _ = row
    h, w = pixels.shape[:2]
    if seq is not None:
        header = HEADER.pack(b"VSF1", w, h, seq, ms + offset, 5, 0, int(work), 0)
        return {"type": "websocket.receive",
                "bytes": header + cv2.cvtColor(pixels, cv2.COLOR_BGR2YUV_I420).tobytes()}
    encoding = "rgba" if ms == 0 else "i420"
    code = cv2.COLOR_BGR2RGBA if encoding == "rgba" else cv2.COLOR_BGR2YUV_I420
    data = base64.b64encode(cv2.cvtColor(pixels, code)).decode()
    payload = dict(type="frame", data=data, encoding=encoding, width=w, height=h,
                   capture_ms=ms + offset, preview=False)
    if settle:
        payload["settle_v1"] = True
    return json.dumps(payload)


class EntryContractTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("mysql.connector.connect", side_effect=AssertionError("外部数据库")))
        self.enterContext(patch("mysql.connector.pooling.MySQLConnectionPool", side_effect=AssertionError("连接池")))
        self.enterContext(patch.object(api, "_follow_group_duration", return_value=30))
        user = dict(user_id=7, expires_at=datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1))
        self.enterContext(patch.object(api, "_get_app_session", return_value=user))
        self.enterContext(patch.object(PoseDetector, "__init__", return_value=None))
        self.enterContext(patch.object(PoseDetector, "close", return_value=None))
        self.enterContext(patch.object(PoseDetector, "find_pose", lambda detector, img, draw: img))
        self.enterContext(patch.object(PoseDetector, "find_position",
                                      lambda detector, img, draw: self.rows[round(img[0, 0, 0] / 10) - 1][2]))

    def upload(self, exercise, fps, *, declared=None, pts=None):
        index = -1

        def read():
            nonlocal index
            index += 1
            if index >= len(self.rows):
                return False, None
            return True, self.rows[index][1].copy()

        def metadata(prop):
            if prop == cv2.CAP_PROP_POS_MSEC and 0 <= index < len(self.rows):
                return pts[index] if pts is not None else self.rows[index][0] + 807
            return {cv2.CAP_PROP_FRAME_COUNT: declared or len(self.rows), cv2.CAP_PROP_FPS: fps}.get(prop, 0)

        with patch("file_analyzer.tempfile"), patch("file_analyzer.os"), patch("cv2.VideoCapture") as capture:
            stream = capture.return_value
            stream.isOpened.return_value = True
            stream.get.side_effect = metadata
            stream.read.side_effect = read
            result = FileAnalyzer().analyze_video(b"synthetic", exercise)
            stream.release.assert_called_once()
        return result

    def socket(self, exercise, requests, *, follow=False):
        ws = AsyncMock()
        ws.headers = {"authorization": "Bearer simulated"}
        if follow:
            ws.receive.side_effect = [*requests, {"type": "websocket.disconnect"}]
            handler = api.websocket_follow
        else:
            ws.receive_text.side_effect = [*requests, api.WebSocketDisconnect()]
            handler = api.websocket_analyze
        asyncio.run(handler(ws, "entry-contract", exercise))
        self.assertNotIn((7, "entry-contract"), api.active_sessions)
        replies = [call.args[0] for call in ws.send_json.await_args_list]
        json.dumps(replies, allow_nan=False)
        return replies

    def camera(self, exercise, follow, settle):
        # 三种不同的时钟原点；仅跟练有三帧定位，工作起势和时间差完全相同。
        if follow:
            requests = [packet(self.rows[0], 300 * i, seq=i, work=False) for i in (1, 2, 3)]
            if settle:
                requests.append({"type": "websocket.receive", "text": '{"type":"settle_v1"}'})
            requests.extend(packet(row, 1120, seq=i) for i, row in enumerate(self.rows, 4))
            if settle:
                requests.append({"type": "websocket.receive",
                                 "text": json.dumps(dict(type="finish", seq=len(self.rows) + 3))})
        else:
            requests = [packet(row, 7213, settle=settle) for row in self.rows]
            if settle:
                requests.append(json.dumps(dict(type="finish", capture_ms=7213 + self.rows[-1][0])))
        replies = self.socket(exercise, requests, follow=follow)
        if follow:
            self.assertTrue(replies[2]["stable"])
            self.assertTrue(all(not r["summary"] for r in replies[:3]))
            replies = replies[3:]
        if settle:
            self.assertEqual(replies[-1]["type"], "final_result")
        frames = replies[:-1] if settle else replies
        self.assertEqual(len(frames), len(self.rows))
        self.assertTrue(all(r["type"] == "analysis_result" for r in frames))
        if settle:
            self.assertEqual(replies[-1]["capture_ms"], frames[-1]["capture_ms"])
            if follow:
                self.assertEqual(replies[-1]["seq"], frames[-1]["seq"])
                self.assertFalse(any(r.get("receipt") for r in frames))
        return replies[-1]

    def compare(self, exercise, rows, count, *, fps=4, settle=True, quality=None):
        self.rows = rows
        analyzer = FileAnalyzer.analyzer_factories[exercise]
        analyze = analyzer.analyze
        histories, outputs = [], []

        def observe(instance, frame, draw=True, *, timestamp=None):
            result = analyze(instance, frame, draw=draw, timestamp=timestamp)
            history.append((timestamp, result["count"], result["summary"]))
            return result

        # 透传分析器，记录全部内部摘要。跟练对外只公开三个成绩字段。
        with patch.object(analyzer, "analyze", observe):
            for entry in ("upload", "live", "follow"):
                history = []
                result = self.upload(exercise, fps) if entry == "upload" else self.camera(
                    exercise, entry == "follow", settle)
                histories.append(history[3:] if entry == "follow" else history)
                outputs.append(result)
        _, actual, summary = histories[1][-1]
        self.assertEqual(actual, count)
        for output, history in zip(outputs, histories, strict=True):
            self.assertEqual(history[-1][1:], (actual, summary))
            self.assertEqual([round(t * 1000) for t, _, _ in history], [ms for ms, _, _ in rows])
            self.assertEqual(history, histories[1])
            if summary is None:
                self.assertIsNone(output.get("summary"))
            else:
                for key in ("final_count", "avg_score", "duration_seconds"):
                    self.assertEqual(output["summary"][key], summary[key])
        if settle:
            grade = outputs[0]["result_quality"]
            self.assertEqual(grade, outputs[1]["result_quality"])
            self.assertEqual(grade, outputs[2]["result_quality"])
            if quality:
                self.assertEqual(grade["status"], quality)
            trusted = grade["status"] == "trusted"
            self.assertEqual(bool(outputs[1].get("score_receipt")), trusted)
            self.assertEqual(bool(outputs[2].get("receipt")), trusted)
            if not trusted:
                self.assertTrue(grade["reasons"])
        return summary

    def test_variable_rate_squat_uses_presentation_times_even_without_finish(self):
        rows = track([squat(a) for a in (170, 130, 90, 125, 170)], times=[0, 150, 400, 600, 800])
        self.assertEqual(self.compare("squat", rows, 1, settle=False)["duration_seconds"], .8)

    def test_variable_rate_plank_excludes_preparation_and_fractional_second(self):
        rows = track([plank()] * 9, times=[0, 200, 400, 580, 800, 1025, 1260, 1500, 1600])
        self.assertEqual(self.compare("plank", rows, 1, settle=False)["duration_seconds"], 1.6)

    def test_all_complete_movements_and_final_frame_return(self):
        for name, (build, _, angles) in MOVEMENTS.items():
            with self.subTest(exercise=name):
                rows = track([build(a) for a in angles + angles[-2::-1]])
                self.compare(name, rows, 1, quality="trusted")
        self.compare("plank", track([plank()] * 9), 1, quality="trusted")

    def test_partial_hold_and_isolated_peak(self):
        for angle in (125, 90):
            with self.subTest(peak=angle):
                rows = track([squat(a) for a in (170, 140, 125, 125, angle, 125, 125, 140, 170)])
                self.compare("squat", rows, 0, quality="unavailable")

    def test_resolution_switch_and_brief_occlusion_with_observed_peak(self):
        poses = [squat(a) for a in (170, 145, 120, 95, 90, 105, 125, 145, 170)]
        poses[3][25][3] = .1
        self.compare("squat", track(poses, resize_at=2), 1, quality="trusted")
        poses[4][25][3] = .1
        self.compare("squat", track(poses, resize_at=2), 0, quality="unavailable")

    def test_lost_tail_cannot_bank_previous_preview(self):
        poses = [squat(a) for a in (170, 130, 90, 125, 170)] + [[]] * 15
        self.compare("squat", track(poses), 1, quality="unavailable")

    def test_sparse_fast_jacks_do_not_invent_missing_peak(self):
        for peak, count, quality in ((170, 2, "review"), (115, 0, "unavailable")):
            with self.subTest(peak=peak):
                poses = [jumping_jack(a) for a in [10, 95, peak, 95] * 2 + [10]]
                self.compare("jumping_jack", track(poses, step=200), count, fps=5, quality=quality)

    def test_duplicate_or_late_rgba_cannot_erase_or_replay_a_cycle(self):
        self.rows = track([squat(a) for a in (170, 130, 90, 125, 170)])
        messages = [packet(r, 0) for r in self.rows]
        messages[2:2] = [packet(self.rows[0], 150), packet(self.rows[0], 135)]
        replies = self.socket("squat", messages)
        self.assertEqual([r["type"] for r in replies[2:4]], ["error", "error"])
        self.assertEqual(replies[-1]["summary"]["final_count"], 1)

    def test_ready_hold_cannot_supply_a_missing_work_start(self):
        # 旧版允许借用定位最后一帧，导致同样缺失起势时只有跟练得到 1 次。
        self.rows = track([squat(a) for a in (170, 130, 90, 125, 170)])
        requests = [packet(self.rows[0], i * 200, seq=i, work=False) for i in (1, 2, 3)]
        requests.extend(packet(r, 700, seq=i) for i, r in enumerate(self.rows[1:], 4))
        follow = self.socket("squat", requests, follow=True)
        self.assertTrue(follow[2]["stable"])
        self.assertIsNone(follow[-1]["summary"])
        self.assertIsNone(follow[-1]["receipt"])

    def test_untimed_legacy_rgba_remains_preview_only(self):
        self.rows = track([squat(a) for a in (170, 130, 90, 125, 170)])
        messages = []
        for _, image, joints in self.rows:
            payload = json.loads(packet((0, image, joints), 0))
            del payload["capture_ms"]
            messages.append(json.dumps(payload))
        replies = self.socket("squat", messages)
        self.assertEqual(len(replies), len(self.rows))
        for reply in replies:
            self.assertEqual(reply["type"], "analysis_result")
            self.assertTrue(reply["pose_detected"])
            self.assertIsNone(reply["summary"])
            self.assertIn("missing_clock", reply.get("result_quality", {}).get("reasons", []))

    def test_unexpected_eof_processes_unsampled_return_but_flags_truncation(self):
        # 帧数头部失真，末帧恰在常规抽样之外。应保留可解释的预览，但不当作完整视频。
        self.rows = track([squat(a) for a in (170, 150, 130, 110, 90, 105, 125, 135, 145, 170)], step=100)
        output = self.upload("squat", fps=10, declared=260)
        self.assertTrue(output.get("summary"), output.get("error"))
        self.assertEqual(output["summary"]["final_count"], 1)
        self.assertEqual(output["summary"]["duration_seconds"], .9)
        self.assertEqual(output["result_quality"]["status"], "unavailable")
        self.assertIn("truncated", output["result_quality"]["reasons"])

    def test_clock_fallback_only_when_presentation_times_are_absent(self):
        self.rows = track([squat(a) for a in (170, 130, 90, 125, 170)], step=250)
        output = self.upload("squat", fps=4, pts=[0] * 5)
        self.assertEqual(output["summary"]["duration_seconds"], 1)
        self.assertEqual(output.get("timestamp_source"), "frame_index")
        for rate, pts in ((0, [0] * 5), (4, [0, 250, 500, 420, 1000]), (4, [0, 0, 890, 1150, 1310])):
            with self.subTest(rate=rate, pts=pts):
                output = self.upload("squat", fps=rate, pts=pts)
                self.assertFalse(output["success"])
                self.assertEqual(output["result_quality"]["status"], "unavailable")
                self.assertIn("missing_clock", output["result_quality"]["reasons"])

    def test_finish_seals_last_observed_frame_even_with_retries_in_queue(self):
        # 将最后一帧、结束指令和重试依次入队，不等待上一帧结果。
        self.rows = track([squat(a) for a in (170, 130, 90, 125, 170)])
        for follow in (False, True):
            with self.subTest(follow=follow):
                if follow:
                    requests = [packet(self.rows[0], i * 200, seq=i, work=False) for i in (1, 2, 3)]
                    requests.append({"type": "websocket.receive", "text": '{"type":"settle_v1"}'})
                    requests.extend(packet(r, 800, seq=i) for i, r in enumerate(self.rows, 4))
                    end = {"type": "websocket.receive", "text": '{"type":"finish","seq":8}'}
                    late = packet(self.rows[-1], 950, seq=9)
                else:
                    requests = [packet(r, 0, settle=True) for r in self.rows]
                    end = '{"type":"finish","capture_ms":600}'
                    late = packet(self.rows[-1], 150)
                replies = self.socket("squat", [*requests, end, end, late], follow=follow)
                finals = [r for r in replies if r["type"] == "final_result"]
                self.assertTrue(finals)
                self.assertEqual(finals[0]["summary"]["final_count"], 1)
                self.assertEqual(finals[0]["summary"]["duration_seconds"], .6)
                self.assertTrue(all(r == finals[0] for r in finals))
                self.assertEqual(sum(r["type"] == "analysis_result" for r in replies), 8 if follow else 5)
                # 另一场独立会话中，若结束标记超前于实际收到的末帧，不得签发成绩。
                stale = self.socket("squat", [*requests[:-1], end], follow=follow)
                self.assertEqual(stale[-1]["type"], "error")
                self.assertFalse(any(r.get("receipt") or r.get("score_receipt") for r in stale))


if __name__ == "__main__":
    unittest.main()
