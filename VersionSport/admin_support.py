import json
import re
import secrets
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from fastapi import FastAPI, Query, Request
from fastapi.responses import FileResponse
from mysql.connector import Error

from workout_records import TRAINING_ROWS_SQL


class AdminFeatureSet:
    LOGIN_TYPES = {"account", "wechat"}
    ADMIN_STATUSES = {"active", "disabled"}
    EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
    EXERCISE_NAME_MAP = {
        "squat": "深蹲",
        "pushup": "俯卧撑",
        "plank": "平板支撑",
        "lunge": "弓步蹲",
        "jumping_jack": "开合跳",
        "shoulder_press": "肩上推举",
        "bicep_curl": "二头弯举",
    }
    EXERCISE_LIBRARY_NOTES = {
        "squat": {
            "description": "基础下肢力量训练模板，重点关注膝髋协调与下蹲深度控制。",
            "common_errors": ["膝盖内扣", "上半身前倾、背部弯曲", "脚跟离地、重心前移"],
        },
        "pushup": {
            "description": "上肢推力训练模板，重点关注肘关节角度、躯干对齐与核心稳定。",
            "common_errors": ["腰部塌陷或臀部上翘", "手肘外展过大", "动作幅度不足"],
        },
        "plank": {
            "description": "核心等长支撑模板，保持头、肩、髋、踝在一条直线上。",
            "common_errors": ["腰部下沉塌陷", "臀部抬得过高", "耸肩且呼吸停滞"],
        },
        "lunge": {
            "description": "单侧下肢训练模板，强调前后腿的稳定性和躯干控制。",
            "common_errors": ["前腿膝盖向内晃动", "站距过窄难以保持平衡", "躯干前倾过度"],
        },
        "jumping_jack": {
            "description": "全身协调性训练模板，重点关注节奏、同步性和落地缓冲。",
            "common_errors": ["落地太重", "手臂和腿不同步", "速度变快但幅度变小"],
        },
        "shoulder_press": {
            "description": "垂直推力训练模板，关注肩部发力路径和躯干稳定。",
            "common_errors": ["耸肩代偿发力", "下背部过度反弓", "没有控制地快速下落"],
        },
        "bicep_curl": {
            "description": "肘屈孤立训练模板，重点关注上臂稳定和离心阶段控制。",
            "common_errors": ["身体后仰借力", "手肘前移", "只做半程动作"],
        },
    }

    def __init__(
        self,
        *,
        base_dir: Path,
        exercise_info: Dict[str, Dict[str, Any]],
        check_db_connection: Callable[[], bool],
        get_db_connection: Callable[[], Any],
        hash_password: Callable[[str], str],
        verify_password: Callable[[str, str], Dict[str, bool]],
        sanitize_username: Callable[[Any], str],
        normalize_phone: Callable[[Any], str],
        normalize_gender: Callable[[Any], Optional[str]],
        normalize_int: Callable[[Any, Optional[int], Optional[int]], Optional[int]],
        normalize_float: Callable[[Any, Optional[float], Optional[float]], Optional[float]],
        build_local_email: Callable[[str, Any], str],
        get_user_profile: Callable[[int], Dict[str, Any]],
        json_response: Callable[..., Any],
        active_sessions: Dict[str, Dict[str, Any]],
        db_pool_getter: Callable[[], Any],
        wechat_ready: Callable[[], bool],
        admin_username: str = "admin",
        admin_password: str = "",
        admin_display_name: str = "System Admin",
        session_ttl_hours: int = 12,
    ):
        self.base_dir = Path(base_dir)
        self.exercise_info = exercise_info
        self.check_db_connection = check_db_connection
        self.get_db_connection = get_db_connection
        self.hash_password = hash_password
        self.verify_password = verify_password
        self.sanitize_username = sanitize_username
        self.normalize_phone = normalize_phone
        self.normalize_gender = normalize_gender
        self.normalize_int = normalize_int
        self.normalize_float = normalize_float
        self.build_local_email = build_local_email
        self.get_user_profile = get_user_profile
        self.json_response = json_response
        self.active_sessions = active_sessions
        self.db_pool_getter = db_pool_getter
        self.wechat_ready = wechat_ready
        self.admin_username = str(admin_username or "admin").strip() or "admin"
        self.admin_password = str(admin_password or '')
        if self.admin_password in {'admin123456', 'change_admin_password'}:
            self.admin_password = ''
        self.admin_display_name = str(admin_display_name or "System Admin").strip() or "System Admin"
        self.session_ttl_hours = max(1, int(session_ttl_hours or 12))
        self.sessions: Dict[str, Dict[str, Any]] = {}

    def _read_json_payload(self, payload: Any) -> Dict[str, Any]:
        return payload if isinstance(payload, dict) else {}

    def _normalize_email(self, value: Any) -> str:
        text = str(value or "").strip().lower()
        return text[:100] if self.EMAIL_PATTERN.fullmatch(text) else ""

    def _normalize_login_type(self, value: Any) -> Optional[str]:
        text = str(value or "").strip().lower()
        return text if text in self.LOGIN_TYPES else None

    def _sanitize_template_key(self, value: Any) -> str:
        text = re.sub(r"[^a-z0-9_]+", "_", str(value or "").strip().lower())
        return text.strip("_")[:50]

    def _normalize_string_list(self, value: Any, max_items: int = 20) -> list[str]:
        parsed: list[Any]
        if value in (None, ""):
            return []
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return []
            try:
                decoded = json.loads(text)
                if isinstance(decoded, list):
                    parsed = decoded
                else:
                    parsed = [line.strip("-* \t") for line in text.splitlines() if line.strip()]
            except Exception:
                parsed = [line.strip("-* \t") for line in text.splitlines() if line.strip()]
        elif isinstance(value, (list, tuple, set)):
            parsed = list(value)
        else:
            return []

        result = []
        for item in parsed[:max_items]:
            text = str(item or "").strip()
            if text:
                result.append(text[:200])
        return result

    def _normalize_object(self, value: Any) -> Dict[str, Any]:
        if value in (None, ""):
            return {}
        if isinstance(value, dict):
            return value
        if isinstance(value, str):
            try:
                decoded = json.loads(value)
            except Exception:
                return {}
            return decoded if isinstance(decoded, dict) else {}
        return {}

    def _safe_json_dumps(self, value: Any) -> str:
        return json.dumps(value or {}, ensure_ascii=False)

    def _json_loads_or_default(self, value: Any, default: Any) -> Any:
        if value in (None, ""):
            return default
        try:
            decoded = json.loads(value) if isinstance(value, str) else value
        except Exception:
            return default
        return decoded if isinstance(decoded, type(default)) else default

    def _ensure_unique_generated_email(self, cursor, seed: str, exclude_user_id: Optional[int] = None) -> str:
        base_email = self.build_local_email("user", seed)
        local_part, _, domain_part = base_email.partition("@")
        local_part = re.sub(r"[^0-9a-zA-Z._-]", "", local_part) or f"user_{uuid.uuid4().hex[:6]}"
        domain_part = domain_part or "versionsport.local"
        suffix = 1
        while True:
            candidate_local = local_part if suffix == 1 else f"{local_part}_{suffix}"
            candidate = f"{candidate_local}@{domain_part}"
            if exclude_user_id:
                cursor.execute("SELECT id FROM users WHERE email = %s AND id <> %s LIMIT 1", (candidate, exclude_user_id))
            else:
                cursor.execute("SELECT id FROM users WHERE email = %s LIMIT 1", (candidate,))
            if not cursor.fetchone():
                return candidate
            suffix += 1

    def _cleanup_sessions(self) -> None:
        now = datetime.utcnow()
        expired_tokens = [token for token, session in self.sessions.items() if session.get("expires_at") <= now]
        for token in expired_tokens:
            self.sessions.pop(token, None)

    def _extract_token(self, request: Request) -> str:
        auth_header = str(request.headers.get("authorization") or "").strip()
        if auth_header.lower().startswith("bearer "):
            return auth_header[7:].strip()
        return str(request.headers.get("x-admin-token") or "").strip()

    def _create_session(self, admin: Dict[str, Any]) -> Dict[str, Any]:
        self._cleanup_sessions()
        token = secrets.token_urlsafe(32)
        expires_at = datetime.utcnow() + timedelta(hours=self.session_ttl_hours)
        session = {
            "token": token,
            "admin_id": int(admin.get("id") or 0),
            "username": admin.get("username") or "",
            "display_name": admin.get("display_name") or self.admin_display_name,
            "expires_at": expires_at,
        }
        self.sessions[token] = session
        return session

    def _get_session(self, token: str) -> Optional[Dict[str, Any]]:
        self._cleanup_sessions()
        session = self.sessions.get(str(token or "").strip())
        if not session:
            return None
        if session.get("expires_at") <= datetime.utcnow():
            self.sessions.pop(token, None)
            return None
        return session

    def _authorized_session(self, request: Request) -> Optional[Dict[str, Any]]:
        token = self._extract_token(request)
        return self._get_session(token)

    def _load_admin_profile(self, admin_id: int) -> Optional[Dict[str, Any]]:
        if admin_id <= 0 or not self.check_db_connection():
            return None
        connection = self.get_db_connection()
        if not connection or not connection.is_connected():
            return None
        cursor = connection.cursor(dictionary=True)
        try:
            cursor.execute(
                """
                SELECT id, username, display_name, status, last_login_at, created_at, updated_at
                FROM admin_users
                WHERE id = %s
                LIMIT 1
                """,
                (admin_id,),
            )
            return cursor.fetchone()
        except Error as exc:
            print(f"Failed to load admin profile: {exc}")
            return None
        finally:
            cursor.close()
            connection.close()

    def _serialize_template_row(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": int(row.get("id") or 0),
            "exercise_key": row.get("exercise_key") or "",
            "name": row.get("name") or "",
            "description": row.get("description") or "",
            "standard_keypoints": self._json_loads_or_default(row.get("standard_keypoints_json"), {}),
            "common_errors": self._json_loads_or_default(row.get("common_errors_json"), []),
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
        }

    def _default_action_templates(self) -> list[Dict[str, Any]]:
        templates = []
        for exercise_key, info in self.exercise_info.items():
            notes = self.EXERCISE_LIBRARY_NOTES.get(exercise_key, {})
            templates.append(
                {
                    "exercise_key": exercise_key,
                    "name": self.EXERCISE_NAME_MAP.get(exercise_key, exercise_key),
                    "description": notes.get("description") or info.get("description") or "",
                    "standard_keypoints": {
                        "key_points": list(info.get("key_points") or []),
                        "target_angles": dict(info.get("target_angles") or {}),
                        "scoring_weights": dict(info.get("scoring_weights") or {}),
                    },
                    "common_errors": list(notes.get("common_errors") or []),
                }
            )
        return templates
    def ensure_tables(self) -> bool:
        if not self.check_db_connection():
            return False
        connection = self.get_db_connection()
        if not connection or not connection.is_connected():
            return False

        cursor = connection.cursor(dictionary=True)
        try:
            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS admin_users (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    username VARCHAR(50) NOT NULL UNIQUE,
                    password VARCHAR(255) NOT NULL,
                    display_name VARCHAR(100) DEFAULT NULL,
                    status VARCHAR(20) NOT NULL DEFAULT 'active',
                    last_login_at DATETIME DEFAULT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
                """
            )
            cursor.execute(
                """
                CREATE TABLE IF NOT EXISTS action_templates (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    exercise_key VARCHAR(50) NOT NULL UNIQUE,
                    name VARCHAR(100) NOT NULL,
                    description TEXT,
                    standard_keypoints_json LONGTEXT,
                    common_errors_json LONGTEXT,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
                ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
                """
            )
            if self.admin_password:
                cursor.execute("SELECT id, password FROM admin_users WHERE username = %s LIMIT 1", (self.admin_username,))
                existing_admin = cursor.fetchone()
                if not existing_admin:
                    cursor.execute(
                        """
                        INSERT INTO admin_users (username, password, display_name, status)
                        VALUES (%s, %s, %s, 'active')
                        """,
                        (self.admin_username, self.hash_password(self.admin_password), self.admin_display_name),
                    )
                else:
                    password_check = self.verify_password(self.admin_password, existing_admin['password'])
                    if not password_check['success'] or password_check['needs_upgrade']:
                        cursor.execute('UPDATE admin_users SET password = %s WHERE id = %s',
                                       (self.hash_password(self.admin_password), existing_admin['id']))

            for item in self._default_action_templates():
                cursor.execute("SELECT id FROM action_templates WHERE exercise_key = %s LIMIT 1", (item["exercise_key"],))
                exists = cursor.fetchone()
                if exists:
                    continue
                cursor.execute(
                    """
                    INSERT INTO action_templates (exercise_key, name, description, standard_keypoints_json, common_errors_json)
                    VALUES (%s, %s, %s, %s, %s)
                    """,
                    (
                        item["exercise_key"],
                        item["name"],
                        item["description"],
                        self._safe_json_dumps(item["standard_keypoints"]),
                        self._safe_json_dumps(item["common_errors"]),
                    ),
                )

            connection.commit()
            return True
        except Error as exc:
            print(f"Failed to ensure admin tables: {exc}")
            connection.rollback()
            return False
        finally:
            cursor.close()
            connection.close()

    def get_exercise_info_payload(self) -> Dict[str, Dict[str, Any]]:
        payload = {key: dict(value) for key, value in (self.exercise_info or {}).items()}
        if not self.check_db_connection():
            return payload
        connection = self.get_db_connection()
        if not connection or not connection.is_connected():
            return payload
        cursor = connection.cursor(dictionary=True)
        try:
            cursor.execute(
                """
                SELECT exercise_key, name, description, standard_keypoints_json, common_errors_json
                FROM action_templates
                ORDER BY name ASC
                """
            )
            for row in cursor.fetchall():
                standard_keypoints = self._json_loads_or_default(row.get("standard_keypoints_json"), {})
                exercise_key = row.get("exercise_key") or ""
                existing = payload.get(exercise_key, {})
                payload[exercise_key] = {
                    "name": row.get("name") or existing.get("name") or exercise_key,
                    "description": row.get("description") or existing.get("description") or "",
                    "key_points": list(standard_keypoints.get("key_points") or existing.get("key_points") or []),
                    "target_angles": dict(standard_keypoints.get("target_angles") or existing.get("target_angles") or {}),
                    "scoring_weights": dict(standard_keypoints.get("scoring_weights") or existing.get("scoring_weights") or {}),
                    "common_errors": self._json_loads_or_default(row.get("common_errors_json"), []),
                }
        except Error as exc:
            print(f"Failed to build exercise info payload: {exc}")
        finally:
            cursor.close()
            connection.close()
        return payload

    def register_routes(self, app: FastAPI) -> None:
        @app.get("/admin")
        async def admin_portal():
            return FileResponse(str(self.base_dir / "admin.html"))

        @app.post("/admin/auth/login")
        async def admin_login(request: Request):
            try:
                payload = self._read_json_payload(await request.json())
            except Exception:
                payload = {}
            username = str(payload.get("username") or "").strip()
            password = str(payload.get("password") or "")
            if not username or not password or password in {'admin123456', 'change_admin_password'}:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})

            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute(
                    """
                    SELECT id, username, password, display_name, status, last_login_at, created_at, updated_at
                    FROM admin_users
                    WHERE username = %s
                    LIMIT 1
                    """,
                    (username,),
                )
                admin = cursor.fetchone()
                if not admin:
                    return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
                if admin.get("status") != "active":
                    return self.json_response(status_code=403, content={"success": False, "message": "Operation is not allowed."})
                password_check = self.verify_password(password, admin.get("password") or "")
                if not password_check.get("success"):
                    return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
                if password_check.get("needs_upgrade"):
                    cursor.execute("UPDATE admin_users SET password = %s WHERE id = %s", (self.hash_password(password), admin["id"]))
                cursor.execute("UPDATE admin_users SET last_login_at = NOW() WHERE id = %s", (admin["id"],))
                connection.commit()
                profile = self._load_admin_profile(int(admin["id"])) or admin
                session = self._create_session(profile)
                return {
                    "success": True,
                    "message": "login success",
                    "token": session["token"],
                    "expires_at": session["expires_at"],
                    "admin": {
                        "id": int(profile.get("id") or 0),
                        "username": profile.get("username") or "",
                        "display_name": profile.get("display_name") or self.admin_display_name,
                        "status": profile.get("status") or "active",
                        "last_login_at": profile.get("last_login_at"),
                    },
                }
            except Error as exc:
                print(f"Failed to login admin: {exc}")
                connection.rollback()
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()

        @app.get("/admin/auth/me")
        async def admin_me(request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            admin = self._load_admin_profile(int(session.get("admin_id") or 0))
            if not admin:
                return self.json_response(status_code=401, content={"success": False, "message": "Admin session is invalid or expired."})
            return {
                "success": True,
                "admin": {
                    "id": int(admin.get("id") or 0),
                    "username": admin.get("username") or "",
                    "display_name": admin.get("display_name") or self.admin_display_name,
                    "status": admin.get("status") or "active",
                    "last_login_at": admin.get("last_login_at"),
                },
                "expires_at": session.get("expires_at"),
            }

        @app.post("/admin/auth/logout")
        async def admin_logout(request: Request):
            token = self._extract_token(request)
            if token:
                self.sessions.pop(token, None)
            return {"success": True, "message": "logout success"}

        @app.get("/admin/users")
        async def admin_list_users(request: Request, keyword: str = Query("")):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})

            search = str(keyword or "").strip()
            like_value = f"%{search}%"
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute(
                    f"""
                    SELECT
                        u.id,
                        u.username,
                        u.email,
                        u.phone,
                        u.avatar_url,
                        u.gender,
                        u.height_cm,
                        u.weight_kg,
                        u.age,
                        u.login_type,
                        u.created_at,
                        u.updated_at,
                        COALESCE(stats.total_records, 0) AS total_records,
                        stats.last_exercise_at
                    FROM users u
                    LEFT JOIN (
                        SELECT user_id, COUNT(DISTINCT session_id) AS total_records, MAX(created_at) AS last_exercise_at
                        FROM ({TRAINING_ROWS_SQL}) timed
                        GROUP BY user_id
                    ) stats ON stats.user_id = u.id
                    WHERE (%s = '' OR u.username LIKE %s OR u.email LIKE %s OR COALESCE(u.phone, '') LIKE %s)
                    ORDER BY u.created_at DESC, u.id DESC
                    """,
                    (search, like_value, like_value, like_value),
                )
                rows = cursor.fetchall()
                return {"success": True, "users": rows, "total": len(rows)}
            except Error as exc:
                print(f"Failed to list users: {exc}")
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()

        @app.post("/admin/users")
        async def admin_create_user(request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            try:
                payload = self._read_json_payload(await request.json())
            except Exception:
                payload = {}
            username = self.sanitize_username(payload.get("username"))
            password = str(payload.get("password") or "")
            email_raw = payload.get("email")
            email = self._normalize_email(email_raw)
            phone_raw = payload.get("phone")
            phone = self.normalize_phone(phone_raw) if phone_raw not in (None, "") else None
            login_type = self._normalize_login_type(payload.get("login_type")) or "account"
            avatar_url = str(payload.get("avatar_url") or "").strip() or None
            gender = self.normalize_gender(payload.get("gender"))
            height_cm = self.normalize_int(payload.get("height_cm"), 100, 250)
            weight_kg = self.normalize_float(payload.get("weight_kg"), 20, 300)
            age = self.normalize_int(payload.get("age"), 5, 120)

            if not username:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if len(password) < 6:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if email_raw not in (None, "") and not email:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if phone_raw not in (None, "") and not phone:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute("SELECT id FROM users WHERE username = %s LIMIT 1", (username,))
                if cursor.fetchone():
                    return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                if email:
                    cursor.execute("SELECT id FROM users WHERE email = %s LIMIT 1", (email,))
                    if cursor.fetchone():
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                else:
                    email = self._ensure_unique_generated_email(cursor, username)
                if phone:
                    cursor.execute("SELECT id FROM users WHERE phone = %s LIMIT 1", (phone,))
                    if cursor.fetchone():
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})

                cursor.execute(
                    """
                    INSERT INTO users (username, password, email, phone, avatar_url, gender, height_cm, weight_kg, age, login_type)
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        username,
                        self.hash_password(password),
                        email,
                        phone,
                        avatar_url,
                        gender,
                        height_cm,
                        weight_kg,
                        age,
                        login_type,
                    ),
                )
                connection.commit()
                user = self.get_user_profile(int(cursor.lastrowid))
                return {"success": True, "message": "created", "user": user}
            except Error as exc:
                print(f"Failed to create user: {exc}")
                connection.rollback()
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()
        @app.put("/admin/users/{user_id}")
        async def admin_update_user(user_id: int, request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            try:
                payload = self._read_json_payload(await request.json())
            except Exception:
                payload = {}
            if user_id <= 0:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute("SELECT id, phone FROM users WHERE id = %s LIMIT 1 FOR UPDATE", (user_id,))
                current = cursor.fetchone()
                if not current:
                    return self.json_response(status_code=404, content={"success": False, "message": "Requested resource was not found."})

                updates: Dict[str, Any] = {}
                if "username" in payload:
                    username = self.sanitize_username(payload.get("username"))
                    if not username:
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    cursor.execute("SELECT id FROM users WHERE username = %s AND id <> %s LIMIT 1", (username, user_id))
                    if cursor.fetchone():
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    updates["username"] = username
                if "email" in payload:
                    email = self._normalize_email(payload.get("email"))
                    if not email:
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    cursor.execute("SELECT id FROM users WHERE email = %s AND id <> %s LIMIT 1", (email, user_id))
                    if cursor.fetchone():
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    updates["email"] = email
                if "phone" in payload:
                    raw_phone = payload.get("phone")
                    if raw_phone in (None, ""):
                        updates["phone"] = None
                    else:
                        phone = self.normalize_phone(raw_phone)
                        if not phone:
                            return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                        cursor.execute("SELECT id FROM users WHERE phone = %s AND id <> %s LIMIT 1", (phone, user_id))
                        if cursor.fetchone():
                            return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                        updates["phone"] = phone
                    if updates["phone"] != current.get("phone"):
                        updates["phone_verified_at"] = None
                if "avatar_url" in payload:
                    updates["avatar_url"] = str(payload.get("avatar_url") or "").strip() or None
                if "gender" in payload:
                    updates["gender"] = self.normalize_gender(payload.get("gender"))
                if "height_cm" in payload:
                    updates["height_cm"] = self.normalize_int(payload.get("height_cm"), 100, 250)
                if "weight_kg" in payload:
                    updates["weight_kg"] = self.normalize_float(payload.get("weight_kg"), 20, 300)
                if "age" in payload:
                    updates["age"] = self.normalize_int(payload.get("age"), 5, 120)
                if "login_type" in payload:
                    login_type = self._normalize_login_type(payload.get("login_type"))
                    if not login_type:
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    updates["login_type"] = login_type
                if str(payload.get("password") or ""):
                    password = str(payload.get("password") or "")
                    if len(password) < 6:
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    updates["password"] = self.hash_password(password)

                if not updates:
                    return {"success": True, "message": "no changes", "user": self.get_user_profile(user_id)}

                fields = []
                params = []
                for key, value in updates.items():
                    fields.append(f"{key} = %s")
                    params.append(value)
                params.append(user_id)
                cursor.execute(f"UPDATE users SET {', '.join(fields)} WHERE id = %s", tuple(params))
                if 'password' in updates:
                    cursor.execute('DELETE FROM app_sessions WHERE user_id = %s', (user_id,))
                connection.commit()
                return {"success": True, "message": "updated", "user": self.get_user_profile(user_id)}
            except Error as exc:
                print(f"Failed to update user: {exc}")
                connection.rollback()
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()

        @app.delete("/admin/users/{user_id}")
        async def admin_delete_user(user_id: int, request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            if user_id <= 0:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute("SELECT id, username FROM users WHERE id = %s LIMIT 1", (user_id,))
                current = cursor.fetchone()
                if not current:
                    return self.json_response(status_code=404, content={"success": False, "message": "Requested resource was not found."})
                cursor.execute("DELETE FROM daily_checkins WHERE user_id = %s", (user_id,))
                cursor.execute("DELETE FROM exercise_records WHERE user_id = %s", (user_id,))
                cursor.execute("DELETE FROM users WHERE id = %s", (user_id,))
                connection.commit()
                return {"success": True, "message": "deleted", "user_id": user_id}
            except Error as exc:
                print(f"Failed to delete user: {exc}")
                connection.rollback()
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()

        @app.get("/admin/action-templates")
        async def admin_list_action_templates(request: Request, keyword: str = Query("")):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            search = str(keyword or "").strip()
            like_value = f"%{search}%"
            try:
                cursor.execute(
                    """
                    SELECT id, exercise_key, name, description, standard_keypoints_json, common_errors_json, created_at, updated_at
                    FROM action_templates
                    WHERE (%s = '' OR exercise_key LIKE %s OR name LIKE %s OR COALESCE(description, '') LIKE %s)
                    ORDER BY updated_at DESC, id DESC
                    """,
                    (search, like_value, like_value, like_value),
                )
                rows = [self._serialize_template_row(row) for row in cursor.fetchall()]
                return {"success": True, "templates": rows, "total": len(rows)}
            except Error as exc:
                print(f"Failed to list action templates: {exc}")
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()

        @app.post("/admin/action-templates")
        async def admin_create_action_template(request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            try:
                payload = self._read_json_payload(await request.json())
            except Exception:
                payload = {}
            exercise_key = self._sanitize_template_key(payload.get("exercise_key"))
            name = str(payload.get("name") or "").strip()[:100]
            description = str(payload.get("description") or "").strip()[:1000]
            standard_keypoints = self._normalize_object(payload.get("standard_keypoints"))
            common_errors = self._normalize_string_list(payload.get("common_errors"))
            if not exercise_key:
                return self.json_response(status_code=400, content={"success": False, "message": "Template exercise key is required."})
            if not name:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute("SELECT id FROM action_templates WHERE exercise_key = %s LIMIT 1", (exercise_key,))
                if cursor.fetchone():
                    return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                cursor.execute(
                    """
                    INSERT INTO action_templates (exercise_key, name, description, standard_keypoints_json, common_errors_json)
                    VALUES (%s, %s, %s, %s, %s)
                    """,
                    (
                        exercise_key,
                        name,
                        description,
                        self._safe_json_dumps(standard_keypoints),
                        self._safe_json_dumps(common_errors),
                    ),
                )
                connection.commit()
                cursor.execute(
                    "SELECT id, exercise_key, name, description, standard_keypoints_json, common_errors_json, created_at, updated_at FROM action_templates WHERE id = %s LIMIT 1",
                    (cursor.lastrowid,),
                )
                row = cursor.fetchone() or {}
                return {"success": True, "message": "created", "template": self._serialize_template_row(row)}
            except Error as exc:
                print(f"Failed to create action template: {exc}")
                connection.rollback()
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()

        @app.put("/admin/action-templates/{template_id}")
        async def admin_update_action_template(template_id: int, request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            try:
                payload = self._read_json_payload(await request.json())
            except Exception:
                payload = {}
            if template_id <= 0:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute("SELECT id FROM action_templates WHERE id = %s LIMIT 1", (template_id,))
                if not cursor.fetchone():
                    return self.json_response(status_code=404, content={"success": False, "message": "Requested resource was not found."})
                updates: Dict[str, Any] = {}
                if "exercise_key" in payload:
                    exercise_key = self._sanitize_template_key(payload.get("exercise_key"))
                    if not exercise_key:
                        return self.json_response(status_code=400, content={"success": False, "message": "Template exercise key is required."})
                    cursor.execute("SELECT id FROM action_templates WHERE exercise_key = %s AND id <> %s LIMIT 1", (exercise_key, template_id))
                    if cursor.fetchone():
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    updates["exercise_key"] = exercise_key
                if "name" in payload:
                    name = str(payload.get("name") or "").strip()[:100]
                    if not name:
                        return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                    updates["name"] = name
                if "description" in payload:
                    updates["description"] = str(payload.get("description") or "").strip()[:1000]
                if "standard_keypoints" in payload:
                    updates["standard_keypoints_json"] = self._safe_json_dumps(self._normalize_object(payload.get("standard_keypoints")))
                if "common_errors" in payload:
                    updates["common_errors_json"] = self._safe_json_dumps(self._normalize_string_list(payload.get("common_errors")))
                if not updates:
                    return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
                fields = []
                params = []
                for key, value in updates.items():
                    fields.append(f"{key} = %s")
                    params.append(value)
                params.append(template_id)
                cursor.execute(f"UPDATE action_templates SET {', '.join(fields)} WHERE id = %s", tuple(params))
                connection.commit()
                cursor.execute(
                    "SELECT id, exercise_key, name, description, standard_keypoints_json, common_errors_json, created_at, updated_at FROM action_templates WHERE id = %s LIMIT 1",
                    (template_id,),
                )
                row = cursor.fetchone() or {}
                return {"success": True, "message": "updated", "template": self._serialize_template_row(row)}
            except Error as exc:
                print(f"Failed to update action template: {exc}")
                connection.rollback()
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()
        @app.delete("/admin/action-templates/{template_id}")
        async def admin_delete_action_template(template_id: int, request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            if template_id <= 0:
                return self.json_response(status_code=400, content={"success": False, "message": "Invalid request payload."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute("SELECT id FROM action_templates WHERE id = %s LIMIT 1", (template_id,))
                if not cursor.fetchone():
                    return self.json_response(status_code=404, content={"success": False, "message": "Requested resource was not found."})
                cursor.execute("DELETE FROM action_templates WHERE id = %s", (template_id,))
                connection.commit()
                return {"success": True, "message": "deleted", "template_id": template_id}
            except Error as exc:
                print(f"Failed to delete action template: {exc}")
                connection.rollback()
                return self.json_response(status_code=500, content={"success": False, "message": "Failed to delete action template."})
            finally:
                cursor.close()
                connection.close()

        @app.get("/admin/stats/overview")
        async def admin_stats_overview(request: Request):
            session = self._authorized_session(request)
            if not session:
                return self.json_response(status_code=401, content={"success": False, "message": "Authentication failed."})
            if not self.check_db_connection():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            connection = self.get_db_connection()
            if not connection or not connection.is_connected():
                return self.json_response(status_code=503, content={"success": False, "message": "Database service is unavailable."})
            cursor = connection.cursor(dictionary=True)
            try:
                cursor.execute("SELECT COUNT(*) AS total_users FROM users")
                total_users = int((cursor.fetchone() or {}).get("total_users") or 0)

                cursor.execute("SELECT COUNT(*) AS total_admins FROM admin_users")
                total_admins = int((cursor.fetchone() or {}).get("total_admins") or 0)

                cursor.execute("SELECT COUNT(*) AS total_templates FROM action_templates")
                total_templates = int((cursor.fetchone() or {}).get("total_templates") or 0)

                cursor.execute("SET SESSION time_zone = '+08:00'")
                cursor.execute(
                    f"""SELECT COUNT(DISTINCT session_id) AS total_records, AVG(score) AS avg_score
                        FROM ({TRAINING_ROWS_SQL}) timed"""
                )
                record_summary = cursor.fetchone() or {}

                cursor.execute(
                    f"""SELECT COUNT(DISTINCT user_id) AS active_users_today
                        FROM ({TRAINING_ROWS_SQL}) timed WHERE DATE(created_at) = CURDATE()"""
                )
                active_users_today = int((cursor.fetchone() or {}).get("active_users_today") or 0)

                cursor.execute("SELECT COUNT(*) AS new_users_7d FROM users WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)")
                new_users_7d = int((cursor.fetchone() or {}).get("new_users_7d") or 0)

                cursor.execute(
                    f"""
                    SELECT exercise_type, COUNT(DISTINCT session_id) AS total_records, ROUND(AVG(score), 1) AS avg_score
                    FROM ({TRAINING_ROWS_SQL}) timed
                    GROUP BY exercise_type
                    ORDER BY total_records DESC, exercise_type ASC
                    LIMIT 8
                    """
                )
                exercise_distribution = cursor.fetchall()

                cursor.execute(
                    """
                    SELECT login_type, COUNT(*) AS total_users
                    FROM users
                    GROUP BY login_type
                    ORDER BY total_users DESC, login_type ASC
                    """
                )
                login_distribution = cursor.fetchall()

                cursor.execute(
                    f"""
                    SELECT DATE(created_at) AS record_date, COUNT(DISTINCT session_id) AS total_records, ROUND(AVG(score), 1) AS avg_score
                    FROM ({TRAINING_ROWS_SQL}) timed
                    WHERE created_at >= DATE_SUB(CURDATE(), INTERVAL 6 DAY)
                    GROUP BY DATE(created_at)
                    ORDER BY record_date ASC
                    """
                )
                daily_records = cursor.fetchall()

                cursor.execute(
                    """
                    SELECT id, username, login_type, created_at
                    FROM users
                    ORDER BY created_at DESC, id DESC
                    LIMIT 6
                    """
                )
                recent_users = cursor.fetchall()

                cursor.execute(
                    f"""
                    SELECT er.id, er.user_id, u.username, er.exercise_type, er.score, er.count, er.created_at
                    FROM ({TRAINING_ROWS_SQL}) er
                    LEFT JOIN users u ON u.id = er.user_id
                    ORDER BY er.created_at DESC, er.id DESC
                    LIMIT 8
                    """
                )
                recent_records = cursor.fetchall()

                return {
                    "success": True,
                    "overview": {
                        "total_users": total_users,
                        "total_admins": total_admins,
                        "total_templates": total_templates,
                        "total_records": int(record_summary.get("total_records") or 0),
                        "avg_score": round(float(record_summary["avg_score"]), 1) if record_summary.get("avg_score") is not None else None,
                        "active_users_today": active_users_today,
                        "new_users_7d": new_users_7d,
                    },
                    "system": {
                        "api_status": "healthy",
                        "database_status": "connected",
                        "database_pool": "active" if self.db_pool_getter() else "inactive",
                        "active_sessions": len(self.active_sessions),
                        "wechat_login_ready": bool(self.wechat_ready()),
                    },
                    "exercise_distribution": exercise_distribution,
                    "login_distribution": login_distribution,
                    "daily_records": daily_records,
                    "recent_users": recent_users,
                    "recent_records": recent_records,
                }
            except Error as exc:
                print(f"Failed to load admin stats: {exc}")
                return self.json_response(status_code=500, content={"success": False, "message": "Operation failed."})
            finally:
                cursor.close()
                connection.close()
