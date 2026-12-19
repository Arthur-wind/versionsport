"""Synthetic API tests with an isolated SQL store. No MySQL server required."""

from contextlib import closing, contextmanager
from datetime import date
from decimal import Decimal
import sqlite3
import unittest
from unittest.mock import Mock

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from mysql.connector import Error

from energy import register_energy_routes


class MemoryCursor:
    """Adapt placeholders and result types for sequential SQLite requests."""

    def __init__(self, cursor):
        self.cursor = cursor

    def execute(self, sql, values):
        self.cursor.execute(sql.replace("%s", "?").replace(" FOR UPDATE", ""), values)

    def executemany(self, sql, rows):
        values = ([str(v) if isinstance(v, (date, Decimal)) else v for v in row] for row in rows)
        try:
            self.cursor.executemany(sql.replace("%s", "?"), values)
        except sqlite3.IntegrityError as exc:
            raise Error(errno=1062) from exc

    def fetchone(self):
        return self.cursor.fetchone()

    def fetchall(self):
        result = []
        for raw in self.cursor.fetchall():
            row = dict(raw)
            row["date"] = date.fromisoformat(row["date"])
            for field in ("quantity", "calories"):
                if row[field] is not None:
                    row[field] = Decimal(str(row[field]))
            result.append(row)
        return result


class MealRoutesTest(unittest.TestCase):
    batch_url = "/energy/meals/batch"
    recent_url = "/energy/meals/recent"

    def setUp(self):
        self.db = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE users (id INTEGER PRIMARY KEY);
            INSERT INTO users VALUES (1), (2);
            CREATE TABLE meal_entries (
                id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, meal_date TEXT, meal_type TEXT,
                food_name TEXT, calories NUMERIC, quantity NUMERIC, unit TEXT, client_record_key TEXT,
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
