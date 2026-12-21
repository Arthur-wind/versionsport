"""Coach regression tests. No database, model weights or external requests required."""

import json
import unittest
from unittest.mock import MagicMock, patch

import api_server as api
import coach_zh


class ChineseCoachTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(api, "AI_API_KEY", ""))
        self.enterContext(patch.object(api, "AI_API_BASE_URL", "https://example.invalid/chat"))
        self.local = self.enterContext(patch.object(api.coach_local, "complete", return_value=None))

    def test_action_guides_and_followups(self):
        for key, name in api.EXERCISE_LABELS.items():
            question = name + "怎么做？"
            with self.subTest(action=key):
                answer = api.generate_ai_coach_answer(question)
                self.assertEqual(answer["knowledge_cards"][0]["id"], key)
                self.assertIn("1.", answer["answer"])
                history = [{"role": "user", "content": question}, {"role": "assistant", "content": answer["answer"]}]
                reply = api.generate_ai_coach_answer("那怎么呼吸？", history)
                self.assertIn(name, reply["answer"])
                self.assertIn("呼", reply["answer"])
                self.assertNotIn("\\n", reply["answer"])
        self.local.assert_not_called()

    def test_specific_action_beats_general_and_previous(self):
        history = [{"role": "user", "content": "怎么做深蹲？"}]
        reply = api.generate_ai_coach_answer("新手练俯卧撑时塌腰怎么办？", history)
        self.assertEqual(reply["knowledge_cards"][0]["id"], "pushup")
        self.assertIn("靠墙", reply["answer"])
        self.assertIn("每周", api.generate_ai_coach_answer("新手一周练几次？")["answer"])

    def test_nutrition_queries_use_diary_only_and_explain_missing_entries(self):
        data = {"meals": [{}, {}], "exercises": [], "intake_kcal": 200, "nutrition": {
            "protein_g": 0, "protein_count": 2, "carbs_g": 18.4, "carbs_count": 1, "fat_g": None, "fat_count": 0
        }}
        question = "今天记录了多少蛋白质和碳水？"
        with patch.object(api, "read_energy_day", return_value=data) as read, \
                patch.object(api, "_call_external_ai") as cloud, patch.object(api, "AI_API_KEY", "test"):
            response = api.generate_ai_coach_answer(question, user_id=7, allow_cloud=True)
            self.assertEqual(response["reply_source"], "records")
            self.assertIn("蛋白质 0 克", response["answer"])
            self.assertIn("碳水化合物 18.4 克（仅 1/2 条有数据）", response["answer"])
            self.assertIn("脂肪未记录", response["answer"])
            followup = api.generate_ai_coach_answer("那昨天呢？", [{"role": "user", "content": question}], 7)
            self.assertIn("昨天", followup["answer"])
            self.assertIn("蛋白质", followup["answer"])
            self.assertEqual(read.call_args.args[1], 7)
            cloud.assert_not_called()
            self.local.assert_not_called()

    def test_free_question_and_chinese_validation(self):
        self.local.return_value = "先从**原地慢走**开始。"
        reply = api.generate_ai_coach_answer("只有十分钟可以活动一下，怎么安排？")
        self.assertEqual(reply["reply_source"], "local_model")
        self.assertEqual(reply["answer"], "先从原地慢走开始。")
        for invalid in (None, "", " ", [], "Keep your back straight.", "好的。Keep your back straight."):
            self.assertFalse(coach_zh.chinese_answer(invalid))
        self.local.return_value = "Keep breathing."
        reply = api.generate_ai_coach_answer("不知道该练什么")
        self.assertEqual(reply["reply_source"], "guide")
        self.assertTrue(coach_zh.chinese_answer(reply["answer"]))

    def test_invalid_cloud_replies_and_analysis(self):
        api.AI_API_KEY = "test"
        with patch.object(api.urllib.request, "urlopen") as request:
            for value in ({}, {"choices": []}, {"choices": [None]}, {"choices": [{"message": {"content": "Good form."}}]}):
                request.return_value.__enter__.return_value.read.return_value = json.dumps(value).encode()
                reply = api.generate_ai_coach_answer("如何正确做深蹲？", allow_cloud=True)
                self.assertEqual(reply["reply_source"], "guide")
                self.assertIn("屈膝", reply["answer"])
                feedback = api.generate_ai_feedback("squat", {"score": 83, "detailed_scores": {"angle": 60}}, allow_cloud=True)
                self.assertIn("关节角度", feedback)
                self.assertNotIn("Good", feedback)
            request.side_effect = TimeoutError
            self.assertIn("靠墙", api.generate_ai_coach_answer("俯卧撑塌腰", allow_cloud=True)["answer"])

    def test_cloud_quota_preserved_when_falling_back(self):
        api.AI_API_KEY = "test"
        quota = self.enterContext(patch.object(api, "_update_ai_quota"))
        self.enterContext(patch.object(api, "_build_user_training_context", return_value=""))
        cloud = self.enterContext(patch.object(api, "_call_external_ai", return_value="Invalid answer"))
        quota.side_effect = [(api._build_ai_quota("normal", 3), True),
                             (api._build_ai_quota("normal", 2), False),
                             (api._build_ai_quota("normal", 3), False)]
        result = json.loads(api._run_ai_coach_chat(1, {"question": "如何正确做深蹲？", "allow_cloud": True}).body)
        self.assertEqual(result["quota"]["remaining"], 1)
        quota.assert_called_with(1, reserve=False)
        exhausted = json.loads(api._run_ai_coach_chat(1, {"question": "平板支撑怎么做？", "allow_cloud": True}).body)
        self.assertEqual(exhausted["reply_source"], "guide")
        self.assertEqual(exhausted["quota"]["remaining"], 0)
        cloud.assert_called_once()

    def test_valid_cloud_reply_uses_final_available_credit(self):
        api.AI_API_KEY = "test"
        quota = self.enterContext(patch.object(api, "_update_ai_quota"))
        quota.return_value = (api._build_ai_quota("normal", 3), True)
        self.enterContext(patch.object(api, "_build_user_training_context", return_value=""))
        response = MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps({
            "choices": [{"message": {"content": [{"text": "保持重心稳定。"}]}}]
        }).encode()
        with patch.object(api.urllib.request, "urlopen", return_value=response):
            reply = json.loads(api._run_ai_coach_chat(1, {"question": "深蹲怎么练？", "allow_cloud": True}).body)
        self.assertEqual(reply["reply_source"], "cloud")
        self.assertEqual(reply["answer"], "保持重心稳定。")
        self.assertEqual(reply["quota"]["remaining"], 0)
        quota.assert_called_once_with(1, reserve=True)


if __name__ == "__main__":
    unittest.main()
