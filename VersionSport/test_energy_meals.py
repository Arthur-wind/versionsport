"""Synthetic API tests with an isolated SQL store. No MySQL server required."""

from contextlib import closing, contextmanager
from datetime import date
from decimal import Decimal
import sqlite3
import unittest
from unittest.mock import MagicMock, Mock

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from mysql.connector import Error

from energy import NUTRIENTS, ensure_meal_table, register_energy_routes


class MemoryCursor:
    """Adapt placeholders and result types for sequential SQLite requests."""

    def __init__(self, cursor):
        self.cursor = cursor

    @staticmethod
    def _values(row):
        return [str(v) if isinstance(v, (date, Decimal)) else v for v in row]

    def execute(self, sql, values=()):
        if sql.startswith("SET SESSION time_zone"):
            return
        sql = sql.replace("%s", "?").replace(" FOR UPDATE", "")
        sql = sql.replace("ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)",
                          "ON CONFLICT(user_id, client_record_key) DO UPDATE SET id=id RETURNING id")
        self.cursor.execute(sql, self._values(values))
        if sql.endswith("RETURNING id"):
            self.lastrowid = self.cursor.fetchone()["id"]
        self.rowcount = self.cursor.rowcount

    def executemany(self, sql, rows):
        try:
            self.cursor.executemany(sql.replace("%s", "?"), map(self._values, rows))
        except sqlite3.IntegrityError as exc:
            raise Error(errno=1062) from exc

    @staticmethod
    def _row(raw):
        row = dict(raw)
        if "date" in row:
            row["date"] = date.fromisoformat(row["date"])
        for field in ("quantity", "calories", "intake_kcal", *NUTRIENTS):
            if row.get(field) is not None:
                row[field] = Decimal(str(row[field]))
        return row

    def fetchone(self):
        raw = self.cursor.fetchone()
        return self._row(raw) if raw is not None else None

    def fetchall(self):
        return [self._row(raw) for raw in self.cursor.fetchall()]


class MealMigrationTest(unittest.TestCase):
    def test_partial_migration_and_another_worker_adding_a_column(self):
        connection = MagicMock()
        cursor = connection.cursor.return_value.__enter__.return_value
        cursor.fetchall.return_value = [{"Field": "protein_g"}]
        cursor.execute.side_effect = [None, None, Error(errno=1060), None]
        self.assertTrue(ensure_meal_table(lambda: connection))
        changes = [call.args[0] for call in cursor.execute.call_args_list if call.args[0].startswith("ALTER")]
        self.assertEqual(len(changes), 2)
        self.assertIn("carbs_g", changes[0])
        self.assertIn("fat_g", changes[1])
        cursor.execute.side_effect = [None, None, Error(errno=1142)]
        self.assertFalse(ensure_meal_table(lambda: connection))
        connection.rollback.assert_called_once()


class MealRoutesTest(unittest.TestCase):
    batch_url = "/energy/meals/batch"
    recent_url = "/energy/meals/recent"

    def setUp(self):
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE users (id INTEGER PRIMARY KEY, weight_kg NUMERIC);
            INSERT INTO users(id) VALUES (1), (2);
            CREATE TABLE exercise_records (
                id, user_id, exercise_type, score, count, duration, video_path, image_path,
                feedback, created_at, record_source, plan_id, weight_kg_snapshot
            );
            CREATE TABLE meal_entries (
                id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, meal_date TEXT, meal_type TEXT,
                food_name TEXT, calories NUMERIC, quantity NUMERIC, unit TEXT, client_record_key TEXT,
                protein_g NUMERIC, carbs_g NUMERIC, fat_g NUMERIC,
                UNIQUE (user_id, client_record_key)
            );
        """)

        @contextmanager
        def cursor(dictionary):
            with closing(self.db.cursor()) as raw:
                yield MemoryCursor(raw)

        # Keep the database open across requests while using production commit/rollback.
        connection = Mock(cursor=cursor, commit=self.db.commit, rollback=self.db.rollback)
        self.user = 1

        def authenticated():
            if not self.user:
                raise HTTPException(status_code=401)
            return self.user

        app = FastAPI()
        register_energy_routes(app, lambda: connection, authenticated, {}, None)
        self.client = self.enterContext(TestClient(app))
        self.batch = dict(date="2024-02-29", meal_type="lunch", client_record_key="meal_42", items=[
            dict(food_name=" 米饭 ", calories=116.3, quantity=100.25, unit="克"),
            dict(food_name="热茶", calories=0),
        ])

    def post(self, status=200, **changes):
        response = self.client.post(self.batch_url, json={**self.batch, **changes})
        self.assertEqual(response.status_code, status, response.text)
        return response.json().get("meals")

    def recent(self):
        response = self.client.get(self.recent_url)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["groups"]

    def test_validation_and_account_scope(self):
        self.user = None
        self.post(401)
        self.assertEqual(self.client.get(self.recent_url).status_code, 401)
        self.user = 1
        for changes in (dict(items=[]), dict(items=self.batch["items"] * 16),
                        dict(items=[*self.batch["items"], dict(food_name="蛋", calories=0.01)]),
                        dict(client_record_key=""), dict(client_record_key="batch:fake"),
                        dict(user_id=2), dict(date="2024-02-30"), dict(meal_type="other")):
            with self.subTest(changes=changes):
                self.post(422, **changes)
        self.assertEqual(self.recent(), [])
        saved = self.post()
        self.assertEqual([item["food_name"] for item in saved], ["米饭", "热茶"])
        self.assertEqual(saved[0]["quantity"], 100.25)
        self.assertNotIn("client_record_key", saved[0])
        self.user = 2
        self.assertEqual(self.recent(), [])
        other = self.post()
        self.assertNotEqual(saved[0]["id"], other[0]["id"])
        self.assertEqual(self.recent()[0]["items"], other)
        self.user = 1
        self.assertEqual(self.recent()[0]["items"], saved)

    def test_nutrient_bounds_and_retries(self):
        original = self.batch["items"][0]
        for field in NUTRIENTS:
            for invalid in (-0.1, 1.23, 10000, "NaN", True):
                with self.subTest(field=field, value=invalid):
                    self.post(422, items=[{**original, field: invalid}])
        item = dict(**original, protein_g=2.4, carbs_g=9999.9, fat_g=0)
        saved = self.post(items=[item])
        self.assertEqual(saved, self.post(items=[item]))
        self.post(409, items=[original])
        self.post(409, items=[dict(item, fat_g=None)])
        self.assertEqual(self.recent()[0]["items"], saved)
        self.assertEqual([saved[0][k] for k in NUTRIENTS], [2.4, 9999.9, 0])

    def test_day_and_week_keep_partial_missing_and_zero_separate(self):
        end = "2024-03-06"
        week = "/energy/week?date=" + end
        self.user = None
        self.assertEqual(self.client.get(week).status_code, 401)
        self.user = 1
        self.assertEqual(self.client.get("/energy/week?date=2024-02-30").status_code, 422)
        self.post(date="2024-02-28", client_record_key="before")
        self.post(date="2024-03-07", client_record_key="after")
        self.post(items=[dict(self.batch["items"][0], protein_g=2.3, fat_g=0),
                         dict(self.batch["items"][1], protein_g=0.7)])
        self.post(date=end, items=[self.batch["items"][1]], client_record_key="zero")
        days = self.client.get(week).json()["days"]
        self.assertEqual([d["date"] for d in days], ["2024-02-29", *[f"2024-03-0{i}" for i in range(1, 7)]])
        self.assertEqual([d["intake_kcal"] for d in days], [116.3, None, None, None, None, None, 0])
        self.assertEqual(days[0]["nutrition"], dict(item_count=2, protein_count=2, carbs_count=0,
                                                   fat_count=1, protein_g=3, carbs_g=None, fat_g=0))
        self.assertEqual(days[-1]["nutrition"], dict(item_count=1, protein_count=0, carbs_count=0,
                                                    fat_count=0, protein_g=None, carbs_g=None, fat_g=None))
        self.assertEqual(days[1]["nutrition"], dict(days[-1]["nutrition"], item_count=0))
        for day in days:
            single = self.client.get("/energy/day", params={"date": day["date"]}).json()
            self.assertEqual({k: single[k] for k in day}, day)
        self.user = 2
        self.assertTrue(all(d["nutrition"]["item_count"] == 0 for d in self.client.get(week).json()["days"]))

    def test_single_item_edits_and_legacy_client(self):
        path = "/energy/meals"
        legacy = dict(date="2024-02-29", meal_type="lunch", client_record_key="sample",
                      **self.batch["items"][0])
        full = dict(legacy, protein_g=2.4, carbs_g=25.6, fat_g=0)
        meal = self.client.post(path, json=full).json()["meal"]
        self.assertEqual(self.client.post(path, json=full).json()["meal"], meal)
        self.assertEqual(self.client.post(path, json=legacy).status_code, 409)
        url = f"{path}/{meal['id']}"
        self.user = 2
        self.assertEqual(self.client.put(url, json=legacy).status_code, 404)
        self.assertEqual(self.client.delete(url).status_code, 404)
        self.user = 1

        def edited(**changes):
            updated = self.client.put(url, json={**legacy, **changes}).json()["meal"]
            return [updated[k] for k in NUTRIENTS]

        self.assertEqual(edited(meal_type="dinner", date="2024-03-01"), [2.4, 25.6, 0])
        self.assertEqual(edited(quantity=50), [None, None, None])
        self.assertEqual(edited(**full), [2.4, 25.6, 0])
        self.assertEqual(edited(carbs_g=12.1), [None, 12.1, None])
        self.assertEqual(edited(carbs_g=None), [None, None, None])
        self.assertEqual(self.client.delete(url).status_code, 200)
        self.assertEqual(self.recent(), [])

    def test_retries_never_append_to_or_recreate_a_partial_meal(self):
        saved = self.post()
        self.assertEqual(self.post(), saved)
        first_only = self.batch["items"][:1]
        self.post(409, items=first_only)
        self.post(409, items=self.batch["items"] * 2)
        self.post(409, items=list(reversed(self.batch["items"])))
        self.post(409, date="2024-03-01")
        self.post(409, meal_type="dinner")
        self.assertEqual(self.recent()[0]["items"], saved)
        with self.db:
            self.db.execute("DELETE FROM meal_entries WHERE id = ?", (saved[1]["id"],))
        self.post(409)
        self.post(409, items=first_only)
        self.assertEqual(self.recent()[0]["items"], saved[:1])

    def test_retry_after_edit_does_not_overwrite(self):
        saved = self.post()
        with self.db:
            self.db.execute("UPDATE meal_entries SET calories = 24 WHERE id = ?", (saved[1]["id"],))
        self.post(409)
        self.assertEqual(self.recent()[0]["items"][1]["calories"], 24)

    def test_second_insert_failure_rolls_back_first(self):
        self.db.execute("""
            CREATE TRIGGER reject_second BEFORE INSERT ON meal_entries WHEN NEW.food_name = '热茶'
            BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END
        """)
        self.post(503)
        self.assertEqual(self.recent(), [])
        self.db.execute("DROP TRIGGER reject_second")
        self.assertEqual(len(self.post()), 2)

    def test_recent_limits_complete_groups_and_keeps_newest_items(self):
        for i in range(21):
            self.post(client_record_key=f"day{i}", date=f"2024-02-{i+1:02}")
        self.post(client_record_key="dinner", date="2024-02-21", meal_type="dinner")
        latest = self.post(client_record_key="full", date="2024-02-21", items=self.batch["items"] * 15)
        groups = self.recent()
        self.assertEqual(len(groups), 20)
        self.assertEqual([g["meal_type"] for g in groups[:2]], ["lunch", "dinner"])
        self.assertTrue(groups[0]["truncated"])
        self.assertFalse(groups[1]["truncated"])
        self.assertEqual(groups[0]["items"], latest)
        self.assertEqual(groups[2]["date"], "2024-02-20")
        self.assertEqual(groups[-1]["date"], "2024-02-03")


if __name__ == "__main__":
    unittest.main()
