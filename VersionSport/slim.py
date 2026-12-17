"""VIP-only weekly planner and diary report. No model calls or stored report copies."""
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal
from hashlib import sha256
from itertools import combinations
import json
from typing import Literal

from fastapi import Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from energy import _exercise_summary, diary_date
from privacy import transaction
from workout_records import RECORD_FIELDS, is_timed_training, session_key


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    level: Literal["beginner", "regular"]
    goal: Literal["balanced", "strength", "cardio"]
    minutes: Literal[5, 8, 12]
    days_per_week: Literal[2, 3, 4]
    low_impact: StrictBool


class SavePlan(Preferences):
    preview_key: str = Field(pattern=r"^[a-f0-9]{64}$")


def require_vip(cursor, uid, lock=False):
    # Recheck the live role even if the session still contains an old VIP profile.
    cursor.execute("SELECT role FROM users WHERE id=%s" + (" FOR UPDATE" if lock else ""), (uid,))
    if (cursor.fetchone() or {}).get("role") != "vip":
        raise HTTPException(403, detail={"code": "vip_required", "message": "此功能仅对 VIP 会员开放"})


def training_slots(occupied, target):
    """Count dates with existing plans, then spread new sessions out across seven days."""
    count = max(0, target - len(occupied))
    if not count:
        return set()
    free = sorted(set(range(7)) - occupied)

    def spacing(extra):
        days = sorted(occupied.union(extra))
        gaps = [b - a for a, b in zip(days, days[1:] + [days[0] + 7])]
        return min(gaps), -sum(gap * gap for gap in gaps)

    return set(max(combinations(free, count), key=spacing))


_FOCUS = {"balanced": "均衡全身", "strength": "自重力量", "cardio": "活力节奏"}


def workout(prefs, number, normalize):
    # A short bodyweight sequence. Maintain the same timing contract as utils/follow.js.
    beginner = prefs.level == "beginner"
    choices = {
        "balanced": ["squat", "plank", "lunge", "pushup"],
        "strength": ["pushup", "squat", "plank", "lunge"],
        "cardio": ["jumping_jack", "lunge", "squat", "plank"],
    }
    moves = choices[prefs.goal][:]
    if prefs.goal == "balanced" and not prefs.low_impact:
        moves[2] = "jumping_jack"
    if prefs.goal == "cardio" and prefs.low_impact:
        moves = ["lunge", "squat", "plank", "pushup"]
    # Alternate the lead pair and rotate accessory work within the same focus.
    # The two short-course slots after the lead move should also vary across days.
    orders = ((0, 1, 2, 3), (1, 3, 0, 2), (0, 2, 3, 1), (1, 2, 0, 3))
    moves = [moves[i] for i in orders[number % len(orders)]]
    if prefs.minutes == 5 or (beginner and prefs.minutes == 8):
        moves = moves[:3]
    per_set = 20 if beginner else 35
    lengths = [min(per_set, 15 if beginner else 25) if m in ("plank", "pushup")
               else per_set for m in moves]
    if len(moves) == 4:
        lengths[-1] -= 5
    sets = [1] * len(moves)
    elapsed = 5 + sum(lengths) + 30 * (len(moves) - 1)
    # Leave any remainder unused if it cannot fit a full set plus its rest period.
    for _ in range(3):
        for i, seconds in enumerate(lengths):
            if elapsed + 20 + seconds <= prefs.minutes * 60:
                sets[i] += 1
                elapsed += seconds + 20
    items = normalize([
        {"exercise_type": move, "sets": [{"duration_seconds": seconds}] * count}
        for move, seconds, count in zip(moves, lengths, sets)
    ])
    if len(items) != len(moves):
        raise HTTPException(503, "动作库暂不可用，请稍后重试")
    return {
        "kind": "training", "title": f"{_FOCUS[prefs.goal]} · 第{number + 1}练",
        "items": items, "elapsed_seconds": elapsed,
        "total_duration_seconds": sum(item["total_duration_seconds"] for item in items),
    }


def build_week(cursor, uid, prefs, normalize, start):
    end = start + timedelta(days=6)
    cursor.execute("SELECT plan_date FROM training_plans WHERE user_id=%s AND plan_date BETWEEN %s AND %s",
                   (uid, start, end))
    dates = [(start + timedelta(days=i)).isoformat() for i in range(7)]
    occupied = {dates.index(str(row["plan_date"])) for row in cursor.fetchall()}
    slots = training_slots(occupied, prefs.days_per_week)
    days = []
    number = 0
    for i, day in enumerate(dates):
        if i in slots:
            entry = workout(prefs, number, normalize)
            number += 1
        else:
            entry = {"kind": "occupied" if i in occupied else "rest",
                     "title": "已有安排" if i in occupied else "休息日",
                     "items": [], "elapsed_seconds": 0, "total_duration_seconds": 0}
        days.append({"date": day, **entry})
    # This is a concurrency check, not an access token. Never accept client-authored plan rows.
    fingerprint = [uid, prefs.model_dump(exclude={"preview_key"}), days]
    key = sha256(json.dumps(fingerprint, sort_keys=True).encode()).hexdigest()
    return {"success": True, "start_date": dates[0], "end_date": dates[-1], "days": days,
            "training_count": number, "preview_key": key}


def save_week(cursor, uid, prefs, normalize):
    require_vip(cursor, uid, lock=True)
    preview = build_week(cursor, uid, prefs, normalize, diary_date(None))
    if preview["preview_key"] != prefs.preview_key or not preview["training_count"]:
        raise HTTPException(409, "日程已变化或已排满，请重新预览")
    ids = []
    for entry in preview["days"]:
        if entry["kind"] != "training":
            continue
        cursor.execute(
            """INSERT INTO training_plans
               (user_id, title, plan_date, source_type, status, total_duration_seconds, items_json)
               VALUES (%s, %s, %s, 'vip_slim', 'pending', %s, %s)""",
            (uid, entry["title"], entry["date"], entry["total_duration_seconds"],
             json.dumps(entry["items"], ensure_ascii=False)),
        )
        ids.append(cursor.lastrowid)
    return {"success": True, "plan_ids": ids, "message": f"已加入 {len(ids)} 天训练"}


def change(rows, field):
    values = [Decimal(str(row[field])) for row in rows if row[field] is not None]
    return {"count": len(values), "first": values[0] if values else None,
            "last": values[-1] if values else None,
            "delta": values[-1] - values[0] if len(values) >= 2 else None}


def weekly_report(cursor, uid, offset, labels, normalize):
    require_vip(cursor, uid)
    today = diary_date(None)
    start = today - timedelta(days=today.weekday()) + timedelta(weeks=offset)
    end = start + timedelta(days=6)
    through = min(end, today)
    period = (uid, start, through)
    cursor.execute(
        f"""SELECT {RECORD_FIELDS} FROM exercise_records
            WHERE user_id=%s AND created_at >= %s AND created_at < %s AND duration > 0""",
        (uid, start, through + timedelta(days=1)))
    by_day = defaultdict(list)
    for row in cursor.fetchall():
        if is_timed_training(row):
            by_day[row["created_at"].date()].append(row)
    cursor.execute("""SELECT meal_date, SUM(calories) AS kcal FROM meal_entries
                      WHERE user_id=%s AND meal_date BETWEEN %s AND %s GROUP BY meal_date""", period)
    meals = {str(row["meal_date"]): row["kcal"] for row in cursor.fetchall()}
    cursor.execute("""SELECT weight_kg, waist_cm FROM body_measurements
                      WHERE user_id=%s AND measured_on BETWEEN %s AND %s ORDER BY measured_on""", period)
    measurements = cursor.fetchall()
    cursor.execute("""SELECT status FROM training_plans
                      WHERE user_id=%s AND plan_date BETWEEN %s AND %s""", period)
    plans = cursor.fetchall()
    completed = sum(row["status"] == "completed" for row in plans)

    days, calories = [], []
    for index in range((through - start).days + 1):
        day = start + timedelta(days=index)
        rows = by_day[day]
        groups = _exercise_summary(rows, labels, normalize)
        calories.extend(item["calories"] for item in groups)
        days.append({"date": day.isoformat(), "sessions": len({session_key(r) for r in rows}),
                     "duration_seconds": round(sum(normalize(r["duration"], r["video_path"]) for r in rows), 2),
                     "has_meals": day.isoformat() in meals})
    active = sum(day["sessions"] > 0 for day in days)
    tips = [f"这周有 {active} 天留下了训练记录。" if active else "这周还没有计时训练，可从一份短计划开始。"]
    if plans:
        tips.append(f"按计划日期统计，{len(plans)} 份计划中已完成 {completed} 份。")
    if not meals:
        tips.append("尚未记餐，可以从下一餐开始记录。")
    elif len(meals) < len(days):
        tips.append(f"还有 {len(days) - len(meals)} 天未记餐，摄入仅汇总已记录的食物。")
    weight = change(measurements, "weight_kg")
    if weight["count"] < 2:
        tips.append("在同一周的两个不同日期记录体重后，就可以查看变化。")
    return {
        "success": True, "start_date": start.isoformat(), "end_date": end.isoformat(),
        "through_date": through.isoformat(), "days": days,
        "sessions": sum(d["sessions"] for d in days), "active_days": active,
        "duration_seconds": round(sum(d["duration_seconds"] for d in days), 2),
        "exercise_kcal": None if None in calories else sum(calories),
        "plans_total": len(plans), "plans_completed": completed,
        "meal_days": len(meals), "intake_kcal": sum(meals.values()) if meals else None,
        "weight": weight, "waist": change(measurements, "waist_cm"), "highlights": tips,
    }


def register_slim_routes(app, require_app_user, connect, normalize_items, labels, normalize_duration):
    @app.post("/vip/slim-plan/preview")
    def preview(prefs: Preferences, uid: int = Depends(require_app_user)):
        with transaction(connect) as cursor:
            require_vip(cursor, uid)
            return build_week(cursor, uid, prefs, normalize_items, diary_date(None))

    @app.post("/vip/slim-plan/save")
    def save(prefs: SavePlan, uid: int = Depends(require_app_user)):
        with transaction(connect) as cursor:
            return save_week(cursor, uid, prefs, normalize_items)

    @app.get("/vip/weekly-report")
    def report(offset: int = Query(default=0, ge=-52, le=0), uid: int = Depends(require_app_user)):
        with transaction(connect) as cursor:
            return weekly_report(cursor, uid, offset, labels, normalize_duration)
