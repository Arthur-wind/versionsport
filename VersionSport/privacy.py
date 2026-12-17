"""Self-service privacy actions. All ownership checks use the authenticated account."""
import json
import re
from contextlib import contextmanager
from datetime import datetime, time, timedelta
from pathlib import Path

from fastapi import Depends, HTTPException, Query
from mysql.connector import Error
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from energy import diary_date
from workout_records import RECORD_FIELDS, is_timed_training, session_key


class CloseAccount(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: StrictBool
    code: str = Field(default="", max_length=256)
    password: str = Field(default="", max_length=128)


@contextmanager
def transaction(connect):
    db = connect()
    if not db:
        raise HTTPException(503, "服务暂不可用，请稍后重试")
    try:
        with db.cursor(dictionary=True) as cursor:
            cursor.execute("SET SESSION time_zone = '+08:00'")
            yield cursor
        db.commit()
    except Error as exc:
        db.rollback()
        raise HTTPException(503, "操作未完成，请稍后重试") from exc
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def day_rows(cursor, uid, day, lock=False):
    cursor.execute(
        f"SELECT {RECORD_FIELDS} FROM exercise_records "
        "WHERE user_id = %s AND created_at >= %s AND created_at < %s "
        "ORDER BY created_at DESC, id DESC" + (" FOR UPDATE" if lock else ""),
        (uid, day, day + timedelta(days=1)),
    )
    return cursor.fetchall()


def record_cards(rows, labels, normalize):
    groups = {}
    for row in rows:
        key = session_key(row)
        group = groups.setdefault(key, {
            "id": row["id"], "time": row["created_at"].strftime("%H:%M"),
            "kind": "计划训练" if key[0] != "record" else ("计时训练" if is_timed_training(row) else "照片快评"),
            "names": [], "duration_seconds": 0, "size": 0,
        })
        name = labels.get(row["exercise_type"], row["exercise_type"])
        if name not in group["names"]:
            group["names"].append(name)
        group["size"] += 1
        if is_timed_training(row):
            group["duration_seconds"] += normalize(row["duration"], row.get("video_path"))
    return list(groups.values())


def remove_session(cursor, uid, record_id, expected_size, summarize):
    cursor.execute("SELECT DATE(created_at) AS day FROM exercise_records WHERE user_id = %s AND id = %s",
                   (uid, record_id))
    lookup = cursor.fetchone()
    if not lookup:
        raise HTTPException(404, "记录不存在或已删除")
    day = lookup["day"]
    rows = day_rows(cursor, uid, day, lock=True)
    selected = next((row for row in rows if row["id"] == record_id), None)
    if not selected:
        raise HTTPException(404, "记录不存在或已删除")
    target = session_key(selected)
    ids = [row["id"] for row in rows if session_key(row) == target]
    if len(ids) != expected_size:
        raise HTTPException(409, "记录发生了变化，请刷新后重新确认")
    placeholders = ",".join(["%s"] * len(ids))
    cursor.execute(f"DELETE FROM exercise_records WHERE user_id = %s AND id IN ({placeholders})",
                   (uid, *ids))
    # Recompute the affected snapshot in the same transaction. Keep the sign-in and its reward.
    remaining = [row for row in rows if session_key(row) != target]
    start = datetime.combine(day, time.min)
    result = summarize(remaining, "today", start, start + timedelta(days=1))
    total = result["summary"]
    last = next((r["created_at"] for r in remaining if is_timed_training(r)), None)
    cursor.execute(
        """UPDATE daily_checkins SET total_sessions=%s, total_duration_seconds=%s, avg_score=%s,
           exercise_stats_json=%s, last_exercise_at=%s WHERE user_id=%s AND checkin_date=%s""",
        (total["count"], round(total["duration_seconds"]), total["avg_score"] or 0,
         json.dumps(result["exercise_stats"], ensure_ascii=False), last, uid, day),
    )
    return len(ids)


def revoke_coach(cursor, uid):
    cursor.execute("UPDATE coach_binding_requests SET status='cancelled' WHERE student_id=%s AND status='pending'", (uid,))
    cursor.execute("SELECT coach_id FROM coach_bindings WHERE student_id=%s AND status='active' FOR UPDATE", (uid,))
    coaches = cursor.fetchall()
    cursor.execute("UPDATE coach_bindings SET status='ended', ended_at=NOW() WHERE student_id=%s AND status='active'", (uid,))
    cursor.execute("UPDATE coach_live_sessions SET status='ended' WHERE student_id=%s AND status IN ('pending','active')", (uid,))
    for row in coaches:
        cursor.execute(
            """UPDATE users SET coach_status='idle' WHERE id=%s AND NOT EXISTS
               (SELECT 1 FROM coach_bindings WHERE coach_id=%s AND status='active')""",
            (row["coach_id"], row["coach_id"]),
        )


def erase_owned_files(root, uid):
    """Only server-generated names in the three managed directories are eligible."""
    clean = True
    for directory, prefix in (("avatars", "user"), ("coach_media", "chat"),
                              (f"coach_applications/user_{uid}", "application")):
        folder = Path(root) / directory
        try:
            if folder.resolve() != Path(root).resolve() / directory:
                clean = False
                continue
            for path in folder.glob(f"{prefix}_{uid}_*"):
                if not re.fullmatch(rf"{prefix}_{uid}_[0-9a-f]{{32}}\.[a-z0-9]{{2,5}}", path.name):
                    continue
                if path.is_symlink() or path.resolve().parent != folder.resolve():
                    clean = False
                    continue
                path.unlink(missing_ok=True)
            if prefix == "application" and folder.exists():
                # Do not recursively remove any unknown or manually added files.
                folder.rmdir()
        except OSError:
            clean = False
    return clean


def register_privacy_routes(app, connect, auth, labels, normalize, summarize, verify, exchange, uploads):
    @app.get("/user/privacy/records")
    def list_records(day: str = Query(..., alias="date"), uid: int = Depends(auth)):
        date = diary_date(day)
        with transaction(connect) as cursor:
            cards = record_cards(day_rows(cursor, uid, date), labels, normalize)
        return {"success": True, "date": date, "records": cards}

    @app.delete("/user/privacy/records/{record_id}")
    def delete_record(record_id: int, size: int = Query(..., ge=1), uid: int = Depends(auth)):
        with transaction(connect) as cursor:
            removed = remove_session(cursor, uid, record_id, size, summarize)
        return {"success": True, "removed": removed}

    @app.post("/user/privacy/revoke-coach")
    def stop_sharing(uid: int = Depends(auth)):
        with transaction(connect) as cursor:
            revoke_coach(cursor, uid)
        return {"success": True}

    @app.post("/user/privacy/close-account")
    def close_account(body: CloseAccount, uid: int = Depends(auth)):
        if not body.confirm:
            raise HTTPException(400, "请先确认注销")
        identity = exchange(body.code) if body.code else {}
        with transaction(connect) as cursor:
            cursor.execute("SELECT role, login_type, password, wechat_openid FROM users WHERE id=%s FOR UPDATE", (uid,))
            user = cursor.fetchone()
            if not user or user["role"] == "admin":
                raise HTTPException(403, "当前账号不能自助注销")
            if user["login_type"] == "wechat":
                valid = identity.get("success") and identity.get("openid") and identity["openid"] == user["wechat_openid"]
            else:
                valid = verify(body.password, user["password"])["success"]
            if not valid:
                raise HTTPException(403, "身份验证未通过，请核对账号后重试")
            revoke_coach(cursor, uid)
            # Child tables use ON DELETE CASCADE / SET NULL, except for exercise history
            # and optional usage events. Explicitly remove the latter instead of anonymizing.
            cursor.execute("DELETE FROM app_usage_events WHERE user_id=%s", (uid,))
            cursor.execute("DELETE FROM exercise_records WHERE user_id=%s", (uid,))
            cursor.execute("DELETE FROM app_sessions WHERE user_id=%s", (uid,))
            cursor.execute("DELETE FROM users WHERE id=%s", (uid,))
        return {"success": True, "media_cleanup_pending": not erase_owned_files(uploads, uid)}
