"""Run with python -m unittest test_energy in VersionSport. No database is used."""

from datetime import datetime, timedelta
from decimal import Decimal
import unittest

from fastapi import HTTPException
from pydantic import ValidationError

from energy import CHINA_TIME, EXERCISE_MET, MealEntry, _exercise_summary, diary_date


def record(exercise="squat", seconds=600, image=None, weight=Decimal("60"), plan=None):
    return dict(exercise_type=exercise, duration=seconds, video_path=None, image_path=image,
                weight_kg_snapshot=weight, plan_id=plan)


def summarize(records):
    labels = {key: key for key in EXERCISE_MET}
    return _exercise_summary(records, labels, lambda duration, path: duration or 0)


class EnergyTest(unittest.TestCase):
    def test_china_day_boundaries(self):
        current = datetime.now(CHINA_TIME).date()
        self.assertEqual(diary_date(None), current)
        self.assertEqual(diary_date("2024-02-29").day, 29)
        for value in ("2024-02-30", "20240228", (current + timedelta(days=1)).isoformat()):
            with self.subTest(value=value), self.assertRaises(HTTPException):
                diary_date(value)

    def test_portion_and_energy_precision(self):
        meal = dict(food_name=" 米饭 ", date="2024-02-29", meal_type="lunch", calories=145.6)
        self.assertEqual(MealEntry(**meal).food_name, "米饭")
        for invalid in [dict(food_name=" "), dict(quantity=0), dict(calories=-1),
                        dict(calories=0.11), dict(meal_type="unknown")]:
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                MealEntry(**{**meal, **invalid})

    def test_only_timed_known_exercises(self):
        self.assertEqual(summarize([record(image="photo.jpg"), record(seconds=0), record("unknown")]), [])
        activity, = summarize([record(weight=None)])
        self.assertIsNone(activity["calories"])
        self.assertEqual(activity["duration_seconds"], 600)

    def test_active_calories_by_exercise(self):
        # 60 kg, ten minutes, resting expenditure excluded.
        expected = {"squat": 20, "lunge": 20, "pushup": 20, "plank": 18,
                    "jumping_jack": 65, "shoulder_press": 25, "bicep_curl": 25}
        result = summarize([record(name) for name in expected])
        self.assertEqual({entry["exercise_type"]: entry["calories"] for entry in result}, expected)

    def test_round_once_after_grouping_short_sets(self):
        activity, = summarize([record(seconds=1) for _ in range(3)])
        self.assertEqual(activity["sessions"], 3)
        self.assertEqual(activity["calories"], Decimal("0.1"))

    def test_weight_and_sessions_are_preserved_per_record(self):
        activity, = summarize([record(weight=60, plan=3), record(weight=75, plan=3)])
        self.assertEqual(activity["sessions"], 1)
        self.assertEqual(activity["calories"], Decimal("45.0"))
        for rows in [[record(weight=None), record()], [record(), record(weight=None)]]:
            activity, = summarize(rows)
            self.assertIsNone(activity["calories"])
            self.assertEqual(activity["duration_seconds"], 1200)


if __name__ == "__main__":
    unittest.main()
