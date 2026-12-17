"""只用合成动作摘要验证跟练结算，不访问网络、配置和数据库。"""

import unittest
from unittest.mock import patch

from follow_scores import MAX_RECEIPTS, RECEIPT_TTL, issue_receipt, verify_follow
from motion_scoring import Summary


KEY = b"synthetic-key"
PLAN = [
    {"exercise_type": "squat", "sets": [{"duration_seconds": 12}, {"duration_seconds": 10}]},
    {"exercise_type": "plank", "sets": [{"duration_seconds": 10}]},
    {"exercise_type": "squat", "sets": [{"duration_seconds": 15}]},
]


def receipt(group, stream, points, seconds, count=1):
    exercise = "plank" if group == 2 else "squat"
    summary = Summary(exercise)
    summary.add({"angle": points}, "合成动作", seconds, units=seconds if group == 2 else count)
    return issue_receipt(KEY, 101, 52, group, exercise, stream, summary.result())


def verify(tokens):
    return verify_follow(KEY, 101, 52, PLAN, tokens)


class FollowScoresTests(unittest.TestCase):
    def test_no_pose_partial_repetition_and_subsecond_hold_do_not_produce_scores(self):
        self.assertIsNone(receipt(2, "hold", 100, .9))
        self.assertIsNone(issue_receipt(KEY, 101, 52, 0, "squat", "a", None))
        empty = verify([])
        self.assertEqual(empty, {
            "items": [{"score": None, "count": 0, "scored_groups": 0}] * 3,
            "score": None, "scored_groups": 0,
        })
        measured = verify([receipt(0, "demo", 0, 2)])
        self.assertEqual(measured["score"], 0)
        self.assertEqual(measured["scored_groups"], 1)

    def test_invalid_summaries_cannot_be_signed(self):
        valid = dict(score_basis="repetitions", avg_score=87.5, final_count=1, duration_seconds=2)
        for change in (
            {"score_basis": "pose"}, {"avg_score": float("nan")}, {"avg_score": True},
            {"avg_score": -1}, {"avg_score": 100.01}, {"final_count": True}, {"final_count": 0},
            {"final_count": 10}, {"duration_seconds": 0}, {"duration_seconds": float("inf")},
        ):
            with self.subTest(change=change):
                self.assertIsNone(issue_receipt(KEY, 101, 52, 0, "squat", "stream", {**valid, **change}))
        hold = dict(valid, score_basis="hold", final_count=4)
        self.assertIsNone(issue_receipt(KEY, 101, 52, 2, "plank", "a", hold))
        fast = dict(valid, duration_seconds=.2)
        self.assertTrue(issue_receipt(KEY, 101, 52, 0, "jumping_jack", "fast", fast))
        self.assertIsNone(issue_receipt(KEY, 101, 52, 0, "squat", "fast", fast))

    def test_resume_merge_latest_cumulative_per_stream_and_weight_by_unit(self):
        early = receipt(0, "a", 100, 1)
        latest = receipt(0, "a", 80, 3, 2)
        resumed = receipt(0, "b", 60, 3)
        second_set = receipt(1, "c", 100, 1)
        hold_a = receipt(2, "d", 80, 1.5)
        hold_b = receipt(2, "e", 90, 4.5)
        result = verify([latest, early, latest, resumed, resumed, second_set, hold_a, hold_b])
        self.assertEqual(result, {
            "items": [
                {"score": 80, "count": 4, "scored_groups": 2},
                {"score": 87.5, "count": 6, "scored_groups": 1},
                {"score": None, "count": 0, "scored_groups": 0},
            ],
            "score": 83.8, "scored_groups": 3,
        })
        wrong_order = verify([hold_b, hold_a, second_set, resumed, early, latest])
        self.assertEqual(result, wrong_order)
        same_move = verify([latest, receipt(3, "f", 90, 4)])
        self.assertEqual(same_move["items"][2], {"score": 90, "count": 1, "scored_groups": 1})
        self.assertEqual(same_move["score"], 85)

    def test_hold_fractions_and_timer_boundary_are_not_extra_seconds(self):
        self.assertEqual(verify([receipt(2, "a", 77, 1.999)])["items"][1]["count"], 1)
        hold_a = receipt(2, "a", 85, 2.1)
        hold_b = receipt(2, "a", 80, 2.9)
        hold_c = receipt(2, "b", 90, 7.2)
        self.assertEqual(verify([hold_b, hold_a, hold_c])["items"][1],
                         {"score": 87.13, "count": 10, "scored_groups": 1})
        for tokens in ([hold_b, receipt(2, "b", 90, 7.5)], [receipt(0, "x", 100, 13)],
                       [receipt(1, "x", 85, 6), receipt(1, "y", 85, 5)]):
            with self.assertRaisesRegex(ValueError, "时长"):
                verify(tokens)

    def test_invalid_or_wrong_owner_rejects_the_entire_submission(self):
        good = receipt(0, "unique", 83.2, 3)
        changed = good[:-1] + ("0" if good[-1] != "0" else "1")
        for wrong in (changed, "", None, {}, "非凭证", "a" * 257):
            with self.assertRaises(ValueError):
                verify([good, wrong])
        for key, uid, plan in ((b"different-key", 101, 52), (KEY, 102, 52), (KEY, 101, 53)):
            with self.assertRaises(ValueError):
                verify_follow(key, uid, plan, PLAN, [good])
        for bad in (None, good, [good] * (MAX_RECEIPTS + 1)):
            with self.assertRaises(ValueError):
                verify(bad)
        for bad in (receipt(1, "unique", 93, 1), receipt(4, "second", 85, 2)):
            with self.assertRaisesRegex(ValueError, "计划"):
                verify([good, bad])
        with self.assertRaisesRegex(ValueError, "计划"):
            verify_follow(KEY, 101, 52, [PLAN[1]], [good])

    def test_receipt_age_uses_server_time(self):
        with patch("follow_scores.time", return_value=1000):
            token = receipt(0, "clock", 85, 2)
        with patch("follow_scores.time", return_value=1000 + RECEIPT_TTL - 1):
            self.assertEqual(verify([token])["score"], 85)
        for now in (1000 + RECEIPT_TTL, 900):
            with patch("follow_scores.time", return_value=now), self.assertRaisesRegex(ValueError, "过期"):
                verify([token])
