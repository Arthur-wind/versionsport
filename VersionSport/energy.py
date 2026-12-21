"""A user's food diary and estimates from completed exercise records."""

from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from hashlib import sha256
from operator import itemgetter
from typing import Annotated, Literal

from fastapi import Depends, HTTPException, Query
from mysql.connector import Error
from pydantic import BaseModel, ConfigDict, Field

from workout_records import RECORD_FIELDS, is_timed_training, session_key


CHINA_TIME = timezone(timedelta(hours=8))

# 2024 Adult Compendium, https://pacompendium.com/conditioning-exercise/
# 02056 general bodyweight, 02024 light plank, 02020 vigorous calisthenics,
# 02054 varied resistance training as a proxy for shoulder press and curls.
EXERCISE_MET = {
    "squat": 3.0,
    "lunge": 3.0,
    "pushup": 3.0,
    "plank": 2.8,
    "jumping_jack": 7.5,
    "shoulder_press": 3.5,
    "bicep_curl": 3.5,
}


MealType = Literal["breakfast", "lunch", "dinner", "snack"]
MEAL_KEY_PATTERN = r"^[A-Za-z0-9_-]{1,100}$"
MAX_BATCH_ITEMS = 30
NUTRIENTS = ("protein_g", "carbs_g", "fat_g")
Grams = Annotated[Decimal, Field(ge=0, max_digits=5, decimal_places=1)]


class MealItem(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    food_name: str = Field(min_length=1, max_length=80)
    calories: Decimal = Field(ge=0, max_digits=6, decimal_places=1)
    quantity: Decimal | None = Field(default=None, gt=0, max_digits=7, decimal_places=2)
    unit: str | None = Field(default=None, max_length=12)
    # Per portion, independent of the quantity unit. Null means unknown.
    protein_g: Grams | None = None
    carbs_g: Grams | None = None
    fat_g: Grams | None = None


class MealEntry(MealItem):
    # Older clients may include display fields when editing a single item.
    model_config = ConfigDict(extra="ignore")

    date: str
    meal_type: MealType
    client_record_key: str | None = Field(default=None, pattern=MEAL_KEY_PATTERN)


class MealBatch(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    date: str
    meal_type: MealType
    client_record_key: str = Field(pattern=MEAL_KEY_PATTERN)
    items: list[MealItem] = Field(min_length=1, max_length=MAX_BATCH_ITEMS)


def diary_date(value: str | None) -> date:
    today = datetime.now(CHINA_TIME).date()
    if value is None:
        return today
    try:
        day = date.fromisoformat(value)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="请输入有效的日期") from exc
    if day.isoformat() != value or day.year < 1000 or day > today:
        raise HTTPException(status_code=422, detail="请选择今天或之前的日期")
    return day


@contextmanager
def _diary_cursor(get_db_connection):
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=503, detail="暂时无法连接热量日记")
    try:
        with connection.cursor(dictionary=True) as cursor:
            yield cursor
        connection.commit()
    except Error as exc:
        connection.rollback()
        print(f"Energy diary database error: {exc.errno}")
        raise HTTPException(status_code=503, detail="热量日记暂不可用，请稍后重试") from exc
    except HTTPException:
        connection.rollback()
        raise
    finally:
        connection.close()


def ensure_meal_table(get_db_connection) -> bool:
    try:
        with _diary_cursor(get_db_connection) as cursor:
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS meal_entries (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    user_id INT NOT NULL,
                    meal_date DATE NOT NULL,
                    meal_type VARCHAR(12) NOT NULL,
                    food_name VARCHAR(80) NOT NULL,
                    calories DECIMAL(6,1) NOT NULL,
                    quantity DECIMAL(7,2),
                    unit VARCHAR(12),
                    protein_g DECIMAL(5,1),
                    carbs_g DECIMAL(5,1),
                    fat_g DECIMAL(5,1),
                    client_record_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin,
                    UNIQUE KEY uk_meal_request (user_id, client_record_key),
                    INDEX idx_meal_day (user_id, meal_date),
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            """)
            cursor.execute("SHOW COLUMNS FROM meal_entries")
            existing = {column["Field"] for column in cursor.fetchall()}
            for name in NUTRIENTS:
                if name not in existing:
                    try:
                        cursor.execute(f"ALTER TABLE meal_entries ADD COLUMN {name} DECIMAL(5,1) NULL")
                    except Error as exc:
                        # Another worker may have added this column since SHOW COLUMNS.
                        if exc.errno != 1060:
                            raise
        return True
    except HTTPException:
        return False


def _exercise_summary(rows, exercise_labels, normalize_duration):
    totals = {}
    for row in rows:
        exercise_type = row["exercise_type"]
        if exercise_type not in EXERCISE_MET or not is_timed_training(row):
            continue
        seconds = normalize_duration(row["duration"], row["video_path"])
        if seconds <= 0:
            continue
        group = totals.setdefault(exercise_type, {
            "exercise_type": exercise_type,
            "name": exercise_labels[exercise_type],
            "sessions": set(),
            "duration_seconds": 0,
            "met": EXERCISE_MET[exercise_type],
            "calories": Decimal(0),
        })
        group["sessions"].add(session_key(row))
        group["duration_seconds"] += seconds
        # Weight can change between sessions. Never fill unknown historical
        # weights with today's profile or present a partial sum as a total.
        weight = row.get("weight_kg_snapshot")
        if weight is None or weight <= 0:
            group["calories"] = None
        elif group["calories"] is not None:
            # Active kcal = (MET - 1 resting MET) × kg × hours, with
            # 1 MET ≈ 1 kcal/kg/hour. https://pmc.ncbi.nlm.nih.gov/articles/PMC11336313/
            # Net energy expenditure: https://doi.org/10.1186/1479-5868-8-110
            active_met = Decimal(str(group["met"])) - 1
            group["calories"] += Decimal(str(weight)) * active_met * Decimal(str(seconds)) / 3600

    for group in totals.values():
        group["sessions"] = len(group["sessions"])
        group["duration_seconds"] = round(group["duration_seconds"], 2)
        if group["calories"] is not None:
            group["calories"] = group["calories"].quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)
    return list(totals.values())


MEAL_FIELDS = "id, meal_date AS date, meal_type, food_name, calories, quantity, unit, protein_g, carbs_g, fat_g"


def _nutrition_summary(meals):
    summary = {"item_count": len(meals)}
    for field in NUTRIENTS:
        known = [meal[field] for meal in meals if meal[field] is not None]
        summary[field] = sum(known) if known else None
        summary[field.removesuffix("_g") + "_count"] = len(known)
    return summary


def read_energy_day(day, user_id, get_db_connection, exercise_labels, normalize_duration):
    selected = diary_date(day)
    with _diary_cursor(get_db_connection) as cursor:
        # MySQL converts TIMESTAMP columns to the session time zone for comparisons.
        cursor.execute("SET SESSION time_zone = '+08:00'")
        cursor.execute("SELECT weight_kg FROM users WHERE id = %s", (user_id,))
        profile = cursor.fetchone()
        if not profile:
            raise HTTPException(status_code=401, detail="请重新登录后继续")
        weight = profile["weight_kg"]
        if weight is not None and weight <= 0:
            weight = None
        cursor.execute(
            f"SELECT {MEAL_FIELDS} FROM meal_entries WHERE user_id = %s AND meal_date = %s ORDER BY id",
            (user_id, selected),
        )
        meals = cursor.fetchall()
        cursor.execute(
            f"""SELECT {RECORD_FIELDS}
               FROM exercise_records
               WHERE user_id = %s AND created_at >= %s AND created_at < %s AND duration > 0
               ORDER BY created_at, id""",
            (user_id, selected, selected + timedelta(days=1)),
        )
        exercises = _exercise_summary(cursor.fetchall(), exercise_labels, normalize_duration)
    intake = sum(meal["calories"] for meal in meals) if meals else None
    missing_record_weight = any(item["calories"] is None for item in exercises)
    burn = None if missing_record_weight else sum(item["calories"] for item in exercises)
    return {
        "success": True,
        "date": selected,
        "weight_kg": weight,
        "missing_weight": weight is None,
        "missing_record_weight": missing_record_weight,
        "has_meals": bool(meals),
        "intake_kcal": intake,
        "nutrition": _nutrition_summary(meals),
        "exercise_kcal": burn,
        "net_kcal": intake - burn if intake is not None and burn is not None else None,
        "meals": meals,
        "exercises": exercises,
    }


def read_energy_week(day, user_id, get_db_connection):
    end = diary_date(day)
    start = end - timedelta(days=6)
    with _diary_cursor(get_db_connection) as cursor:
        cursor.execute(
            """SELECT meal_date AS date, SUM(calories) AS intake_kcal, COUNT(*) AS item_count,
                      SUM(protein_g) AS protein_g, COUNT(protein_g) AS protein_count,
                      SUM(carbs_g) AS carbs_g, COUNT(carbs_g) AS carbs_count,
                      SUM(fat_g) AS fat_g, COUNT(fat_g) AS fat_count
               FROM meal_entries WHERE user_id = %s AND meal_date BETWEEN %s AND %s
               GROUP BY meal_date""",
            (user_id, max(start, date(1000, 1, 1)), end),
        )
        totals = {row.pop("date"): row for row in cursor.fetchall()}
    days = []
    for offset in range(7):
        selected = start + timedelta(days=offset)
        summary = totals.get(selected, {})
        days.append({
            "date": selected,
            "intake_kcal": summary.pop("intake_kcal", None),
            "nutrition": summary or _nutrition_summary([]),
        })
    return {"success": True, "days": days}


def register_energy_routes(app, get_db_connection, require_app_user, exercise_labels, normalize_duration):
    @app.get("/energy/day")
    def energy_day(day: str | None = Query(None, alias="date"), user_id: int = Depends(require_app_user)):
        return read_energy_day(day, user_id, get_db_connection, exercise_labels, normalize_duration)

    @app.get("/energy/week")
    def energy_week(day: str | None = Query(None, alias="date"), user_id: int = Depends(require_app_user)):
        return read_energy_week(day, user_id, get_db_connection)

    @app.post("/energy/meals")
    def add_meal(entry: MealEntry, user_id: int = Depends(require_app_user)):
        return _save_meal(get_db_connection, user_id, entry)

    @app.post("/energy/meals/batch")
    def add_meal_batch(batch: MealBatch, user_id: int = Depends(require_app_user)):
        return _save_meal_batch(get_db_connection, user_id, batch)

    @app.get("/energy/meals/recent")
    def recent_meals(user_id: int = Depends(require_app_user)):
        return _recent_meals(get_db_connection, user_id)

    @app.put("/energy/meals/{meal_id}")
    def edit_meal(meal_id: int, entry: MealEntry, user_id: int = Depends(require_app_user)):
        return _save_meal(get_db_connection, user_id, entry, meal_id)

    @app.delete("/energy/meals/{meal_id}")
    def delete_meal(meal_id: int, user_id: int = Depends(require_app_user)):
        with _diary_cursor(get_db_connection) as cursor:
            cursor.execute("DELETE FROM meal_entries WHERE id = %s AND user_id = %s", (meal_id, user_id))
            if not cursor.rowcount:
                raise HTTPException(status_code=404, detail="该饮食记录已不存在")
        return {"success": True}


def _recent_meals(get_db_connection, user_id):
    # Limit whole meals first, then retain the most recent items in each.
    with _diary_cursor(get_db_connection) as cursor:
        cursor.execute(
            f"""WITH recent AS (
                    SELECT meal_date, meal_type, MAX(id) AS last_id, COUNT(*) AS item_count
                    FROM meal_entries WHERE user_id = %s
                    GROUP BY meal_date, meal_type
                    ORDER BY meal_date DESC, last_id DESC LIMIT 20
                ), ranked AS (
                    SELECT e.id, e.meal_date, e.meal_type, e.food_name, e.calories, e.quantity, e.unit,
                           e.protein_g, e.carbs_g, e.fat_g, r.last_id, r.item_count,
                           ROW_NUMBER() OVER (PARTITION BY r.last_id ORDER BY e.id DESC) AS item_rank
                    FROM meal_entries e JOIN recent r
                      ON e.meal_date = r.meal_date AND e.meal_type = r.meal_type
                    WHERE e.user_id = %s
                )
                SELECT {MEAL_FIELDS}, item_count FROM ranked WHERE item_rank <= %s
                ORDER BY meal_date DESC, last_id DESC, id""",
            (user_id, user_id, MAX_BATCH_ITEMS),
        )
        rows = cursor.fetchall()
    groups = {}
    for row in rows:
        day, kind = row["date"], row["meal_type"]
        truncated = row.pop("item_count") > MAX_BATCH_ITEMS
        group = groups.setdefault((day, kind), {
            "date": day, "meal_type": kind, "items": [], "truncated": truncated,
        })
        group["items"].append(row)
    return {"success": True, "groups": list(groups.values())}


_INSERT_MEAL = """INSERT INTO meal_entries
    (meal_date, meal_type, food_name, calories, quantity, unit, protein_g, carbs_g, fat_g, client_record_key, user_id)
    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)"""
_PORTION_FIELDS = ("food_name", "calories", "quantity", "unit")
_stored_values = itemgetter("date", "meal_type", *_PORTION_FIELDS, *NUTRIENTS)


def _meal_values(day, meal_type, item, previous=None):
    portion = (item.food_name, item.calories, item.quantity, item.unit or None)
    nutrients = (item.protein_g, item.carbs_g, item.fat_g)
    if previous and tuple(previous[key] for key in _PORTION_FIELDS) == portion:
        nutrients = tuple(previous[field] for field in NUTRIENTS)
    return (day, meal_type, *portion, *nutrients)


def _save_meal_batch(get_db_connection, user_id: int, batch: MealBatch):
    day = diary_date(batch.date)
    # Colons cannot occur in single-item request keys. The fixed-size prefix
    # fits the existing unique index even for a 100-character request key.
    prefix = "batch:" + sha256(batch.client_record_key.encode("ascii")).hexdigest() + ":"
    # Store the original count on every item to detect partial deletions.
    expected = [
        (*_meal_values(day, batch.meal_type, item), f"{prefix}{index:02}:{len(batch.items)}")
        for index, item in enumerate(batch.items)
    ]
    with _diary_cursor(get_db_connection) as cursor:
        # Serialize same-account requests before checking for an existing batch.
        cursor.execute("SELECT id FROM users WHERE id = %s FOR UPDATE", (user_id,))
        if not cursor.fetchone():
            raise HTTPException(status_code=401, detail="请重新登录后继续")

        def read_batch():
            cursor.execute(
                f"""SELECT {MEAL_FIELDS}, client_record_key FROM meal_entries
                    WHERE user_id = %s AND client_record_key LIKE %s ORDER BY client_record_key""",
                (user_id, prefix + "%"),
            )
            return cursor.fetchall()

        meals = read_batch()
        if not meals:
            cursor.executemany(_INSERT_MEAL, [(*values, user_id) for values in expected])
            meals = read_batch()
        actual = [(*_stored_values(row), row.pop("client_record_key")) for row in meals]
        if actual != expected:
            raise HTTPException(status_code=409, detail="这次饮食记录已发生变化，请刷新后查看")
    return {"success": True, "meals": meals}


def _save_meal(get_db_connection, user_id: int, entry: MealEntry, meal_id: int | None = None):
    day = diary_date(entry.date)
    select_meal = f"SELECT {MEAL_FIELDS} FROM meal_entries WHERE id = %s AND user_id = %s"
    with _diary_cursor(get_db_connection) as cursor:
        creating = meal_id is None
        # Older clients omit all nutrients. Preserve them only when moving
        # the same portion to another date or meal, never after a food edit.
        previous = None
        if not creating and entry.model_fields_set.isdisjoint(NUTRIENTS):
            cursor.execute(select_meal + " FOR UPDATE", (meal_id, user_id))
            previous = cursor.fetchone()
        values = _meal_values(day, entry.meal_type, entry, previous)
        if creating:
            cursor.execute(
                _INSERT_MEAL + " ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)",
                (*values, entry.client_record_key, user_id),
            )
            meal_id = cursor.lastrowid
        else:
            cursor.execute(
                """UPDATE meal_entries
                   SET meal_date = %s, meal_type = %s, food_name = %s, calories = %s, quantity = %s, unit = %s,
                       protein_g = %s, carbs_g = %s, fat_g = %s
                   WHERE id = %s AND user_id = %s""",
                (*values, meal_id, user_id),
            )
        cursor.execute(select_meal, (meal_id, user_id))
        meal = cursor.fetchone()
        if not meal:
            raise HTTPException(status_code=404, detail="该饮食记录已不存在")
        if creating and _stored_values(meal) != values:
            raise HTTPException(status_code=409, detail="该饮食记录已发生变化，请刷新后查看")
    return {"success": True, "meal": meal}
