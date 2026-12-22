from collections import defaultdict
from contextlib import asynccontextmanager
from http.client import HTTPConnection
from http.client import HTTPException as HTTPExceptionFromClient
from typing import Annotated, Any, Dict, Optional
import asyncio
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

# Windows 下 MediaPipe 的原生组件无法读取中文路径中的模型。
# 直接运行项目内的 .venv 时，沿用 start_server.bat 已配置的英文路径环境。
if __name__ == "__main__" and os.name == "nt" and not sys.prefix.isascii():
    venv = os.getenv("VERSIONSPORT_VENV")
    if not venv and os.getenv("LOCALAPPDATA"):
        venv = os.path.join(os.environ["LOCALAPPDATA"], "VersionSport", "venv")
    if venv:
        runtime = Path(venv).resolve()
        python = runtime / "Scripts" / "python.exe"
        model = runtime / "Lib/site-packages/mediapipe/modules/pose_landmark/pose_landmark_cpu.binarypb"
        if str(runtime).isascii() and python.is_file() and model.is_file() and python != Path(sys.executable):
            print(f"Starting VersionSport with {python}", flush=True)
            try:
                sys.exit(subprocess.call([str(python), "-X", "utf8", "-u", str(Path(__file__).resolve()), *sys.argv[1:]]))
            except KeyboardInterrupt:
                sys.exit(130)

import cv2
import mysql.connector
import numpy as np
from dotenv import dotenv_values, load_dotenv
from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.encoders import jsonable_encoder
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware
from mysql.connector import Error

from file_analyzer import FileAnalyzer
from live_scores import confirm_legacy, forget_previous, issue_live, verify_live
from motion_session import MotionSession, record_seconds, trusted
from motion_scoring import WEIGHTS
from admin_support import AdminFeatureSet
from privacy import register_privacy_routes
from privacy import transaction as user_transaction
from sms_recovery import SmsRecovery, ensure_sms_tables, register_sms_routes
from follow_frames import FollowStream
from follow_scores import MAX_RECEIPTS, verify_follow
from body_metrics import ensure_body_metrics, register_body_routes
from slim import register_slim_routes
import coach_local
import coach_zh
from energy import CHINA_TIME, diary_date, ensure_meal_table, read_energy_day, register_energy_routes
from workout_records import (
    PLAN_COMPLETION_FEEDBACK_PREFIX, RECORD_FIELDS, is_plan_entry, is_timed_training,
    session_key, training_score,
)

BASE_DIR = Path(__file__).resolve().parent
# 保留启动进程显式传入的设置。本机开发时允许单独更新 .env 里的微信配置。
_WECHAT_ENV = {k: os.environ[k] for k in ("WECHAT_APP_ID", "WECHAT_APP_SECRET") if k in os.environ}
load_dotenv(BASE_DIR / ".env")


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        return default


def _env_csv(name: str, default: str = "") -> list[str]:
    raw = str(os.getenv(name, default) or "").strip()
    if not raw:
        return []
    return [item.strip() for item in raw.split(",") if item.strip()]


DB_CONFIG = {
    "host": os.getenv("DB_HOST", "localhost").strip() or "localhost",
    "port": _env_int("DB_PORT", 3306),
    "user": os.getenv("DB_USER", "root").strip() or "root",
    "password": os.getenv("DB_PASSWORD", "root"),
    "database": os.getenv("DB_NAME", "versionsport_db").strip() or "versionsport_db",
    "pool_name": os.getenv("DB_POOL_NAME", "versionsport_pool").strip() or "versionsport_pool",
    "pool_size": _env_int("DB_POOL_SIZE", 5),
    "pool_reset_session": True,
    "autocommit": False,
    "charset": os.getenv("DB_CHARSET", "utf8mb4").strip() or "utf8mb4",
}
# 在中文路径的 Windows 环境中，Connector 的 C 扩展可能在连接时抛出 RuntimeError。
if os.name == "nt" and not mysql.connector.__file__.isascii():
    DB_CONFIG["use_pure"] = True

MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_VIDEO_BYTES = 50 * 1024 * 1024
MAX_VIDEO_DURATION_SECONDS = 30
ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png"}
ALLOWED_VIDEO_EXTENSIONS = {".mp4", ".mov", ".avi", ".mkv"}
ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".aac", ".m4a", ".wav"}
ALLOWED_IMAGE_MIME_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "application/octet-stream",
}
ALLOWED_VIDEO_MIME_TYPES = {
    "video/mp4",
    "video/mov",
    "video/avi",
    "video/x-matroska",
    "video/quicktime",
    "application/octet-stream",
}
PHONE_PATTERN = re.compile(r"^1\d{10}$")

AI_API_BASE_URL = os.getenv(
    "AI_API_BASE_URL",
    "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
).strip()
AI_API_KEY = os.getenv("AI_API_KEY", "").strip()
AI_MODEL = os.getenv("AI_MODEL", "qwen-turbo")
WECHAT_ACCESS_TOKEN_CACHE = {"value": "", "expires_at": datetime.min}
WECHAT_CONFIG_ERROR_MESSAGE = "微信登录尚未配置，请使用账号密码登录"
APP_HOST = os.getenv("HOST", "127.0.0.1").strip() or "127.0.0.1"
APP_PORT = _env_int("PORT", 8001)
ALLOWED_ORIGINS = _env_csv("ALLOWED_ORIGINS", "*")
ALLOWED_ORIGIN_REGEX = os.getenv("ALLOWED_ORIGIN_REGEX", "").strip()
TRUSTED_HOSTS = _env_csv("TRUSTED_HOSTS", "*")

EXERCISE_INFO = {
    "squat": {
        "name": "squat",
        "description": "深蹲是基础下肢力量训练，主要训练膝髋协调与深度控制。",
        "key_points": ["knee angle", "hip angle", "symmetry"],
        "target_angles": {"knee": 95, "hip": 100},
        "scoring_weights": WEIGHTS["squat"],
    },
    "pushup": {
        "name": "pushup",
        "description": "俯卧撑是上肢推力训练，重点在于肘关节角度、躯干对齐与核心稳定。",
        "key_points": ["elbow angle", "body line", "symmetry"],
        "target_angles": {"elbow": 90, "body_line": 180},
        "scoring_weights": WEIGHTS["pushup"],
    },
    "plank": {
        "name": "plank",
        "description": "平板支撑是核心等长支撑训练，需保持头肩髋踝在一条直线上。",
        "key_points": ["body line", "hip height", "symmetry"],
        "target_angles": {"body": 180},
        "scoring_weights": WEIGHTS["plank"],
    },
    "lunge": {
        "name": "lunge",
        "description": "弓步蹲是单腿下肢训练，强调前后腿稳定和躯干控制。",
        "key_points": ["front knee", "back leg", "torso alignment"],
        "target_angles": {"front_knee": 95, "back_knee": 110, "torso": 180},
        "scoring_weights": WEIGHTS["lunge"],
    },
    "jumping_jack": {
        "name": "jumping_jack",
        "description": "开合跳是全身协调性训练，注重节奏、同步性和落地缓冲。",
        "key_points": ["arm opening", "leg opening", "rhythm"],
        "target_angles": {"arms": 170, "leg_ratio": 2.2},
        "scoring_weights": WEIGHTS["jumping_jack"],
    },
    "shoulder_press": {
        "name": "shoulder_press",
        "description": "肩上推举是垂直推力训练，关注肩部发力轨迹与躯干稳定。",
        "key_points": ["elbow extension", "shoulder drive", "symmetry"],
        "target_angles": {"elbow": 170, "shoulder": 160},
        "scoring_weights": WEIGHTS["shoulder_press"],
    },
    "bicep_curl": {
        "name": "bicep_curl",
        "description": "二头弯举是肘屈孤立训练，核心在于上臂稳定和离心控制。",
        "key_points": ["elbow flexion", "upper-arm stability", "symmetry"],
        "target_angles": {"elbow": 60, "upper_arm": 20},
        "scoring_weights": WEIGHTS["bicep_curl"],
    },
}

EXERCISE_LABELS = {
    "squat": "深蹲",
    "pushup": "俯卧撑",
    "plank": "平板支撑",
    "lunge": "弓步蹲",
    "jumping_jack": "开合跳",
    "shoulder_press": "肩上推举",
    "bicep_curl": "二头弯举",
}


ANALYZER_FACTORIES = FileAnalyzer.analyzer_factories


def create_exercise_analyzer(exercise_type: str):
    factory = ANALYZER_FACTORIES.get(exercise_type)
    return factory() if factory else None


db_pool = None
file_analyzer = FileAnalyzer()
active_sessions: Dict[tuple[int, str], Dict[str, Any]] = {}

UPLOAD_DIR = BASE_DIR / 'uploads'
AVATAR_DIR = UPLOAD_DIR / 'avatars'
COACH_APPLICATION_DIR = UPLOAD_DIR / 'coach_applications'
PROFILE_GENDERS = {"\u7537", "\u5973", "\u5176\u4ed6", "\u4fdd\u5bc6"}

def ensure_portable_database() -> None:
    """Start the existing Windows development database before schema setup."""
    if os.name != "nt" or DB_CONFIG["host"] != "127.0.0.1" or DB_CONFIG["port"] != 33307:
        return
    local_dir = os.getenv("LOCALAPPDATA")
    if not local_dir:
        return
    runtime = Path(local_dir) / "VersionSport" / "mariadb-runtime"
    executable = runtime / "bin" / "mysqld.exe"
    data = runtime / "data"
    if not executable.is_file() or not (data / "mysql").is_dir():
        return

    # Authenticate with a single connection before creating the application pool.
    settings = {key: value for key, value in DB_CONFIG.items() if not key.startswith("pool_")}
    log_file = runtime.parent / "mariadb.log"
    process = None
    deadline = time.monotonic() + 30
    while True:
        try:
            connection = mysql.connector.connect(**settings, connection_timeout=2)
            connection.close()
            return
        except Error as exc:
            if exc.errno not in (2002, 2003):
                raise
            if process is None:
                print("Starting local MariaDB on 127.0.0.1:33307...")
                process = subprocess.Popen(
                    [str(executable), "--no-defaults", f"--basedir={runtime}", f"--datadir={data}",
                     "--bind-address=127.0.0.1", "--port=33307", f"--log-error={log_file}"],
                    cwd=runtime,
                    creationflags=subprocess.CREATE_NO_WINDOW,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
            if process.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError(f"Local MariaDB did not start. Check {log_file}") from exc
            time.sleep(0.3)


def initialize_db_pool() -> bool:
    global db_pool
    try:
        if db_pool is None:
            db_pool = mysql.connector.pooling.MySQLConnectionPool(**DB_CONFIG)
            print("Database pool initialized")
        return True
    except Error as e:
        print(f"Failed to initialize db pool: {e}")
        return False


def close_db_pool() -> None:
    global db_pool
    if not db_pool:
        return

    if hasattr(db_pool, "_remove_connections"):
        try:
            db_pool._remove_connections()
        except Exception as e:
            print(f"Error while cleaning db pool: {e}")
    db_pool = None


def get_db_connection():
    try:
        if db_pool:
            return db_pool.get_connection()
        return mysql.connector.connect(**DB_CONFIG)
    except Error as e:
        print(f"Database connection error: {e}")
        return None


def check_db_connection() -> bool:
    try:
        if db_pool is None and not initialize_db_pool():
            return False

        conn = get_db_connection()
        if not conn:
            close_db_pool()
            return initialize_db_pool()

        ok = conn.is_connected()
        conn.close()
        if ok:
            return True

        close_db_pool()
        return initialize_db_pool()
    except Exception as e:
        print(f"Database check failed: {e}")
        close_db_pool()
        return initialize_db_pool()


def _json_response(status_code: int = 200, content: Any = None) -> JSONResponse:
    return JSONResponse(status_code=status_code, content=jsonable_encoder(content))


APP_SESSION_TTL_HOURS = max(1, _env_int('APP_SESSION_TTL_HOURS', 168))
app_bearer = HTTPBearer(auto_error=False)


def ensure_app_session_table() -> bool:
    connection = get_db_connection()
    if not connection:
        return False
    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                CREATE TABLE IF NOT EXISTS app_sessions (
                    token_hash BINARY(32) PRIMARY KEY,
                    user_id INT NOT NULL,
                    expires_at DATETIME NOT NULL,
                    INDEX (expires_at),
                    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
                ) ENGINE=InnoDB
            """)
            _ensure_column(cursor, 'exercise_records', 'client_record_key', 'VARCHAR(100) DEFAULT NULL')
            _ensure_column(cursor, 'exercise_records', 'record_source', 'VARCHAR(16) DEFAULT NULL')
            _ensure_column(cursor, 'exercise_records', 'plan_id', 'INT DEFAULT NULL')
            _ensure_column(cursor, 'exercise_records', 'weight_kg_snapshot', 'DECIMAL(5,1) DEFAULT NULL')
            # Preserve the original column's type and existing values on older databases.
            cursor.execute("SHOW COLUMNS FROM exercise_records WHERE Field = 'score'")
            score_column = cursor.fetchone()
            if score_column and score_column[2] == 'NO':
                cursor.execute(f"ALTER TABLE exercise_records MODIFY COLUMN score {score_column[1]} NULL DEFAULT NULL")
            _ensure_index(cursor, 'exercise_records', 'uk_exercise_client_record',
                          'ALTER TABLE exercise_records ADD UNIQUE KEY uk_exercise_client_record (user_id, client_record_key)')
        connection.commit()
        return True
    except Error as exc:
        print(f'Failed to initialize app sessions: {exc}')
        return False
    finally:
        connection.close()


def _app_session_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode('utf-8')).digest()


def _insert_app_session(cursor, user_id: int) -> Dict[str, Any]:
    token = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(hours=APP_SESSION_TTL_HOURS)
    cursor.execute(
        'INSERT INTO app_sessions (token_hash, user_id, expires_at) VALUES (%s, %s, %s)',
        (_app_session_digest(token), user_id, expires_at.replace(tzinfo=None)),
    )
    cursor.execute('DELETE FROM app_sessions WHERE expires_at <= UTC_TIMESTAMP() LIMIT 100')
    return {'token': token, 'user_id': user_id, 'expires_at': expires_at.isoformat()}


def _create_app_session(user_id: int) -> Dict[str, Any]:
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=503, detail='登录服务暂不可用，请稍后重试')
    try:
        with connection.cursor() as cursor:
            session = _insert_app_session(cursor, user_id)
        connection.commit()
        return session
    except Error as exc:
        print(f'Failed to create app session: {exc}')
        connection.rollback()
        raise HTTPException(status_code=503, detail='登录服务暂不可用，请稍后重试') from exc
    finally:
        connection.close()


def _get_app_session(token: str) -> Optional[Dict[str, Any]]:
    if not re.fullmatch(r'[A-Za-z0-9_-]{43}', token):
        return None
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=503, detail='登录服务暂不可用，请稍后重试')
    try:
        with connection.cursor(dictionary=True) as cursor:
            cursor.execute(
                '''SELECT s.user_id, s.expires_at, u.role FROM app_sessions s
                   JOIN users u ON u.id = s.user_id
                   WHERE s.token_hash = %s AND s.expires_at > UTC_TIMESTAMP()''',
                (_app_session_digest(token),),
            )
            return cursor.fetchone()
    except Error as exc:
        print(f'Failed to validate app session: {exc}')
        raise HTTPException(status_code=503, detail='登录服务暂不可用，请稍后重试') from exc
    finally:
        connection.close()


def require_app_session(credentials: Optional[HTTPAuthorizationCredentials] = Depends(app_bearer)) -> Dict[str, Any]:
    session = _get_app_session(credentials.credentials) if credentials else None
    if not session:
        raise HTTPException(status_code=401, detail='请登录后继续', headers={'WWW-Authenticate': 'Bearer'})
    return session


def require_app_user(session: Dict[str, Any] = Depends(require_app_session)) -> int:
    return session['user_id']


def require_app_admin(session: Dict[str, Any] = Depends(require_app_session)) -> int:
    if session['role'] != 'admin':
        raise HTTPException(status_code=403, detail='需要管理员权限')
    return session['user_id']


CHAT_MEDIA_DIR = UPLOAD_DIR / 'coach_media'
MEDIA_SIGNING_KEY = os.getenv('MEDIA_SIGNING_KEY', '').encode('utf-8') or secrets.token_bytes(32)
FOLLOW_SIGNING_KEY = hmac.digest(MEDIA_SIGNING_KEY, b'versionsport:camera-scores:v1', 'sha256')
LIVE_SIGNING_KEY = hmac.digest(MEDIA_SIGNING_KEY, b'versionsport:live-scores:v1', 'sha256')
MEDIA_URL_PREFIX = '/static/uploads/'


def _owned_media_path(value: str, owner_prefix: str) -> str:
    path = value.partition('?')[0]
    if not path.startswith(owner_prefix):
        return ''
    filename = path[len(owner_prefix):]
    if not re.fullmatch(r'[a-f0-9]{32}\.[a-z0-9]{2,5}', filename):
        return ''
    return path


def _media_signature(path: str, expiry: int) -> str:
    return hmac.new(MEDIA_SIGNING_KEY, f'{path}|{expiry}'.encode('utf-8'), hashlib.sha256).hexdigest()


def _signed_media_url(path: str) -> str:
    if not path:
        return ''
    expiry = int((datetime.now(timezone.utc) + timedelta(hours=1)).timestamp())
    return f'{path}?expires={expiry}&signature={_media_signature(path, expiry)}'


USER_ROLES = {'normal', 'vip', 'coach', 'admin'}
ADMIN_ASSIGNABLE_ROLES = {'normal', 'vip', 'coach'}
COACH_STATUS_VALUES = {'idle', 'busy'}
CHAT_MESSAGE_TYPES = {'text', 'image', 'video', 'audio', 'system', 'live_request', 'plan'}
COACH_APPLICATION_STATUSES = {'pending', 'approved', 'rejected'}
AI_FREE_LIMIT = 3
CHECKIN_COIN_REWARD = 5
VIP_OPEN_COST = _env_int("VIP_OPEN_COST", 100)
COACH_PLAN_REWARD_COINS = _env_int("COACH_PLAN_REWARD_COINS", 10)
MAX_TRAINING_PLAN_ITEMS = 20
MAX_TRAINING_PLAN_SETS = 8
VIP_BENEFITS = (
    {
        "title": "个性化减脂计划",
        "description": "按训练目标、基础、可用时间和跳跃偏好安排未来七天，避开已有计划。",
    },
    {
        "title": "每周减脂报告",
        "description": "回顾运动、计划完成情况、记餐和体重腰围变化，可切换历史周。",
    },
    {
        "title": "无限次教练提问",
        "description": "对话次数不受限制，想问多少问多少。",
    },
    {
        "title": "专属教练绑定",
        "description": "锁定一位真人教练，一对一给你定制训练。",
    },
    {
        "title": "图片视频详细分析",
        "description": "拍动作发教练，逐帧纠错不放过一个细节。",
    },
    {
        "title": "实时动作指导",
        "description": "练的时候随时找教练看，当场纠正不跑偏。",
    },
)

def ensure_upload_dirs() -> bool:
    try:
        UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
        AVATAR_DIR.mkdir(parents=True, exist_ok=True)
        CHAT_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
        COACH_APPLICATION_DIR.mkdir(parents=True, exist_ok=True)
        return True
    except OSError as exc:
        print(f"Failed to ensure upload dirs: {exc}")
        return False


def _hash_password(password: Any) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac('sha256', str(password or '').encode('utf-8'), salt, 600_000)
    return f'pbkdf2_sha256${salt.hex()}${digest.hex()}'


def _verify_password(password: Any, stored_password: Any) -> Dict[str, Any]:
    raw_password = str(password or '')
    stored_value = str(stored_password or '')
    if not raw_password or not stored_value:
        return {'success': False, 'needs_upgrade': False}

    password_bytes = raw_password.encode('utf-8')
    if stored_value.startswith('pbkdf2_sha256$'):
        try:
            _, salt, digest = stored_value.split('$')
            actual = hashlib.pbkdf2_hmac('sha256', password_bytes, bytes.fromhex(salt), 600_000)
            return {'success': hmac.compare_digest(actual, bytes.fromhex(digest)), 'needs_upgrade': False}
        except ValueError:
            return {'success': False, 'needs_upgrade': False}

    if re.fullmatch(r'[0-9a-f]{64}', stored_value):
        matches = hmac.compare_digest(hashlib.sha256(password_bytes).hexdigest(), stored_value)
    else:
        matches = hmac.compare_digest(password_bytes, stored_value.encode('utf-8'))
    return {'success': matches, 'needs_upgrade': matches}


def _sanitize_username(value: Any) -> str:
    text = str(value or '').strip()
    text = re.sub(r'\s+', ' ', text)
    text = re.sub(r'[^0-9A-Za-z_\-\u4e00-\u9fff ]+', '', text)
    return text[:30].strip()


def _normalize_phone(value: Any) -> str:
    digits = re.sub(r'\D+', '', str(value or ''))
    return digits if PHONE_PATTERN.fullmatch(digits) else ''


def _normalize_wechat_openid(value: Any) -> str:
    text = str(value or '').strip()
    return re.sub(r'\s+', '', text)[:100]

def _normalize_gender(value: Any) -> Optional[str]:
    text = str(value or '').strip()
    return text if text in PROFILE_GENDERS else None


def _normalize_role(value: Any) -> Optional[str]:
    text = str(value or '').strip().lower()
    return text if text in USER_ROLES else None


def _normalize_coach_status(value: Any) -> str:
    text = str(value or '').strip().lower()
    return text if text in COACH_STATUS_VALUES else 'idle'


def _normalize_int(value: Any, minimum: Optional[int] = None, maximum: Optional[int] = None) -> Optional[int]:
    if value in (None, ''):
        return None
    try:
        numeric = int(value)
    except (TypeError, ValueError):
        return None
    if minimum is not None and numeric < minimum:
        return None
    if maximum is not None and numeric > maximum:
        return None
    return numeric


def _normalize_float(value: Any, minimum: Optional[float] = None, maximum: Optional[float] = None) -> Optional[float]:
    if value in (None, ''):
        return None
    try:
        numeric = round(float(value), 1)
    except (TypeError, ValueError):
        return None
    if minimum is not None and numeric < minimum:
        return None
    if maximum is not None and numeric > maximum:
        return None
    return numeric


def _build_local_email(namespace: str, seed: str) -> str:
    normalized_namespace = re.sub(r'[^a-z0-9]+', '_', str(namespace or 'user').lower()).strip('_') or 'user'
    normalized_seed = re.sub(r'[^a-z0-9]+', '_', str(seed or 'account').lower()).strip('_') or uuid.uuid4().hex[:8]
    return f'{normalized_namespace}_{normalized_seed}@versionsport.local'


def _resolve_register_password(payload: Dict[str, Any]) -> Dict[str, Any]:
    password = str(payload.get('password') or '').strip()
    if password and len(password) < 6:
        return {'success': False, 'message': 'Password must be at least 6 characters'}
    resolved = password or secrets.token_urlsafe(32)
    return {'success': True, 'password_hash': _hash_password(resolved)}


def _build_profile_updates(payload: Dict[str, Any]) -> Dict[str, Any]:
    updates: Dict[str, Any] = {}
    if 'gender' in payload:
        updates['gender'] = _normalize_gender(payload.get('gender'))
    if 'height_cm' in payload:
        updates['height_cm'] = _normalize_int(payload.get('height_cm'), 100, 250)
    if 'weight_kg' in payload:
        updates['weight_kg'] = _normalize_float(payload.get('weight_kg'), 20, 300)
    if 'age' in payload:
        updates['age'] = _normalize_int(payload.get('age'), 5, 120)
    if 'expertise' in payload:
        expertise = str(payload.get('expertise') or '').strip()
        updates['expertise'] = expertise[:200] if expertise else None
    return updates


def _serialize_datetime(value: Any) -> Optional[str]:
    if hasattr(value, 'isoformat'):
        return value.isoformat()
    text = str(value or '').strip()
    return text or None


def _role_name(role: str) -> str:
    return {
        'admin': '管理员',
        'coach': '教练',
        'vip': 'VIP会员',
        'normal': '普通用户',
    }.get(role, '普通用户')



def _identity_badge_text(role: str) -> str:
    if role == 'coach':
        return '教练'
    if role == 'admin':
        return '管理员'
    if role == 'vip':
        return 'VIP'
    return '用户'



def _identity_badge_style(role: str) -> str:
    return {
        'admin': 'admin',
        'coach': 'coach',
        'vip': 'vip',
        'normal': 'normal',
    }.get(role, 'normal')

def _resolve_ai_remaining(role: str, ai_ask_count: int) -> int:
    if role in {'vip', 'coach', 'admin'}:
        return -1
    return max(0, AI_FREE_LIMIT - ai_ask_count)


def _resolve_checkin_reward(role: str) -> int:
    return CHECKIN_COIN_REWARD if role in {'normal', 'vip'} else 0


def _build_vip_benefits() -> list[Dict[str, str]]:
    return [dict(item) for item in VIP_BENEFITS]


def _serialize_user_row(row: Dict[str, Any], coach_busy: Optional[bool] = None) -> Dict[str, Any]:
    if not row:
        return {}

    role = _normalize_role(row.get('role')) or 'normal'
    ai_ask_count = int(row.get('ai_ask_count') or 0)
    coach_status = _normalize_coach_status(row.get('coach_status'))
    coin_balance = max(0, int(row.get('coin_balance') or 0))
    if role == 'coach' and coach_busy is not None:
        coach_status = 'busy' if coach_busy else 'idle'

    return {
        'id': int(row.get('user_id') or row.get('id') or 0),
        'username': row.get('username') or '',
        'email': row.get('email') or '',
        'avatar_url': row.get('avatar_url') or '',
        'phone': row.get('phone') or '',
        'phone_verified': bool(row.get('phone') and row.get('phone_verified_at')),
        'gender': row.get('gender') or '',
        'height_cm': int(row.get('height_cm') or 0) or None,
        'weight_kg': float(row.get('weight_kg') or 0) or None,
        'age': int(row.get('age') or 0) or None,
        'login_type': row.get('login_type') or 'account',
        'role': role,
        'role_name': _role_name(role),
        'identity_badge_text': _identity_badge_text(role),
        'identity_badge_style': _identity_badge_style(role),
        'ai_ask_count': ai_ask_count,
        'ai_ask_limit': -1 if role in {'vip', 'coach', 'admin'} else AI_FREE_LIMIT,
        'ai_remaining': _resolve_ai_remaining(role, ai_ask_count),
        'ai_cloud_enabled': bool(AI_API_KEY and AI_API_BASE_URL),
        'ai_unlimited': role in {'vip', 'coach', 'admin'},
        'coin_balance': coin_balance,
        'show_coin_balance': role in {'normal', 'vip'},
        'vip_active': role == 'vip',
        'vip_open_cost': VIP_OPEN_COST,
        'can_activate_vip': role == 'normal' and coin_balance >= VIP_OPEN_COST,
        'is_admin': role == 'admin',
        'vip_opened_at': _serialize_datetime(row.get('vip_opened_at')),
        'checkin_coin_reward': _resolve_checkin_reward(role),
        'expertise': row.get('expertise') or '',
        'coach_status': coach_status,
        'coach_status_text': '忙碌' if coach_status == 'busy' else '可接收学员',
        'created_at': _serialize_datetime(row.get('created_at')),
        'updated_at': _serialize_datetime(row.get('updated_at')),
    }


def _ensure_column(cursor, table: str, column: str, definition_sql: str) -> None:
    cursor.execute(f"SHOW COLUMNS FROM {table} LIKE %s", (column,))
    if not cursor.fetchone():
        cursor.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition_sql}")


def _ensure_index(cursor, table: str, key_name: str, ddl_sql: str) -> None:
    cursor.execute(f"SHOW INDEX FROM {table} WHERE Key_name = %s", (key_name,))
    if not cursor.fetchall():
        cursor.execute(ddl_sql)


def ensure_user_profile_columns() -> bool:
    ensure_upload_dirs()
    if not check_db_connection():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor(dictionary=True)
    try:
        _ensure_column(cursor, 'users', 'phone', "VARCHAR(20) NULL")
        _ensure_column(cursor, 'users', 'phone_verified_at', "DATETIME(6) NULL")
        _ensure_column(cursor, 'users', 'gender', "VARCHAR(10) NULL")
        _ensure_column(cursor, 'users', 'height_cm', 'INT NULL')
        _ensure_column(cursor, 'users', 'weight_kg', 'DECIMAL(5,1) NULL')
        _ensure_column(cursor, 'users', 'age', 'INT NULL')
        _ensure_column(cursor, 'users', 'login_type', "VARCHAR(20) NOT NULL DEFAULT 'account'")
        _ensure_column(cursor, 'users', 'wechat_openid', 'VARCHAR(100) NULL')
        _ensure_column(cursor, 'users', 'role', "VARCHAR(20) NOT NULL DEFAULT 'normal'")
        _ensure_column(cursor, 'users', 'ai_ask_count', 'INT NOT NULL DEFAULT 0')
        _ensure_column(cursor, 'users', 'coin_balance', 'INT NOT NULL DEFAULT 0')
        _ensure_column(cursor, 'users', 'expertise', 'VARCHAR(255) NULL')
        _ensure_column(cursor, 'users', 'coach_status', "VARCHAR(20) NOT NULL DEFAULT 'idle'")
        _ensure_column(cursor, 'users', 'vip_opened_at', 'DATETIME NULL')
        _ensure_index(cursor, 'users', 'uk_users_phone', 'ALTER TABLE users ADD UNIQUE KEY uk_users_phone (phone)')
        _ensure_index(cursor, 'users', 'uk_users_wechat_openid', 'ALTER TABLE users ADD UNIQUE KEY uk_users_wechat_openid (wechat_openid)')
        cursor.execute("UPDATE users SET role = 'normal' WHERE role IS NULL OR role = '' OR role NOT IN ('normal', 'vip', 'coach', 'admin')")
        cursor.execute("UPDATE users SET ai_ask_count = 0 WHERE ai_ask_count IS NULL")
        cursor.execute("UPDATE users SET coin_balance = 0 WHERE coin_balance IS NULL")
        cursor.execute("UPDATE users SET coach_status = 'idle' WHERE coach_status IS NULL OR coach_status = ''")
        connection.commit()
        return True
    except Error as exc:
        print(f"Failed to ensure user profile columns: {exc}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()


def ensure_coach_feature_tables() -> bool:
    if not check_db_connection():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor()
    try:
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS coach_binding_requests (
                id INT AUTO_INCREMENT PRIMARY KEY,
                student_id INT NOT NULL,
                coach_id INT NOT NULL,
                status VARCHAR(20) NOT NULL DEFAULT 'pending',
                request_note VARCHAR(255) DEFAULT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_cbr_student_status (student_id, status),
                INDEX idx_cbr_coach_status (coach_id, status),
                CONSTRAINT fk_cbr_student FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_cbr_coach FOREIGN KEY (coach_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS coach_bindings (
                id INT AUTO_INCREMENT PRIMARY KEY,
                student_id INT NOT NULL,
                coach_id INT NOT NULL,
                status VARCHAR(20) NOT NULL DEFAULT 'active',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                accepted_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
                ended_at TIMESTAMP NULL DEFAULT NULL,
                INDEX idx_cb_student_status (student_id, status),
                INDEX idx_cb_coach_status (coach_id, status),
                CONSTRAINT fk_cb_student FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_cb_coach FOREIGN KEY (coach_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS coach_chat_messages (
                id INT AUTO_INCREMENT PRIMARY KEY,
                student_id INT NOT NULL,
                coach_id INT NOT NULL,
                sender_id INT NOT NULL,
                receiver_id INT NOT NULL,
                message_type VARCHAR(20) NOT NULL DEFAULT 'text',
                content TEXT,
                media_url VARCHAR(255) DEFAULT NULL,
                metadata_json TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_ccm_room_time (student_id, coach_id, created_at),
                CONSTRAINT fk_ccm_student FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_ccm_coach FOREIGN KEY (coach_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_ccm_sender FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_ccm_receiver FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS coach_live_sessions (
                id INT AUTO_INCREMENT PRIMARY KEY,
                student_id INT NOT NULL,
                coach_id INT NOT NULL,
                created_by INT NOT NULL,
                mode VARCHAR(30) NOT NULL DEFAULT 'one_way_video',
                status VARCHAR(20) NOT NULL DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_cls_room_status (student_id, coach_id, status),
                CONSTRAINT fk_cls_student FOREIGN KEY (student_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_cls_coach FOREIGN KEY (coach_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_cls_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        connection.commit()
        return True
    except Error as exc:
        print(f"Failed to ensure coach feature tables: {exc}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()


def ensure_training_plan_tables() -> bool:
    if not ensure_coach_feature_tables():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor()
    try:
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS training_plan_templates (
                id INT AUTO_INCREMENT PRIMARY KEY,
                owner_user_id INT NOT NULL,
                title VARCHAR(120) NOT NULL,
                note VARCHAR(255) DEFAULT NULL,
                items_json LONGTEXT NOT NULL,
                total_duration_seconds INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_tpt_owner_time (owner_user_id, updated_at),
                CONSTRAINT fk_tpt_owner FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS training_plan_favorites (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                template_id INT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE KEY uk_tpf_user_template (user_id, template_id),
                INDEX idx_tpf_user_time (user_id, created_at),
                CONSTRAINT fk_tpf_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_tpf_template FOREIGN KEY (template_id) REFERENCES training_plan_templates(id) ON DELETE CASCADE
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS training_plans (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                coach_id INT DEFAULT NULL,
                template_id INT DEFAULT NULL,
                title VARCHAR(120) NOT NULL,
                note VARCHAR(255) DEFAULT NULL,
                plan_date DATE NOT NULL,
                status VARCHAR(20) NOT NULL DEFAULT 'pending',
                source_type VARCHAR(20) NOT NULL DEFAULT 'self',
                reward_coins INT NOT NULL DEFAULT 0,
                reward_granted TINYINT(1) NOT NULL DEFAULT 0,
                completed_at DATETIME DEFAULT NULL,
                total_duration_seconds INT NOT NULL DEFAULT 0,
                items_json LONGTEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                INDEX idx_tp_user_status_date (user_id, status, plan_date),
                INDEX idx_tp_coach_user (coach_id, user_id),
                CONSTRAINT fk_tp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_tp_coach FOREIGN KEY (coach_id) REFERENCES users(id) ON DELETE SET NULL,
                CONSTRAINT fk_tp_template FOREIGN KEY (template_id) REFERENCES training_plan_templates(id) ON DELETE SET NULL
            )
            """
        )
        _ensure_column(cursor, 'training_plan_templates', 'total_duration_seconds', 'INT NOT NULL DEFAULT 0')
        _ensure_column(cursor, 'training_plans', 'reward_coins', 'INT NOT NULL DEFAULT 0')
        _ensure_column(cursor, 'training_plans', 'reward_granted', 'TINYINT(1) NOT NULL DEFAULT 0')
        _ensure_column(cursor, 'training_plans', 'total_duration_seconds', 'INT NOT NULL DEFAULT 0')
        cursor.execute("UPDATE training_plan_templates SET total_duration_seconds = 0 WHERE total_duration_seconds IS NULL")
        cursor.execute("UPDATE training_plans SET reward_coins = 0 WHERE reward_coins IS NULL")
        cursor.execute("UPDATE training_plans SET reward_granted = 0 WHERE reward_granted IS NULL")
        cursor.execute("UPDATE training_plans SET total_duration_seconds = 0 WHERE total_duration_seconds IS NULL")
        connection.commit()
        return True
    except Error as exc:
        print(f"Failed to ensure training plan tables: {exc}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()


def _sanitize_training_plan_title(value: Any) -> str:
    title = str(value or '').strip()
    title = re.sub(r'\s+', ' ', title)
    return title[:120] or '我的训练计划'


def _normalize_training_plan_note(value: Any) -> str:
    return str(value or '').strip()[:255]


def _coerce_training_plan_date(value: Any) -> str:
    raw = str(value or '').strip()
    if not raw:
        return diary_date(None).isoformat()
    try:
        return datetime.fromisoformat(raw[:10]).date().isoformat()
    except ValueError:
        return diary_date(None).isoformat()


def _load_json_array(raw_value: Any) -> list[Any]:
    if isinstance(raw_value, list):
        return raw_value
    if isinstance(raw_value, dict):
        return [raw_value]
    try:
        parsed = json.loads(raw_value or '[]')
    except (TypeError, ValueError):
        parsed = []
    return parsed if isinstance(parsed, list) else []


def _coerce_plan_duration_seconds(value: Any) -> int:
    try:
        numeric = int(round(float(value or 0)))
    except (TypeError, ValueError):
        numeric = 0
    return max(0, min(12 * 60 * 60, numeric))


def _normalize_training_plan_items(items: Any) -> list[Dict[str, Any]]:
    normalized_items: list[Dict[str, Any]] = []
    raw_items = items if isinstance(items, list) else []
    for item in raw_items[:MAX_TRAINING_PLAN_ITEMS]:
        if not isinstance(item, dict):
            continue
        exercise_type = str(item.get('exercise_type') or '').strip()
        if exercise_type not in EXERCISE_INFO:
            continue

        normalized_sets = []
        raw_sets = item.get('sets') if isinstance(item.get('sets'), list) else []
        if not raw_sets:
            raw_sets = [{'duration_seconds': item.get('duration_seconds') or 0}]

        for index, set_item in enumerate(raw_sets[:MAX_TRAINING_PLAN_SETS]):
            if not isinstance(set_item, dict):
                set_item = {'duration_seconds': set_item}
            duration_seconds = _coerce_plan_duration_seconds(set_item.get('duration_seconds'))
            if duration_seconds <= 0:
                continue
            normalized_sets.append({
                'index': index + 1,
                'duration_seconds': duration_seconds,
            })

        if not normalized_sets:
            continue

        total_duration_seconds = sum(int(plan_set.get('duration_seconds') or 0) for plan_set in normalized_sets)
        normalized_items.append({
            'exercise_type': exercise_type,
            'exercise_name': EXERCISE_LABELS.get(exercise_type) or exercise_type,
            'note': str(item.get('note') or '').strip()[:120],
            'sets': normalized_sets,
            'set_count': len(normalized_sets),
            'total_duration_seconds': total_duration_seconds,
        })
    return normalized_items


def _build_training_plan_metadata(items: list[Dict[str, Any]]) -> Dict[str, Any]:
    total_duration_seconds = sum(int(item.get('total_duration_seconds') or 0) for item in items)
    preview_items = []
    for item in items[:4]:
        preview_items.append({
            'exercise_type': item.get('exercise_type') or '',
            'exercise_name': item.get('exercise_name') or EXERCISE_LABELS.get(item.get('exercise_type') or '', item.get('exercise_type') or ''),
            'set_count': int(item.get('set_count') or len(item.get('sets') or [])),
            'total_duration_seconds': int(item.get('total_duration_seconds') or 0),
        })
    return {
        'item_count': len(items),
        'total_duration_seconds': total_duration_seconds,
        'preview_items': preview_items,
    }


def _serialize_training_plan_row(row: Dict[str, Any]) -> Dict[str, Any]:
    items = _normalize_training_plan_items(_load_json_array(row.get('items_json')))
    metadata = _build_training_plan_metadata(items)
    return {
        'id': int(row.get('id') or 0),
        'user_id': int(row.get('user_id') or 0),
        'coach_id': int(row.get('coach_id') or 0) if row.get('coach_id') is not None else None,
        'template_id': int(row.get('template_id') or 0) if row.get('template_id') is not None else None,
        'title': row.get('title') or '未命名训练',
        'note': row.get('note') or '',
        'plan_date': str(row.get('plan_date') or ''),
        'status': row.get('status') or 'pending',
        'source_type': row.get('source_type') or 'self',
        'reward_coins': int(row.get('reward_coins') or 0),
        'reward_granted': bool(row.get('reward_granted')),
        'completed_at': _serialize_datetime(row.get('completed_at')),
        'total_duration_seconds': int(row.get('total_duration_seconds') or metadata.get('total_duration_seconds') or 0),
        'item_count': int(metadata.get('item_count') or len(items)),
        'items': items,
        'preview_items': metadata.get('preview_items') or [],
        'coach_name': row.get('coach_name') or '',
        'coach_avatar_url': row.get('coach_avatar_url') or '',
        'student_name': row.get('student_name') or '',
        'student_avatar_url': row.get('student_avatar_url') or '',
        'created_at': _serialize_datetime(row.get('created_at')),
        'updated_at': _serialize_datetime(row.get('updated_at')),
    }


def _china_now() -> datetime:
    """Naive wall time matching a MySQL session in the diary's time zone."""
    return datetime.now(CHINA_TIME).replace(tzinfo=None)


def _plan_candidates(cursor, user_id: int, day, *, lock=False) -> list[Dict[str, Any]]:
    cursor.execute("SET SESSION time_zone = '+08:00'")
    cursor.execute(
        f"""SELECT {RECORD_FIELDS} FROM exercise_records
            WHERE user_id = %s AND created_at >= %s AND created_at < %s
              AND plan_id IS NULL AND duration > 0
            ORDER BY created_at DESC, id DESC""" + (" FOR UPDATE" if lock else ""),
        (user_id, day, day + timedelta(days=1)),
    )
    return [
        {
            'id': record['id'],
            'exercise_type': record['exercise_type'],
            'exercise_name': EXERCISE_LABELS.get(record['exercise_type'], record['exercise_type']),
            'duration_seconds': _normalize_duration_seconds(record['duration'], record.get('video_path')),
            'created_at': _serialize_datetime(record['created_at']),
        }
        for record in cursor.fetchall()
        if is_timed_training(record) and not is_plan_entry(record)
    ]


def _matching_records(items, candidates):
    movements = {item['exercise_type'] for item in items}
    return [record for record in candidates if record['exercise_type'] in movements]


def get_training_plan_home(user_id: int) -> Dict[str, Any]:
    if user_id <= 0:
        return {'success': False, 'message': '无效的用户'}
    if not ensure_training_plan_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute('SELECT id, role FROM users WHERE id = %s LIMIT 1', (user_id,))
        user_row = cursor.fetchone() or {}
        if not user_row:
            return {'success': False, 'message': '用户不存在'}

        role = _normalize_role(user_row.get('role')) or 'normal'

        cursor.execute(
            """
            SELECT t.*
            FROM training_plan_templates t
            WHERE t.owner_user_id = %s
            ORDER BY t.updated_at DESC, t.id DESC
            """,
            (user_id,),
        )
        templates = [_serialize_training_plan_row(row) for row in cursor.fetchall() or []]

        cursor.execute(
            """
            SELECT p.*, c.username AS coach_name, c.avatar_url AS coach_avatar_url
            FROM training_plans p
            LEFT JOIN users c ON c.id = p.coach_id
            WHERE p.user_id = %s
            ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.plan_date ASC, p.id DESC
            """,
            (user_id,),
        )
        plans = [_serialize_training_plan_row(row) for row in cursor.fetchall() or []
                 if row.get('source_type') != 'vip_slim' or role == 'vip']

        cursor.execute(
            """
            SELECT t.*
            FROM training_plan_templates t
            INNER JOIN training_plan_favorites f ON f.template_id = t.id
            WHERE f.user_id = %s
            ORDER BY f.created_at DESC, t.updated_at DESC
            """,
            (user_id,),
        )
        favorite_templates = [_serialize_training_plan_row(row) for row in cursor.fetchall() or []]

        if role in {'coach', 'admin'}:
            cursor.execute(
                """
                SELECT p.*, s.username AS student_name, s.avatar_url AS student_avatar_url
                FROM training_plans p
                INNER JOIN users s ON s.id = p.user_id
                WHERE p.coach_id = %s AND p.source_type = 'coach'
                  AND EXISTS (SELECT 1 FROM coach_bindings b
                              WHERE b.coach_id=p.coach_id AND b.student_id=p.user_id AND b.status='active')
                ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.updated_at DESC, p.id DESC
                """,
                (user_id,),
            )
        else:
            cursor.execute(
                """
                SELECT p.*, c.username AS coach_name, c.avatar_url AS coach_avatar_url
                FROM training_plans p
                LEFT JOIN users c ON c.id = p.coach_id
                WHERE p.user_id = %s AND p.source_type = 'coach'
                ORDER BY CASE WHEN p.status = 'pending' THEN 0 ELSE 1 END, p.updated_at DESC, p.id DESC
                """,
                (user_id,),
            )
        shared_plans = [_serialize_training_plan_row(row) for row in cursor.fetchall() or []]

        day = diary_date(None)
        today = day.isoformat()
        pending_plans = [item for item in plans if item.get('status') == 'pending']
        if pending_plans:
            candidates = _plan_candidates(cursor, user_id, day)
            for plan in pending_plans + shared_plans:
                if plan['user_id'] == user_id and plan['status'] == 'pending':
                    plan['matching_records'] = _matching_records(plan['items'], candidates)
        overview = {
            'template_count': len(templates),
            'pending_count': len(pending_plans),
            'today_pending_count': len([item for item in pending_plans if item.get('plan_date') == today]),
            'coach_pending_count': len([item for item in pending_plans if item.get('source_type') == 'coach']),
            'shared_count': len(shared_plans),
            'favorite_count': len(favorite_templates),
        }

        return {
            'success': True,
            'role': role,
            'overview': overview,
            'templates': templates,
            'plans': plans,
            'favorite_templates': favorite_templates,
            'shared_plans': shared_plans,
        }
    except Error as exc:
        print(f"Failed to get training plan home: {exc}")
        return {'success': False, 'message': '加载训练计划失败'}
    finally:
        cursor.close()
        connection.close()


def create_training_plan_template(user_id: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    if user_id <= 0:
        return {'success': False, 'message': '无效的用户'}
    if not ensure_training_plan_tables():
        return {'success': False, 'message': 'database unavailable'}

    items = _normalize_training_plan_items(payload.get('items'))
    if not items:
        return {'success': False, 'message': '请至少添加一个动作并设置时长'}

    title = _sanitize_training_plan_title(payload.get('title'))
    note = _normalize_training_plan_note(payload.get('note'))
    total_duration_seconds = sum(int(item.get('total_duration_seconds') or 0) for item in items)

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute('SELECT id FROM users WHERE id = %s LIMIT 1', (user_id,))
        if not cursor.fetchone():
            return {'success': False, 'message': '用户不存在'}

        cursor.execute(
            """
            INSERT INTO training_plan_templates
            (owner_user_id, title, note, items_json, total_duration_seconds)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (user_id, title, note or None, json.dumps(items, ensure_ascii=False), total_duration_seconds),
        )
        template_id = int(cursor.lastrowid)
        connection.commit()

        cursor.execute('SELECT * FROM training_plan_templates WHERE id = %s LIMIT 1', (template_id,))
        row = cursor.fetchone() or {}
        return {
            'success': True,
            'message': '模板保存成功',
            'template': _serialize_training_plan_row(row),
        }
    except Error as exc:
        print(f"Failed to create training plan template: {exc}")
        connection.rollback()
        return {'success': False, 'message': '模板保存失败'}
    finally:
        cursor.close()
        connection.close()


def toggle_training_plan_favorite(user_id: int, template_id: int) -> Dict[str, Any]:
    if user_id <= 0 or template_id <= 0:
        return {'success': False, 'message': '参数不完整'}
    if not ensure_training_plan_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute('SELECT id FROM training_plan_templates WHERE id = %s LIMIT 1', (template_id,))
        if not cursor.fetchone():
            return {'success': False, 'message': '模板不存在'}

        cursor.execute(
            'SELECT id FROM training_plan_favorites WHERE user_id = %s AND template_id = %s LIMIT 1',
            (user_id, template_id),
        )
        existing = cursor.fetchone()
        if existing:
            cursor.execute('DELETE FROM training_plan_favorites WHERE id = %s', (existing.get('id'),))
            favorite = False
        else:
            cursor.execute(
                'INSERT INTO training_plan_favorites (user_id, template_id) VALUES (%s, %s)',
                (user_id, template_id),
            )
            favorite = True
        connection.commit()
        return {
            'success': True,
            'favorite': favorite,
            'message': '已收藏模板' if favorite else '已取消收藏',
        }
    except Error as exc:
        print(f"Failed to toggle training plan favorite: {exc}")
        connection.rollback()
        return {'success': False, 'message': '操作失败'}
    finally:
        cursor.close()
        connection.close()


def create_training_plan(user_id: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    if user_id <= 0:
        return {'success': False, 'message': '无效的用户'}
    if not ensure_training_plan_tables():
        return {'success': False, 'message': 'database unavailable'}

    items = _normalize_training_plan_items(payload.get('items'))
    if not items:
        return {'success': False, 'message': '请至少添加一个动作并设置时长'}

    title = _sanitize_training_plan_title(payload.get('title'))
    note = _normalize_training_plan_note(payload.get('note'))
    plan_date = _coerce_training_plan_date(payload.get('plan_date'))
    total_duration_seconds = sum(int(item.get('total_duration_seconds') or 0) for item in items)
    template_id = int(payload.get('template_id') or 0) or None

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute('SELECT id FROM users WHERE id = %s LIMIT 1', (user_id,))
        if not cursor.fetchone():
            return {'success': False, 'message': '用户不存在'}

        cursor.execute(
            """
            INSERT INTO training_plans
            (user_id, coach_id, template_id, title, note, plan_date, status, source_type, reward_coins, reward_granted, completed_at, total_duration_seconds, items_json)
            VALUES (%s, NULL, %s, %s, %s, %s, 'pending', 'self', 0, 0, NULL, %s, %s)
            """,
            (user_id, template_id, title, note or None, plan_date, total_duration_seconds, json.dumps(items, ensure_ascii=False)),
        )
        plan_id = int(cursor.lastrowid)
        connection.commit()

        cursor.execute(
            """
            SELECT p.*, c.username AS coach_name, c.avatar_url AS coach_avatar_url
            FROM training_plans p
            LEFT JOIN users c ON c.id = p.coach_id
            WHERE p.id = %s
            LIMIT 1
            """,
            (plan_id,),
        )
        row = cursor.fetchone() or {}
        return {
            'success': True,
            'message': '计划创建成功',
            'plan': _serialize_training_plan_row(row),
        }
    except Error as exc:
        print(f"Failed to create training plan: {exc}")
        connection.rollback()
        return {'success': False, 'message': '计划创建失败'}
    finally:
        cursor.close()
        connection.close()


def share_coach_training_plan(coach_id: int, student_id: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    if coach_id <= 0 or student_id <= 0:
        return {'success': False, 'message': '参数不完整'}
    if not ensure_training_plan_tables() or not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable'}

    items = _normalize_training_plan_items(payload.get('items'))
    if not items:
        return {'success': False, 'message': '请至少添加一个动作并设置时长'}

    title = _sanitize_training_plan_title(payload.get('title'))
    note = _normalize_training_plan_note(payload.get('note'))
    plan_date = _coerce_training_plan_date(payload.get('plan_date'))
    total_duration_seconds = sum(int(item.get('total_duration_seconds') or 0) for item in items)
    template_id = int(payload.get('template_id') or 0) or None

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute('SELECT id, role FROM users WHERE id = %s LIMIT 1', (coach_id,))
        coach_row = cursor.fetchone() or {}
        if not coach_row:
            return {'success': False, 'message': '教练不存在'}
        coach_role = _normalize_role(coach_row.get('role')) or 'normal'
        if coach_role not in {'coach', 'admin'}:
            return {'success': False, 'message': '当前账号无法下发训练计划'}

        binding = _resolve_active_binding(cursor, coach_id, student_id)
        if not binding or int(binding.get('coach_id') or 0) != coach_id or int(binding.get('student_id') or 0) != student_id:
            return {'success': False, 'message': '当前未与该学员建立辅导关系'}

        cursor.execute(
            """
            INSERT INTO training_plans
            (user_id, coach_id, template_id, title, note, plan_date, status, source_type, reward_coins, reward_granted, completed_at, total_duration_seconds, items_json)
            VALUES (%s, %s, %s, %s, %s, %s, 'pending', 'coach', %s, 0, NULL, %s, %s)
            """,
            (
                student_id,
                coach_id,
                template_id,
                title,
                note or None,
                plan_date,
                COACH_PLAN_REWARD_COINS,
                total_duration_seconds,
                json.dumps(items, ensure_ascii=False),
            ),
        )
        plan_id = int(cursor.lastrowid)

        metadata = {
            'plan_id': plan_id,
            'title': title,
            'note': note,
            'plan_date': plan_date,
            'reward_coins': COACH_PLAN_REWARD_COINS,
            'items': _build_training_plan_metadata(items).get('preview_items') or [],
            'total_duration_seconds': total_duration_seconds,
            'source_type': 'coach',
        }
        cursor.execute(
            """
            INSERT INTO coach_chat_messages
            (student_id, coach_id, sender_id, receiver_id, message_type, content, media_url, metadata_json)
            VALUES (%s, %s, %s, %s, %s, %s, NULL, %s)
            """,
            (
                student_id,
                coach_id,
                coach_id,
                student_id,
                'plan',
                title,
                json.dumps(metadata, ensure_ascii=False),
            ),
        )
        message_id = int(cursor.lastrowid)

        # Save plan as template for coach if not already exists
        cursor.execute(
            'SELECT id FROM training_plan_templates WHERE owner_user_id = %s AND title = %s LIMIT 1',
            (coach_id, title)
        )
        if not cursor.fetchone():
            cursor.execute(
                """
                INSERT INTO training_plan_templates
                (owner_user_id, title, note, items_json, total_duration_seconds)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (coach_id, title, note or None, json.dumps(items, ensure_ascii=False), total_duration_seconds),
            )

        # Save plan as template for student if not already exists
        cursor.execute(
            'SELECT id FROM training_plan_templates WHERE owner_user_id = %s AND title = %s LIMIT 1',
            (student_id, title)
        )
        if not cursor.fetchone():
            cursor.execute(
                """
                INSERT INTO training_plan_templates
                (owner_user_id, title, note, items_json, total_duration_seconds)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (student_id, title, note or None, json.dumps(items, ensure_ascii=False), total_duration_seconds),
            )

        connection.commit()

        cursor.execute(
            """
            SELECT p.*, c.username AS coach_name, c.avatar_url AS coach_avatar_url
            FROM training_plans p
            LEFT JOIN users c ON c.id = p.coach_id
            WHERE p.id = %s
            LIMIT 1
            """,
            (plan_id,),
        )
        row = cursor.fetchone() or {}
        return {
            'success': True,
            'message': '训练计划已发送',
            'plan': _serialize_training_plan_row(row),
            'chat_message': {
                'id': message_id,
                'message_type': 'plan',
                'content': title,
                'metadata': metadata,
                'created_at': datetime.now().isoformat(),
            },
        }
    except Error as exc:
        print(f"Failed to share coach training plan: {exc}")
        connection.rollback()
        return {'success': False, 'message': '训练计划发送失败'}
    finally:
        cursor.close()
        connection.close()


def _follow_group_duration(user_id: int, plan_id: int, group: int, exercise: str) -> int:
    with user_transaction(get_db_connection) as cursor:
        cursor.execute("""SELECT p.items_json, p.source_type, u.role FROM training_plans p
                          JOIN users u ON u.id = p.user_id
                          WHERE p.id=%s AND p.user_id=%s AND p.status='pending'""", (plan_id, user_id))
        row = cursor.fetchone()
        if not row or (row["source_type"] == "vip_slim" and row["role"] != "vip"):
            raise ValueError("计划不可用，请返回我的计划核对")
        items = _normalize_training_plan_items(_load_json_array(row["items_json"]))
        sets = [(item["exercise_type"], s["duration_seconds"]) for item in items for s in item["sets"]]
        if not 0 <= group < len(sets) or sets[group][0] != exercise:
            raise ValueError("跟练动作与计划不一致，请返回重新进入")
        return sets[group][1]


def complete_training_plan(user_id: int, plan_id: int, record_ids: Optional[list[int]] = None,
                           *, follow_seconds: Optional[list[int]] = None, follow_receipts=None) -> Dict[str, Any]:
    if user_id <= 0 or plan_id <= 0:
        return {'success': False, 'message': '参数不完整'}
    if record_ids is not None and (
        not isinstance(record_ids, list)
        or any(type(value) is not int or value <= 0 for value in record_ids)
        or len(set(record_ids)) != len(record_ids)
    ):
        return {'success': False, 'message': '请选择有效的训练记录'}
    if not ensure_training_plan_tables() or not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(
            """
            SELECT p.*, c.username AS coach_name, c.avatar_url AS coach_avatar_url
            FROM training_plans p
            LEFT JOIN users c ON c.id = p.coach_id
            WHERE p.id = %s AND p.user_id = %s
            LIMIT 1 FOR UPDATE
            """,
            (plan_id, user_id),
        )
        row = cursor.fetchone() or {}
        if not row:
            return {'success': False, 'message': '训练计划不存在'}
        if row.get('source_type') == 'vip_slim' and _load_user_role(cursor, user_id) != 'vip':
            return {'success': False, 'code': 'vip_required', 'message': '个性化减脂计划仅对 VIP 会员开放'}

        items = _normalize_training_plan_items(_load_json_array(row.get('items_json')))
        following = follow_seconds is not None
        if following:
            expected = [s['duration_seconds'] for item in items for s in item['sets']]
            if (record_ids or not isinstance(follow_seconds, list)
                    or any(type(value) is not int for value in follow_seconds)
                    or not expected or follow_seconds != expected):
                return {'success': False, 'message': '跟练组次或时长不符，请核对计划'}

        if following and row.get('status') not in ('pending', 'completed'):
            return {'success': False, 'code': 'already_completed', 'message': '计划状态已变更，请返回查看'}
        if str(row.get('status') or '') == 'completed':
            if following:
                cursor.execute("""SELECT id FROM exercise_records
                                  WHERE user_id=%s AND plan_id=%s AND record_source IN ('follow','follow_ai') LIMIT 1""",
                               (user_id, plan_id))
                if not cursor.fetchone():
                    return {'success': False, 'code': 'already_completed',
                            'message': '计划已完成或记录已删除，没有重复保存'}
            connection.rollback()
            return {
                'success': True,
                'message': '该计划已完成打卡',
                **({'follow_status': 'replayed'} if following else {}),
                'earned_coins': 0,
                'plan': _serialize_training_plan_row(row),
                'coin_balance': int((get_user_profile(user_id) or {}).get('coin_balance') or 0),
            }

        if not items:
            return {'success': False, 'message': '当前计划没有可完成的动作'}

        analysis = None
        if following and follow_receipts is not None:
            try:
                analysis = verify_follow(FOLLOW_SIGNING_KEY, user_id, plan_id, items, follow_receipts)
            except ValueError as exc:
                return {'success': False, 'code': 'invalid_capture', 'message': str(exc)}

        # Omitted selection is distinct from [] (explicitly a separate workout).
        # Lock and revalidate records here even if they appeared on the plan page.
        completed_at = _china_now()
        candidates = [] if following else _plan_candidates(cursor, user_id, completed_at.date(), lock=True)
        matches = _matching_records(items, candidates)
        selected = set(record_ids or [])
        if (record_ids is None and matches) or not selected.issubset({record['id'] for record in matches}):
            connection.rollback()
            return {
                'success': False, 'code': 'choose_training_records', 'matching_records': matches,
                'message': '请刷新计划，确认本次使用的训练记录或选择独立训练。',
            }

        covered = {record['exercise_type'] for record in matches if record['id'] in selected}
        if selected:
            placeholders = ','.join(['%s'] * len(selected))
            cursor.execute(
                f"""UPDATE exercise_records SET plan_id = %s
                    WHERE user_id = %s AND plan_id IS NULL AND id IN ({placeholders})""",
                (plan_id, user_id, *sorted(selected)),
            )
            if cursor.rowcount != len(selected):
                connection.rollback()
                return {'success': False, 'message': '训练记录已变更，请刷新后重试'}

        title = row.get('title') or '训练计划'
        for index, item in enumerate(items):
            duration_seconds = int(item.get('total_duration_seconds') or 0)
            # The selected actual time replaces the entire prescription for that
            # movement, even if it is shorter than the planned time.
            if duration_seconds <= 0 or item['exercise_type'] in covered:
                continue
            measured = analysis['items'][index] if analysis else None
            source = 'follow_ai' if analysis else ('follow' if following else 'plan')
            cursor.execute(
                """
                INSERT INTO exercise_records
                (user_id, exercise_type, score, count, duration, feedback, record_source,
                 plan_id, weight_kg_snapshot, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s,
                        (SELECT weight_kg FROM users WHERE id = %s), %s)
                """,
                (
                    user_id,
                    item['exercise_type'],
                    measured['score'] if measured else None,
                    measured['count'] if measured else int(item.get('set_count') or len(item.get('sets') or []) or 1),
                    duration_seconds,
                    title, source, plan_id, user_id, completed_at,
                ),
            )

        earned_coins = int(row.get('reward_coins') or 0)
        should_grant_reward = bool(row.get('coach_id')) and earned_coins > 0 and not bool(row.get('reward_granted'))
        cursor.execute(
            """
            UPDATE training_plans
            SET status = 'completed',
                completed_at = %s,
                reward_granted = %s,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            """,
            (completed_at, 1 if should_grant_reward else int(bool(row.get('reward_granted'))), plan_id),
        )

        if should_grant_reward:
            cursor.execute('UPDATE users SET coin_balance = coin_balance + %s WHERE id = %s', (earned_coins, user_id))

        if row.get('coach_id') and _resolve_active_binding(cursor, user_id, int(row['coach_id'])):
            cursor.execute(
                """
                INSERT INTO coach_chat_messages
                (student_id, coach_id, sender_id, receiver_id, message_type, content, media_url, metadata_json)
                VALUES (%s, %s, %s, %s, %s, %s, NULL, %s)
                """,
                (
                    user_id,
                    int(row.get('coach_id') or 0),
                    user_id,
                    int(row.get('coach_id') or 0),
                    'system',
                    f"已完成训练计划《{title}》并完成打卡",
                    json.dumps({'plan_id': plan_id, 'title': title}, ensure_ascii=False),
                ),
            )

        connection.commit()
        sync_today_checkin_snapshot(user_id, False)

        cursor.execute(
            """
            SELECT p.*, c.username AS coach_name, c.avatar_url AS coach_avatar_url
            FROM training_plans p
            LEFT JOIN users c ON c.id = p.coach_id
            WHERE p.id = %s
            LIMIT 1
            """,
            (plan_id,),
        )
        latest_row = cursor.fetchone() or {}
        coin_balance = int((get_user_profile(user_id) or {}).get('coin_balance') or 0)
        return {
            'success': True,
            'message': f"训练打卡完成，获得{earned_coins}金币" if should_grant_reward else '训练打卡完成',
            'earned_coins': earned_coins if should_grant_reward else 0,
            **({'follow_status': 'saved'} if following else {}),
            **({'analysis': analysis} if analysis else {}),
            'coin_balance': coin_balance,
            'plan': _serialize_training_plan_row(latest_row),
        }
    except Error as exc:
        print(f"Failed to complete training plan: {exc}")
        connection.rollback()
        return {'success': False, 'message': '训练打卡失败'}
    finally:
        cursor.close()
        connection.close()

def _load_user_role(cursor, user_id: int) -> str:
    cursor.execute('SELECT role FROM users WHERE id = %s LIMIT 1', (user_id,))
    row = cursor.fetchone() or {}
    return _normalize_role(row.get('role')) or 'normal'


def _coach_is_busy(cursor, coach_id: int) -> bool:
    cursor.execute(
        """
        SELECT id
        FROM coach_bindings
        WHERE coach_id = %s AND status = 'active'
        LIMIT 1
        """,
        (coach_id,),
    )
    return bool(cursor.fetchone())


def _student_has_active_binding(cursor, student_id: int) -> bool:
    cursor.execute(
        """
        SELECT id
        FROM coach_bindings
        WHERE student_id = %s AND status = 'active'
        LIMIT 1
        """,
        (student_id,),
    )
    return bool(cursor.fetchone())


def get_user_profile(user_id: int) -> Dict[str, Any]:
    if user_id <= 0:
        return {}
    if not ensure_user_profile_columns() or not ensure_coach_feature_tables():
        return {}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(
            """
            SELECT id, username, email, avatar_url, phone, phone_verified_at, gender, height_cm, weight_kg, age,
                   login_type, wechat_openid, role, ai_ask_count, coin_balance, expertise,
                   coach_status, vip_opened_at, created_at, updated_at
            FROM users
            WHERE id = %s
            LIMIT 1
            """,
            (user_id,),
        )
        row = cursor.fetchone() or {}
        coach_busy = None
        if row and (_normalize_role(row.get('role')) or 'normal') == 'coach':
            coach_busy = _coach_is_busy(cursor, user_id)
        return _serialize_user_row(row, coach_busy)
    except Error as exc:
        print(f"Failed to get user profile: {exc}")
        return {}
    finally:
        cursor.close()
        connection.close()


def update_user_profile(user_id: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    if user_id <= 0:
        return {'success': False, 'message': '无效的用户'}
    if not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute('SELECT id, role, phone, phone_verified_at FROM users WHERE id = %s LIMIT 1 FOR UPDATE', (user_id,))
        user_row = cursor.fetchone()
        if not user_row:
            return {'success': False, 'message': '用户不存在'}
        current_role = _normalize_role(user_row.get('role')) or 'normal'

        updates: Dict[str, Any] = {}
        if 'username' in payload:
            username = _sanitize_username(payload.get('username'))
            if not username:
                return {'success': False, 'message': '请输入用户名'}
            cursor.execute('SELECT id FROM users WHERE username = %s AND id <> %s LIMIT 1', (username, user_id))
            if cursor.fetchone():
                return {'success': False, 'message': '用户名已存在'}
            updates['username'] = username

        if 'phone' in payload:
            phone_raw = payload.get('phone')
            phone = None if phone_raw in (None, '') else _normalize_phone(phone_raw)
            if phone_raw not in (None, '') and not phone:
                return {'success': False, 'message': '请输入正确的手机号'}
            if phone:
                cursor.execute('SELECT id FROM users WHERE phone = %s AND id <> %s LIMIT 1', (phone, user_id))
                if cursor.fetchone():
                    return {'success': False, 'message': '手机号已存在'}
            if phone != user_row.get('phone'):
                if user_row.get('phone_verified_at') and current_role != 'admin':
                    return {'success': False, 'message': '请先验证新手机号或解除原手机号绑定'}
                updates['phone'] = phone
                updates['phone_verified_at'] = None

        if 'avatar_url' in payload:
            avatar_url = str(payload.get('avatar_url') or '').strip()
            updates['avatar_url'] = avatar_url or None

        updates.update(_build_profile_updates(payload))
        if current_role != 'coach' and 'expertise' in updates:
            updates['expertise'] = None

        if not updates:
            # 下面的资料读取会使用独立连接，先释放手机号保护使用的用户行锁。
            connection.commit()
            return {'success': True, 'message': 'no changes', 'user': get_user_profile(user_id)}

        columns = ', '.join(f"{key} = %s" for key in updates)
        values = list(updates.values()) + [user_id]
        cursor.execute(f"UPDATE users SET {columns} WHERE id = %s", values)
        connection.commit()
        return {'success': True, 'message': 'updated', 'user': get_user_profile(user_id)}
    except Error as exc:
        print(f"Failed to update user profile: {exc}")
        connection.rollback()
        return {'success': False, 'message': '更新失败'}
    finally:
        cursor.close()
        connection.close()


def update_user_avatar(user_id: int, avatar_url: str) -> bool:
    if user_id <= 0 or not ensure_user_profile_columns():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor()
    try:
        cursor.execute('UPDATE users SET avatar_url = %s WHERE id = %s', (avatar_url or None, user_id))
        connection.commit()
        return cursor.rowcount >= 0
    except Error as exc:
        print(f"Failed to update user avatar: {exc}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()


def get_exercise_images(exercise_type: str) -> list[Dict[str, Any]]:
    if not check_db_connection():
        return []

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return []

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(
            """
            SELECT id, exercise_type, image_path, description, created_at
            FROM exercise_images
            WHERE exercise_type = %s
            ORDER BY id ASC
            """,
            (exercise_type,),
        )
        rows = []
        for row in cursor.fetchall() or []:
            rows.append({
                'id': int(row.get('id') or 0),
                'exercise_type': row.get('exercise_type') or '',
                'image_path': row.get('image_path') or '',
                'description': row.get('description') or '',
                'created_at': _serialize_datetime(row.get('created_at')),
            })
        return rows
    except Error as exc:
        print(f"Failed to get exercise images: {exc}")
        return []
    finally:
        cursor.close()
        connection.close()


def save_exercise_record(
    user_id: int,
    exercise_type: str,
    score: float,
    count: int,
    duration: Optional[int] = None,
    video_path: Optional[str] = None,
    image_path: Optional[str] = None,
    feedback: Optional[str] = None,
    client_record_key: Optional[str] = None,
    record_source: str = 'realtime',
) -> bool:
    if user_id <= 0 or not check_db_connection():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor()
    try:
        cursor.execute(
            """
            INSERT INTO exercise_records
            (user_id, exercise_type, score, count, duration, video_path, image_path, feedback,
             client_record_key, record_source, weight_kg_snapshot)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    (SELECT weight_kg FROM users WHERE id = %s))
            ON DUPLICATE KEY UPDATE id = id
            """,
            (
                user_id,
                exercise_type,
                round(float(score or 0), 2),
                int(count or 0),
                int(duration or 0) if duration not in (None, '') else None,
                video_path,
                image_path,
                feedback,
                client_record_key,
                record_source,
                user_id if record_source != 'photo' else None,
            ),
        )
        connection.commit()
        return True
    except Error as exc:
        print(f"Failed to save exercise record: {exc}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()


def _build_ai_quota(role: str, ai_ask_count: int) -> Dict[str, Any]:
    remaining = _resolve_ai_remaining(role, ai_ask_count)
    unlimited = remaining == -1
    allowed = unlimited or remaining > 0
    return {
        'success': True,
        'allowed': allowed,
        'cloud_enabled': bool(AI_API_KEY and AI_API_BASE_URL),
        'role': role,
        'role_name': _role_name(role),
        'ai_ask_count': ai_ask_count,
        'limit': -1 if unlimited else AI_FREE_LIMIT,
        'remaining': remaining,
        'unlimited': unlimited,
        'message': '' if allowed else '云端提问次数已用完，可以继续使用本地中文指导。',
    }


def _update_ai_quota(user_id: int, *, reserve: bool | None) -> tuple[Dict[str, Any], bool]:
    connection = get_db_connection()
    if not connection:
        return {'success': False}, False

    try:
        with connection.cursor(dictionary=True) as cursor:
            cursor.execute('SELECT role, ai_ask_count FROM users WHERE id = %s FOR UPDATE', (user_id,))
            row = cursor.fetchone()
            if not row:
                connection.rollback()
                return {'success': False}, False
            role = _normalize_role(row['role']) or 'normal'
            used = int(row['ai_ask_count'] or 0)
            reserved = reserve is True and role == 'normal' and used < AI_FREE_LIMIT
            updated = used
            if reserved:
                updated += 1
            elif reserve is False:
                updated = max(0, used - 1)
            if updated != used:
                cursor.execute('UPDATE users SET ai_ask_count = %s WHERE id = %s', (updated, user_id))
        connection.commit()
        return _build_ai_quota(role, updated), reserved
    except Error as exc:
        print(f"Failed to update AI quota: {exc}")
        connection.rollback()
        return {'success': False}, False
    finally:
        connection.close()

def _build_coach_card(row: Dict[str, Any], busy: bool, request_status: str = '') -> Dict[str, Any]:
    user = _serialize_user_row(row, busy)
    return {
        'id': user.get('id'),
        'username': user.get('username'),
        'avatar_url': user.get('avatar_url'),
        'gender': user.get('gender'),
        'height_cm': user.get('height_cm'),
        'weight_kg': user.get('weight_kg'),
        'age': user.get('age'),
        'expertise': user.get('expertise'),
        'status': 'busy' if busy else 'idle',
        'status_text': '忙碌' if busy else '空闲',
        'request_status': request_status,
        'request_status_text': '待处理' if request_status == 'pending' else '',
        'can_select': (not busy) and request_status != 'pending',
    }


def _build_training_week(cursor, user_id: int) -> Dict[str, Any]:
    now = _china_now()
    start = _get_range_start("week", now)
    rows = _read_training_rows(cursor, user_id, start, now)
    return _build_history_summary(rows, "week", start, now)


def _shared_student_profile(row: Dict[str, Any]) -> Dict[str, Any]:
    profile = _serialize_user_row(row)
    return {key: profile.get(key) for key in (
        'id', 'username', 'avatar_url', 'gender', 'age', 'height_cm', 'weight_kg',
    )}


def _build_student_summary(cursor, student_id: int) -> Dict[str, Any]:
    return _build_training_week(cursor, student_id)['summary']


def _build_recent_records(cursor, student_id: int, limit: int = 5) -> list[Dict[str, Any]]:
    cursor.execute("SET SESSION time_zone = '+08:00'")
    cursor.execute(
        f"""
        SELECT {RECORD_FIELDS}
        FROM exercise_records
        WHERE user_id = %s AND duration > 0 AND COALESCE(record_source, '') <> 'photo'
          AND (COALESCE(image_path, '') = '' OR COALESCE(video_path, '') <> '')
        ORDER BY created_at DESC, id DESC
        LIMIT %s
        """,
        (student_id, limit),
    )
    rows = []
    for row in cursor.fetchall() or []:
        score = training_score(row)
        seconds = _normalize_duration_seconds(row.get('duration'), row.get('video_path'))
        rows.append({
            'id': int(row.get('id') or 0),
            'exercise_type': row.get('exercise_type') or '',
            'score': round(score, 1) if score is not None else None,
            'is_plan_entry': is_plan_entry(row),
            'count': int(row.get('count') or 0),
            'duration_minutes': round(seconds / 60.0, 1),
            'feedback': '计划打卡' if is_plan_entry(row) else (row.get('feedback') or ''),
            'created_at': _serialize_datetime(row.get('created_at')),
        })
    return rows


def get_coach_cards(student_id: int) -> Dict[str, Any]:
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable', 'cards': []}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable', 'cards': []}

    cursor = connection.cursor(dictionary=True)
    try:
        role = _load_user_role(cursor, student_id)
        if role != 'vip':
            return {'success': False, 'message': '升级为 VIP 后才可进入', 'cards': []}

        request_status_map: Dict[int, str] = {}
        cursor.execute(
            """
            SELECT coach_id, status
            FROM coach_binding_requests
            WHERE student_id = %s AND status = 'pending'
            ORDER BY id DESC
            """,
            (student_id,),
        )
        for row in cursor.fetchall() or []:
            request_status_map[int(row.get('coach_id') or 0)] = str(row.get('status') or '')

        cursor.execute(
            """
            SELECT id, username, avatar_url, gender, height_cm, weight_kg, age,
                   role, ai_ask_count, expertise, coach_status, created_at, updated_at
            FROM users
            WHERE role = 'coach'
            ORDER BY updated_at DESC, id DESC
            """
        )
        cards = []
        for row in cursor.fetchall() or []:
            coach_id = int(row.get('id') or 0)
            cards.append(_build_coach_card(row, _coach_is_busy(cursor, coach_id), request_status_map.get(coach_id, '')))
        cards.sort(key=lambda item: (item['status'] != 'idle', item['username']))
        return {'success': True, 'cards': cards}
    except Error as exc:
        print(f"Failed to get coach cards: {exc}")
        return {'success': False, 'message': '加载教练列表失败', 'cards': []}
    finally:
        cursor.close()
        connection.close()


def get_binding_status(user_id: int) -> Dict[str, Any]:
    profile = get_user_profile(user_id)
    if not profile:
        return {'success': False, 'message': '用户不存在'}
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        role = profile.get('role') or 'normal'
        if role == 'coach':
            cursor.execute(
                """
                SELECT b.id, b.student_id, b.coach_id, b.status, b.accepted_at,
                       u.id AS user_id, u.username, u.avatar_url, u.gender, u.height_cm, u.weight_kg, u.age,
                       u.role, u.ai_ask_count, u.expertise, u.coach_status, u.created_at, u.updated_at
                FROM coach_bindings b
                JOIN users u ON u.id = b.student_id
                WHERE b.coach_id = %s AND b.status = 'active'
                ORDER BY b.id DESC
                LIMIT 1
                """,
                (user_id,),
            )
            active = cursor.fetchone()
            cursor.execute("SELECT COUNT(*) AS total FROM coach_binding_requests WHERE coach_id = %s AND status = 'pending'", (user_id,))
            pending_total = int((cursor.fetchone() or {}).get('total') or 0)
            active_binding = None
            if active:
                student_id = int(active.get('user_id') or 0)
                active_binding = {
                    'id': int(active.get('id') or 0),
                    'status': active.get('status') or 'active',
                    'accepted_at': _serialize_datetime(active.get('accepted_at')),
                    'target_user': _shared_student_profile(active),
                    'student_summary': _build_student_summary(cursor, student_id),
                    'recent_records': _build_recent_records(cursor, student_id),
                }
            return {
                'success': True,
                'role': role,
                'role_name': profile.get('role_name'),
                'has_active_binding': bool(active_binding),
                'active_binding': active_binding,
                'pending_count': pending_total,
            }

        cursor.execute(
            """
            SELECT b.id, b.student_id, b.coach_id, b.status, b.accepted_at,
                   u.id AS user_id, u.username, u.avatar_url, u.gender, u.height_cm, u.weight_kg, u.age,
                   u.role, u.ai_ask_count, u.expertise, u.coach_status, u.created_at, u.updated_at
            FROM coach_bindings b
            JOIN users u ON u.id = b.coach_id
            WHERE b.student_id = %s AND b.status = 'active'
            ORDER BY b.id DESC
            LIMIT 1
            """,
            (user_id,),
        )
        active = cursor.fetchone()
        if active:
            return {
                'success': True,
                'role': role,
                'role_name': profile.get('role_name'),
                'has_active_binding': True,
                'active_binding': {
                    'id': int(active.get('id') or 0),
                    'status': active.get('status') or 'active',
                    'accepted_at': _serialize_datetime(active.get('accepted_at')),
                    'target_user': _build_coach_card(active, True),
                },
                'pending_request': None,
            }

        cursor.execute(
            """
            SELECT r.id, r.status, r.request_note, r.created_at,
                   u.id AS user_id, u.username, u.avatar_url, u.gender, u.height_cm, u.weight_kg, u.age,
                   u.role, u.ai_ask_count, u.expertise, u.coach_status, u.created_at AS user_created_at, u.updated_at
            FROM coach_binding_requests r
            JOIN users u ON u.id = r.coach_id
            WHERE r.student_id = %s AND r.status = 'pending'
            ORDER BY r.id DESC
            LIMIT 1
            """,
            (user_id,),
        )
        pending = cursor.fetchone()
        pending_request = None
        if pending:
            pending_request = {
                'id': int(pending.get('id') or 0),
                'status': pending.get('status') or 'pending',
                'created_at': _serialize_datetime(pending.get('created_at')),
                'target_user': _build_coach_card(pending, False, 'pending'),
            }
        return {
            'success': True,
            'role': role,
            'role_name': profile.get('role_name'),
            'has_active_binding': False,
            'active_binding': None,
            'pending_request': pending_request,
        }
    except Error as exc:
        print(f"Failed to get binding status: {exc}")
        return {'success': False, 'message': '加载绑定状态失败'}
    finally:
        cursor.close()
        connection.close()


def request_bind_coach(student_id: int, coach_id: int, note: str = '') -> Dict[str, Any]:
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        if _load_user_role(cursor, student_id) != 'vip':
            return {'success': False, 'message': '升级为 VIP 后才可进入'}
        if _load_user_role(cursor, coach_id) != 'coach':
            return {'success': False, 'message': '该用户不是教练'}
        if _student_has_active_binding(cursor, student_id):
            return {'success': False, 'message': '你已绑定私人教练'}
        if _coach_is_busy(cursor, coach_id):
            return {'success': False, 'message': '该教练当前忙碌，暂时不能绑定'}

        cursor.execute("SELECT id FROM coach_binding_requests WHERE student_id = %s AND status = 'pending' LIMIT 1", (student_id,))
        if cursor.fetchone():
            return {'success': False, 'message': '你已有待处理的绑定申请'}

        cursor.execute(
            """
            INSERT INTO coach_binding_requests (student_id, coach_id, status, request_note)
            VALUES (%s, %s, 'pending', %s)
            """,
            (student_id, coach_id, str(note or '')[:255] or None),
        )
        connection.commit()
        return {'success': True, 'message': '绑定申请已提交', 'request_id': int(cursor.lastrowid)}
    except Error as exc:
        print(f"Failed to request coach binding: {exc}")
        connection.rollback()
        return {'success': False, 'message': '提交绑定申请失败'}
    finally:
        cursor.close()
        connection.close()


def get_coach_dashboard(coach_id: int) -> Dict[str, Any]:
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable', 'pending_requests': [], 'active_students': []}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable', 'pending_requests': [], 'active_students': []}

    cursor = connection.cursor(dictionary=True)
    try:
        if _load_user_role(cursor, coach_id) != 'coach':
            return {'success': False, 'message': '仅教练可查看', 'pending_requests': [], 'active_students': []}

        cursor.execute(
            """
            SELECT r.id, r.student_id, r.coach_id, r.status, r.request_note, r.created_at,
                   u.id AS user_id, u.username, u.avatar_url, u.gender, u.height_cm, u.weight_kg, u.age,
                   u.role, u.ai_ask_count, u.expertise, u.coach_status, u.created_at AS user_created_at, u.updated_at
            FROM coach_binding_requests r
            JOIN users u ON u.id = r.student_id
            WHERE r.coach_id = %s AND r.status = 'pending'
            ORDER BY r.created_at DESC
            """,
            (coach_id,),
        )
        pending_requests = []
        for row in cursor.fetchall() or []:
            student_id = int(row.get('user_id') or 0)
            pending_requests.append({
                'id': int(row.get('id') or 0),
                'status': row.get('status') or 'pending',
                'request_note': row.get('request_note') or '',
                'created_at': _serialize_datetime(row.get('created_at')),
                'student': _shared_student_profile(row),
                'student_summary': _build_student_summary(cursor, student_id),
            })

        cursor.execute(
            """
            SELECT b.id, b.student_id, b.coach_id, b.status, b.accepted_at,
                   u.id AS user_id, u.username, u.avatar_url, u.gender, u.height_cm, u.weight_kg, u.age,
                   u.role, u.ai_ask_count, u.expertise, u.coach_status, u.created_at, u.updated_at
            FROM coach_bindings b
            JOIN users u ON u.id = b.student_id
            WHERE b.coach_id = %s AND b.status = 'active'
            ORDER BY b.accepted_at DESC
            """,
            (coach_id,),
        )
        active_students = []
        for row in cursor.fetchall() or []:
            student_id = int(row.get('user_id') or 0)
            active_students.append({
                'id': int(row.get('id') or 0),
                'status': row.get('status') or 'active',
                'accepted_at': _serialize_datetime(row.get('accepted_at')),
                'student': _shared_student_profile(row),
                'student_summary': _build_student_summary(cursor, student_id),
                'recent_records': _build_recent_records(cursor, student_id),
            })
        return {'success': True, 'pending_requests': pending_requests, 'active_students': active_students}
    except Error as exc:
        print(f"Failed to get coach dashboard: {exc}")
        return {'success': False, 'message': '加载学员信息失败', 'pending_requests': [], 'active_students': []}
    finally:
        cursor.close()
        connection.close()


def _insert_system_message(cursor, student_id: int, coach_id: int, content: str, metadata: Optional[Dict[str, Any]] = None) -> None:
    cursor.execute(
        """
        INSERT INTO coach_chat_messages
        (student_id, coach_id, sender_id, receiver_id, message_type, content, media_url, metadata_json)
        VALUES (%s, %s, %s, %s, 'system', %s, NULL, %s)
        """,
        (student_id, coach_id, coach_id, student_id, content, json.dumps(metadata or {}, ensure_ascii=False)),
    )


def respond_bind_request(coach_id: int, request_id: int, action: str) -> Dict[str, Any]:
    normalized_action = 'accept' if str(action or '').strip().lower() in {'accept', 'accepted', 'approve'} else 'reject'
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        if _load_user_role(cursor, coach_id) != 'coach':
            return {'success': False, 'message': '仅教练可处理申请'}

        cursor.execute(
            """
            SELECT id, student_id, coach_id, status
            FROM coach_binding_requests
            WHERE id = %s AND coach_id = %s
            LIMIT 1 FOR UPDATE
            """,
            (request_id, coach_id),
        )
        request_row = cursor.fetchone()
        if not request_row or request_row.get('status') != 'pending':
            return {'success': False, 'message': '申请不存在或已处理'}

        student_id = int(request_row.get('student_id') or 0)
        if normalized_action == 'reject':
            cursor.execute("UPDATE coach_binding_requests SET status = 'rejected' WHERE id = %s", (request_id,))
            connection.commit()
            return {'success': True, 'message': '已拒绝绑定申请'}

        if _coach_is_busy(cursor, coach_id):
            return {'success': False, 'message': '你当前已有绑定学员'}
        if _student_has_active_binding(cursor, student_id):
            return {'success': False, 'message': '该学员已绑定其他教练'}

        cursor.execute("UPDATE coach_binding_requests SET status = 'accepted' WHERE id = %s", (request_id,))
        cursor.execute(
            """
            UPDATE coach_binding_requests
            SET status = 'rejected'
            WHERE coach_id = %s AND student_id <> %s AND status = 'pending'
            """,
            (coach_id, student_id),
        )
        cursor.execute(
            """
            UPDATE coach_binding_requests
            SET status = 'rejected'
            WHERE student_id = %s AND coach_id <> %s AND status = 'pending'
            """,
            (student_id, coach_id),
        )
        cursor.execute(
            """
            INSERT INTO coach_bindings (student_id, coach_id, status)
            VALUES (%s, %s, 'active')
            """,
            (student_id, coach_id),
        )
        cursor.execute("UPDATE users SET coach_status = 'busy' WHERE id = %s", (coach_id,))
        _insert_system_message(cursor, student_id, coach_id, '已成功建立一对一辅导关系，后续可在聊天中发送文字、图片、视频和实时指导请求。')
        connection.commit()
        return {'success': True, 'message': '已接受绑定申请'}
    except Error as exc:
        print(f"Failed to respond bind request: {exc}")
        connection.rollback()
        return {'success': False, 'message': '处理绑定申请失败'}
    finally:
        cursor.close()
        connection.close()


def _resolve_active_binding(cursor, user_id: int, target_user_id: int) -> Optional[Dict[str, Any]]:
    role = _load_user_role(cursor, user_id)
    if role == 'coach':
        cursor.execute(
            """
            SELECT id, student_id, coach_id, status
            FROM coach_bindings
            WHERE coach_id = %s AND student_id = %s AND status = 'active'
            LIMIT 1
            """,
            (user_id, target_user_id),
        )
    else:
        cursor.execute(
            """
            SELECT id, student_id, coach_id, status
            FROM coach_bindings
            WHERE student_id = %s AND coach_id = %s AND status = 'active'
            LIMIT 1
            """,
            (user_id, target_user_id),
        )
    row = cursor.fetchone()
    if row:
        row['requester_role'] = role
    return row


def get_chat_room(user_id: int, target_user_id: int) -> Dict[str, Any]:
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable', 'messages': []}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable', 'messages': []}

    cursor = connection.cursor(dictionary=True)
    try:
        binding = _resolve_active_binding(cursor, user_id, target_user_id)
        if not binding:
            return {'success': False, 'message': '当前尚未建立一对一辅导关系', 'messages': []}

        student_id = int(binding.get('student_id') or 0)
        coach_id = int(binding.get('coach_id') or 0)
        cursor.execute(
            """
            SELECT id, sender_id, receiver_id, message_type, content, media_url, metadata_json, created_at
            FROM coach_chat_messages
            WHERE student_id = %s AND coach_id = %s
            ORDER BY created_at ASC, id ASC
            """,
            (student_id, coach_id),
        )
        messages = []
        for row in cursor.fetchall() or []:
            metadata = {}
            try:
                metadata = json.loads(row.get('metadata_json') or '{}')
            except (TypeError, ValueError):
                metadata = {}
            sender_id = int(row.get('sender_id') or 0)
            media_path = _owned_media_path(row.get('media_url') or '', f'{MEDIA_URL_PREFIX}coach_media/chat_{sender_id}_')
            messages.append({
                'id': int(row.get('id') or 0),
                'sender_id': sender_id,
                'receiver_id': int(row.get('receiver_id') or 0),
                'message_type': row.get('message_type') or 'text',
                'content': row.get('content') or '',
                'media_url': _signed_media_url(media_path),
                'metadata': metadata,
                'created_at': _serialize_datetime(row.get('created_at')),
                'is_self': sender_id == user_id,
            })

        payload = {
            'success': True,
            'binding_id': int(binding.get('id') or 0),
            'student_id': student_id,
            'coach_id': coach_id,
            'peer_profile': {k: v for k, v in (get_user_profile(target_user_id) or {}).items()
                             if k in {'id', 'username', 'avatar_url'}},
            'messages': messages,
        }
        if binding.get('requester_role') == 'coach':
            payload['student_summary'] = _build_student_summary(cursor, student_id)
            payload['recent_records'] = _build_recent_records(cursor, student_id)
        return payload
    except Error as exc:
        print(f"Failed to get chat room: {exc}")
        return {'success': False, 'message': '加载聊天记录失败', 'messages': []}
    finally:
        cursor.close()
        connection.close()


def send_chat_message(sender_id: int, receiver_id: int, content: str = '', message_type: str = 'text', media_url: str = '', metadata: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    normalized_type = str(message_type or 'text').strip().lower()
    if normalized_type not in CHAT_MESSAGE_TYPES:
        normalized_type = 'text'
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        binding = _resolve_active_binding(cursor, sender_id, receiver_id)
        if not binding:
            return {'success': False, 'message': '当前尚未建立一对一辅导关系'}

        normalized_content = str(content or '').strip()
        normalized_media_url = _owned_media_path(str(media_url or '').strip(), f'{MEDIA_URL_PREFIX}coach_media/chat_{sender_id}_')
        if normalized_type == 'text' and not normalized_content:
            return {'success': False, 'message': '消息内容不能为空'}
        if normalized_type in {'image', 'video', 'audio'} and (
            not normalized_media_url or not (UPLOAD_DIR / normalized_media_url[len(MEDIA_URL_PREFIX):]).is_file()
        ):
            return {'success': False, 'message': '请先上传媒体文件'}

        student_id = int(binding.get('student_id') or 0)
        coach_id = int(binding.get('coach_id') or 0)
        cursor.execute(
            """
            INSERT INTO coach_chat_messages
            (student_id, coach_id, sender_id, receiver_id, message_type, content, media_url, metadata_json)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                student_id,
                coach_id,
                sender_id,
                receiver_id,
                normalized_type,
                normalized_content or None,
                normalized_media_url or None,
                json.dumps(metadata or {}, ensure_ascii=False),
            ),
        )
        connection.commit()
        return {
            'success': True,
            'message': '发送成功',
            'chat_message': {
                'id': int(cursor.lastrowid),
                'sender_id': sender_id,
                'receiver_id': receiver_id,
                'message_type': normalized_type,
                'content': normalized_content,
                'media_url': _signed_media_url(normalized_media_url),
                'metadata': metadata or {},
                'created_at': datetime.now().isoformat(),
                'is_self': True,
            },
        }
    except Error as exc:
        print(f"Failed to send chat message: {exc}")
        connection.rollback()
        return {'success': False, 'message': '发送消息失败'}
    finally:
        cursor.close()
        connection.close()


def save_chat_media(user_id: int, upload: UploadFile, contents: bytes) -> Dict[str, Any]:
    ensure_upload_dirs()
    extension = Path(upload.filename or '').suffix.lower()
    allowed = ALLOWED_IMAGE_EXTENSIONS | ALLOWED_VIDEO_EXTENSIONS | ALLOWED_AUDIO_EXTENSIONS
    if extension not in allowed:
        return {'success': False, 'message': '仅支持图片、视频或音频文件'}

    media_type = 'image' if extension in ALLOWED_IMAGE_EXTENSIONS else ('video' if extension in ALLOWED_VIDEO_EXTENSIONS else 'audio')
    max_bytes = MAX_VIDEO_BYTES if media_type == 'video' else MAX_IMAGE_BYTES
    if not contents or len(contents) > max_bytes:
        return {'success': False, 'message': f'文件为空或超过 {max_bytes // (1024 * 1024)} MB'}
    filename = f"chat_{user_id}_{uuid.uuid4().hex}{extension}"
    target_path = CHAT_MEDIA_DIR / filename
    try:
        with open(target_path, 'wb') as file_obj:
            file_obj.write(contents)
    except OSError as exc:
        print(f"Failed to save chat media: {exc}")
        return {'success': False, 'message': '保存媒体文件失败'}

    return {
        'success': True,
        'message': 'uploaded',
        'media_type': media_type,
        'media_url': _signed_media_url(f'{MEDIA_URL_PREFIX}coach_media/{filename}'),
    }


def create_live_guidance_request(student_id: int, coach_id: int) -> Dict[str, Any]:
    if not ensure_coach_feature_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        binding = _resolve_active_binding(cursor, student_id, coach_id)
        if not binding:
            return {'success': False, 'message': '当前尚未建立一对一辅导关系'}
        if int(binding.get('student_id') or 0) != student_id:
            return {'success': False, 'message': '仅学员可以发起实时指导'}

        cursor.execute(
            """
            INSERT INTO coach_live_sessions (student_id, coach_id, created_by, mode, status)
            VALUES (%s, %s, %s, 'one_way_video', 'pending')
            """,
            (student_id, coach_id, student_id),
        )
        session_id = int(cursor.lastrowid)
        _insert_system_message(cursor, student_id, coach_id, '学员发起了实时视频指导请求：学员开启摄像头，教练通过聊天进行动作纠正。', {'session_id': session_id, 'mode': 'one_way_video'})
        connection.commit()
        return {'success': True, 'message': '已向教练发起实时指导请求', 'session_id': session_id}
    except Error as exc:
        print(f"Failed to create live guidance request: {exc}")
        connection.rollback()
        return {'success': False, 'message': '发起实时指导失败'}
    finally:
        cursor.close()
        connection.close()
def _normalize_application_status(value: Any) -> str:
    text = str(value or '').strip().lower()
    return text if text in COACH_APPLICATION_STATUSES else 'pending'



def _safe_json_loads(value: Any, default: Any) -> Any:
    if value in (None, ''):
        return default
    try:
        data = json.loads(value) if isinstance(value, str) else value
    except Exception:
        return default
    return data if isinstance(data, type(default)) else default



def _normalize_string_list(value: Any, max_items: int = 12, max_len: int = 255) -> list[str]:
    parsed: list[Any]
    if value in (None, ''):
        return []
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return []
        try:
            decoded = json.loads(text)
            parsed = decoded if isinstance(decoded, list) else [text]
        except Exception:
            parsed = [line.strip('-* \t') for line in text.splitlines() if line.strip()]
    elif isinstance(value, (list, tuple, set)):
        parsed = list(value)
    else:
        return []

    result: list[str] = []
    for item in parsed[:max_items]:
        normalized = str(item or '').strip()
        if normalized:
            result.append(normalized[:max_len])
    return result



def _normalize_text_value(value: Any, max_len: int = 500) -> str:
    return _limit_text(str(value or '').strip(), max_len)



def _coach_application_status_text(status: str) -> str:
    return {
        'pending': '待审核',
        'approved': '已通过',
        'rejected': '未通过',
    }.get(status, '待审核')



def _coach_application_material_counts(materials: Dict[str, Any]) -> Dict[str, int]:
    keys = [
        'national_certificates',
        'cbba_certificates',
        'emergency_certificates',
        'physique_photos',
        'competition_results',
        'international_certificates',
        'health_reports',
        'no_crime_records',
        'success_case_images',
    ]
    return {key: len(_normalize_string_list(materials.get(key))) for key in keys}



def _normalize_coach_application_payload(payload: Dict[str, Any], user_profile: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    form = _read_json_payload(payload.get('form')) or _read_json_payload(payload)
    user = user_profile or {}
    basic_info = {
        'gender': str(form.get('gender') or user.get('gender') or '').strip(),
        'height_cm': _normalize_int(form.get('height_cm') if 'height_cm' in form else user.get('height_cm'), 100, 250),
        'weight_kg': _normalize_float(form.get('weight_kg') if 'weight_kg' in form else user.get('weight_kg'), 20, 300),
        'age': _normalize_int(form.get('age') if 'age' in form else user.get('age'), 5, 120),
        'specialties': _normalize_text_value(form.get('specialties') or form.get('expertise') or user.get('expertise'), 200),
        'self_intro': _normalize_text_value(form.get('self_intro') or form.get('introduction'), 500),
        'application_note': _normalize_text_value(form.get('application_note') or form.get('note'), 500),
    }
    materials = {
        'national_certificates': _normalize_string_list(form.get('national_certificates')),
        'cbba_certificates': _normalize_string_list(form.get('cbba_certificates')),
        'emergency_certificates': _normalize_string_list(form.get('emergency_certificates')),
        'physique_photos': _normalize_string_list(form.get('physique_photos'), 9),
        'competition_results': _normalize_string_list(form.get('competition_results')),
        'international_certificates': _normalize_string_list(form.get('international_certificates')),
        'health_reports': _normalize_string_list(form.get('health_reports')),
        'no_crime_records': _normalize_string_list(form.get('no_crime_records')),
        'success_case_images': _normalize_string_list(form.get('success_case_images'), 9),
        'cbba_note': _normalize_text_value(form.get('cbba_note'), 300),
        'competition_note': _normalize_text_value(form.get('competition_note'), 500),
        'international_note': _normalize_text_value(form.get('international_note'), 500),
        'success_cases_note': _normalize_text_value(form.get('success_cases_note'), 1000),
    }
    return {'basic_info': basic_info, 'materials': materials}



def _validate_coach_application(normalized_payload: Dict[str, Any]) -> str:
    materials = normalized_payload.get('materials') or {}
    if len(materials.get('national_certificates') or []) < 1:
        return '请上传国家职业资格证书（健身教练）'
    if len(materials.get('emergency_certificates') or []) < 1:
        return '请上传红十字救护员证或 AHA 急救证'
    if len(materials.get('physique_photos') or []) < 3:
        return '请上传近期全身形体照正面、背面、侧面三张'
    if len(materials.get('health_reports') or []) < 1:
        return '请上传 3 个月内健康证明或体检报告'
    if len(materials.get('no_crime_records') or []) < 1:
        return '请上传无犯罪记录证明'
    return ''



def _serialize_coach_application_row(row: Dict[str, Any], applicant: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if not row:
        return {}
    status = _normalize_application_status(row.get('status'))
    basic_info = _safe_json_loads(row.get('basic_info_json'), {})
    materials = _safe_json_loads(row.get('materials_json'), {})
    user_id = int(row.get('user_id') or 0)
    if not isinstance(materials, dict):
        materials = {}
    for field, values in materials.items():
        if isinstance(values, list):
            paths = [_owned_media_path(value, f'{MEDIA_URL_PREFIX}coach_applications/user_{user_id}/application_{user_id}_')
                     for value in values if isinstance(value, str)]
            materials[field] = [_signed_media_url(path) for path in paths if path]
    payload = {
        'id': int(row.get('id') or 0),
        'user_id': user_id,
        'status': status,
        'status_text': _coach_application_status_text(status),
        'basic_info': basic_info,
        'materials': materials,
        'material_counts': _coach_application_material_counts(materials),
        'review_note': row.get('review_note') or '',
        'reviewed_by': int(row.get('reviewed_by') or 0) or None,
        'reviewed_at': _serialize_datetime(row.get('reviewed_at')),
        'submitted_at': _serialize_datetime(row.get('submitted_at')),
        'updated_at': _serialize_datetime(row.get('updated_at')),
    }
    if applicant:
        payload['applicant'] = applicant
    return payload

def ensure_coach_application_tables() -> bool:
    if not check_db_connection():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor()
    try:
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS coach_applications (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                status VARCHAR(20) NOT NULL DEFAULT 'pending',
                basic_info_json LONGTEXT,
                materials_json LONGTEXT,
                review_note VARCHAR(500) DEFAULT NULL,
                reviewed_by INT DEFAULT NULL,
                reviewed_at DATETIME DEFAULT NULL,
                submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uk_coach_applications_user (user_id),
                INDEX idx_coach_applications_status (status),
                CONSTRAINT fk_coach_applications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
                CONSTRAINT fk_coach_applications_reviewed_by FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
            )
            """
        )
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS app_usage_events (
                id BIGINT AUTO_INCREMENT PRIMARY KEY,
                user_id INT DEFAULT NULL,
                role VARCHAR(20) NOT NULL DEFAULT 'guest',
                event_type VARCHAR(30) NOT NULL DEFAULT 'page_view',
                event_name VARCHAR(100) NOT NULL,
                page_path VARCHAR(120) DEFAULT NULL,
                extra_json TEXT,
                event_date DATE NOT NULL,
                event_month CHAR(7) NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                INDEX idx_app_usage_event_date (event_date),
                INDEX idx_app_usage_event_month (event_month),
                INDEX idx_app_usage_user (user_id),
                CONSTRAINT fk_app_usage_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
            )
            """
        )
        connection.commit()
        return True
    except Error as exc:
        print(f"Failed to ensure coach application tables: {exc}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()



def ensure_app_admin_user() -> bool:
    if not admin_features.admin_password:
        return True
    if not ensure_user_profile_columns():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor(dictionary=True)
    try:
        admin_username = str(admin_features.admin_username or '').strip() or 'admin'
        cursor.execute("SELECT id, email, password, role FROM users WHERE username = %s LIMIT 1", (admin_username,))
        existing = cursor.fetchone()
        if existing:
            if existing['role'] != 'admin':
                print('Configured administrator username belongs to a regular account')
                return False
            if _verify_password(admin_features.admin_password, existing['password']) == {'success': True, 'needs_upgrade': False}:
                return True
            email = existing.get('email') or _ensure_unique_generated_email_value(cursor, 'admin', admin_username)
            cursor.execute(
                """
                UPDATE users
                SET password = %s,
                    email = %s,
                    login_type = 'account',
                    role = 'admin',
                    coach_status = 'idle'
                WHERE id = %s
                """,
                (_hash_password(admin_features.admin_password), email, existing['id']),
            )
            cursor.execute('DELETE FROM app_sessions WHERE user_id = %s', (existing['id'],))
        else:
            email = _ensure_unique_generated_email_value(cursor, 'admin', admin_username)
            cursor.execute(
                """
                INSERT INTO users (username, password, email, phone, avatar_url, gender, height_cm, weight_kg, age, login_type, role)
                VALUES (%s, %s, %s, NULL, NULL, NULL, NULL, NULL, NULL, 'account', 'admin')
                """,
                (admin_username, _hash_password(admin_features.admin_password), email),
            )
        connection.commit()
        return True
    except Error as exc:
        print(f"Failed to ensure app admin user: {exc}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()



def _is_admin_user(cursor, user_id: int) -> bool:
    return _load_user_role(cursor, user_id) == 'admin'



def _apply_user_role_change(cursor, user_id: int, new_role: str, expertise: str = '') -> None:
    current_role = _load_user_role(cursor, user_id)

    if new_role == 'coach':
        cursor.execute(
            """
            UPDATE coach_bindings
            SET status = 'ended', ended_at = NOW()
            WHERE student_id = %s AND status = 'active'
            """,
            (user_id,),
        )
        cursor.execute(
            "UPDATE coach_binding_requests SET status = 'rejected' WHERE student_id = %s AND status = 'pending'",
            (user_id,),
        )
    elif current_role == 'coach':
        cursor.execute(
            """
            UPDATE coach_bindings
            SET status = 'ended', ended_at = NOW()
            WHERE coach_id = %s AND status = 'active'
            """,
            (user_id,),
        )
        cursor.execute(
            "UPDATE coach_binding_requests SET status = 'rejected' WHERE coach_id = %s AND status = 'pending'",
            (user_id,),
        )

    coach_status = 'busy' if new_role == 'coach' and _coach_is_busy(cursor, user_id) else 'idle'
    if new_role == 'coach' and expertise:
        cursor.execute(
            "UPDATE users SET role = %s, coach_status = %s, expertise = %s WHERE id = %s",
            (new_role, coach_status, expertise[:200], user_id),
        )
    else:
        cursor.execute(
            "UPDATE users SET role = %s, coach_status = %s WHERE id = %s",
            (new_role, coach_status, user_id),
        )



def get_coach_application_status(user_id: int) -> Dict[str, Any]:
    profile = get_user_profile(user_id)
    if not profile:
        return {'success': False, 'message': '用户不存在'}
    if not ensure_coach_application_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(
            """
            SELECT id, user_id, status, basic_info_json, materials_json, review_note, reviewed_by, reviewed_at, submitted_at, updated_at
            FROM coach_applications
            WHERE user_id = %s
            LIMIT 1
            """,
            (user_id,),
        )
        row = cursor.fetchone() or {}
        role = profile.get('role') or 'normal'
        return {
            'success': True,
            'user': profile,
            'application': _serialize_coach_application_row(row, profile) if row else None,
            'can_submit': role in {'normal', 'vip'},
            'is_coach': role == 'coach',
            'is_admin': role == 'admin',
        }
    except Error as exc:
        print(f"Failed to get coach application status: {exc}")
        return {'success': False, 'message': '获取申请状态失败'}
    finally:
        cursor.close()
        connection.close()



def submit_coach_application(user_id: int, payload: Dict[str, Any]) -> Dict[str, Any]:
    profile = get_user_profile(user_id)
    if not profile:
        return {'success': False, 'message': '用户不存在'}
    role = profile.get('role') or 'normal'
    if role == 'coach':
        return {'success': False, 'message': '当前已是教练身份'}
    if role == 'admin':
        return {'success': False, 'message': '管理员账号不可提交教练申请'}
    if role not in {'normal', 'vip'}:
        return {'success': False, 'message': '当前身份不可提交教练申请'}
    if not ensure_coach_application_tables():
        return {'success': False, 'message': 'database unavailable'}

    normalized_payload = _normalize_coach_application_payload(payload, profile)
    materials = normalized_payload['materials']
    for field, values in materials.items():
        if not isinstance(values, list):
            continue
        paths = [_owned_media_path(value, f'{MEDIA_URL_PREFIX}coach_applications/user_{user_id}/application_{user_id}_')
                 for value in values]
        if any(not path or not (UPLOAD_DIR / path[len(MEDIA_URL_PREFIX):]).is_file() for path in paths):
            return {'success': False, 'message': '部分申请材料不可用，请重新上传'}
        materials[field] = list(dict.fromkeys(paths))
    validation_message = _validate_coach_application(normalized_payload)
    if validation_message:
        return {'success': False, 'message': validation_message}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("SELECT id FROM coach_applications WHERE user_id = %s LIMIT 1", (user_id,))
        existing = cursor.fetchone()
        basic_info_json = json.dumps(normalized_payload.get('basic_info') or {}, ensure_ascii=False)
        materials_json = json.dumps(normalized_payload.get('materials') or {}, ensure_ascii=False)
        if existing:
            cursor.execute(
                """
                UPDATE coach_applications
                SET status = 'pending',
                    basic_info_json = %s,
                    materials_json = %s,
                    review_note = NULL,
                    reviewed_by = NULL,
                    reviewed_at = NULL,
                    submitted_at = NOW()
                WHERE id = %s
                """,
                (basic_info_json, materials_json, existing['id']),
            )
        else:
            cursor.execute(
                """
                INSERT INTO coach_applications (user_id, status, basic_info_json, materials_json)
                VALUES (%s, 'pending', %s, %s)
                """,
                (user_id, basic_info_json, materials_json),
            )
        connection.commit()
        return {
            'success': True,
            'message': '教练申请已提交，请等待管理员审核',
            **get_coach_application_status(user_id),
        }
    except Error as exc:
        print(f"Failed to submit coach application: {exc}")
        connection.rollback()
        return {'success': False, 'message': '提交教练申请失败'}
    finally:
        cursor.close()
        connection.close()



def save_coach_application_media(user_id: int, upload: UploadFile, contents: bytes) -> Dict[str, Any]:
    ensure_upload_dirs()
    extension = Path(upload.filename or '').suffix.lower()
    if extension not in ALLOWED_IMAGE_EXTENSIONS:
        return {'success': False, 'message': '仅支持 jpg、jpeg、png 图片'}
    if len(contents) == 0:
        return {'success': False, 'message': '文件内容为空'}
    if len(contents) > MAX_IMAGE_BYTES:
        return {'success': False, 'message': '单个文件不能超过 5MB'}

    user_dir = COACH_APPLICATION_DIR / f'user_{user_id}'
    user_dir.mkdir(parents=True, exist_ok=True)
    filename = f'application_{user_id}_{uuid.uuid4().hex}{extension}'
    target_path = user_dir / filename
    try:
        with open(target_path, 'wb') as file_obj:
            file_obj.write(contents)
    except OSError as exc:
        print(f"Failed to save coach application media: {exc}")
        return {'success': False, 'message': '保存申请材料失败'}

    return {
        'success': True,
        'message': 'uploaded',
        'media_url': _signed_media_url(f'{MEDIA_URL_PREFIX}coach_applications/user_{user_id}/{filename}'),
    }



def get_coach_detail(coach_id: int, viewer_id: int = 0) -> Dict[str, Any]:
    coach_profile = get_user_profile(coach_id)
    if not coach_profile:
        return {'success': False, 'message': '教练不存在'}
    if (coach_profile.get('role') or 'normal') != 'coach':
        return {'success': False, 'message': '当前用户不是教练'}
    if not ensure_coach_application_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(
            """
            SELECT id, user_id, status, basic_info_json, materials_json, review_note, reviewed_by, reviewed_at, submitted_at, updated_at
            FROM coach_applications
            WHERE user_id = %s AND status = 'approved'
            ORDER BY updated_at DESC
            LIMIT 1
            """,
            (coach_id,),
        )
        row = cursor.fetchone() or {}
        viewer = get_user_profile(viewer_id) if viewer_id > 0 else {}
        basic_info = _safe_json_loads(row.get('basic_info_json'), {}) if row else {}
        return {
            'success': True,
            'coach': {key: coach_profile.get(key) for key in (
                'id', 'username', 'avatar_url', 'gender', 'age', 'height_cm', 'weight_kg',
                'expertise', 'coach_status', 'coach_status_text',
            )},
            'viewer': viewer,
            'application': {'basic_info': {
                'specialties': basic_info.get('specialties', ''),
                'self_intro': basic_info.get('self_intro', ''),
            }} if row else None,
        }
    except Error as exc:
        print(f"Failed to get coach detail: {exc}")
        return {'success': False, 'message': '获取教练详情失败'}
    finally:
        cursor.close()
        connection.close()

def get_admin_user_detail(admin_user_id: int, target_user_id: int) -> Dict[str, Any]:
    if target_user_id <= 0:
        return {'success': False, 'message': '无效的用户'}
    if not ensure_coach_application_tables() or not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        if not _is_admin_user(cursor, admin_user_id):
            return {'success': False, 'message': '仅管理员可查看用户详情'}

        cursor.execute(
            """
            SELECT id, username, email, avatar_url, phone, gender, height_cm, weight_kg, age,
                   login_type, wechat_openid, role, ai_ask_count, coin_balance, expertise,
                   coach_status, vip_opened_at, created_at, updated_at
            FROM users
            WHERE id = %s
            LIMIT 1
            """,
            (target_user_id,),
        )
        row = cursor.fetchone() or {}
        if not row:
            return {'success': False, 'message': '用户不存在'}

        role = _normalize_role(row.get('role')) or 'normal'
        coach_busy = _coach_is_busy(cursor, target_user_id) if role == 'coach' else None
        user_payload = _serialize_user_row(row, coach_busy)

        cursor.execute(
            """
            SELECT id, status, basic_info_json, materials_json, review_note, reviewed_by, reviewed_at, submitted_at, updated_at, user_id
            FROM coach_applications
            WHERE user_id = %s
            LIMIT 1
            """,
            (target_user_id,),
        )
        application_row = cursor.fetchone() or {}

        summary_today = get_user_history_summary(target_user_id, 'today')
        summary_week = get_user_history_summary(target_user_id, 'week')
        summary_month = get_user_history_summary(target_user_id, 'month')
        recent_records = _build_recent_records(cursor, target_user_id, 20)

        return {
            'success': True,
            'user': user_payload,
            'coach_application': _serialize_coach_application_row(application_row, user_payload) if application_row else None,
            'history': {
                'today': summary_today.get('summary') or {'count': 0, 'duration_minutes': 0, 'avg_score': 0},
                'week': summary_week.get('summary') or {'count': 0, 'duration_minutes': 0, 'avg_score': 0},
                'month': summary_month.get('summary') or {'count': 0, 'duration_minutes': 0, 'avg_score': 0},
                'week_exercise_stats': summary_week.get('exercise_stats') or [],
                'month_exercise_stats': summary_month.get('exercise_stats') or [],
                'recent_records': recent_records,
            },
        }
    except Error as exc:
        print(f"Failed to get admin user detail: {exc}")
        return {'success': False, 'message': '获取用户详情失败'}
    finally:
        cursor.close()
        connection.close()

def list_admin_users(admin_user_id: int, keyword: str = '', role_filter: str = '') -> Dict[str, Any]:
    if not ensure_coach_application_tables() or not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable', 'users': []}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable', 'users': []}

    cursor = connection.cursor(dictionary=True)
    try:
        if not _is_admin_user(cursor, admin_user_id):
            return {'success': False, 'message': '仅管理员可查看用户列表', 'users': []}

        normalized_role = _normalize_role(role_filter)
        normalized_keyword = str(keyword or '').strip()
        sql = """
            SELECT u.id, u.username, u.email, u.avatar_url, u.phone, u.gender, u.height_cm, u.weight_kg, u.age,
                   u.login_type, u.wechat_openid, u.role, u.ai_ask_count, u.coin_balance, u.expertise,
                   u.coach_status, u.vip_opened_at, u.created_at, u.updated_at,
                   ca.status AS coach_application_status, ca.updated_at AS coach_application_updated_at
            FROM users u
            LEFT JOIN coach_applications ca ON ca.user_id = u.id
            WHERE 1 = 1
        """
        params: list[Any] = []
        if normalized_role:
            sql += " AND u.role = %s"
            params.append(normalized_role)
        if normalized_keyword:
            like_value = f"%{normalized_keyword}%"
            sql += " AND (u.username LIKE %s OR u.phone LIKE %s OR u.email LIKE %s)"
            params.extend([like_value, like_value, like_value])
        sql += " ORDER BY u.created_at DESC LIMIT 200"
        cursor.execute(sql, tuple(params))
        users = []
        for row in cursor.fetchall() or []:
            user_role = _normalize_role(row.get('role')) or 'normal'
            coach_busy = _coach_is_busy(cursor, int(row.get('id') or 0)) if user_role == 'coach' else None
            user_payload = _serialize_user_row(row, coach_busy)
            user_payload['coach_application_status'] = _normalize_application_status(row.get('coach_application_status')) if row.get('coach_application_status') else ''
            user_payload['coach_application_updated_at'] = _serialize_datetime(row.get('coach_application_updated_at'))
            users.append(user_payload)
        return {'success': True, 'users': users}
    except Error as exc:
        print(f"Failed to list admin users: {exc}")
        return {'success': False, 'message': '获取用户列表失败', 'users': []}
    finally:
        cursor.close()
        connection.close()



def update_admin_user_role(admin_user_id: int, target_user_id: int, role: str) -> Dict[str, Any]:
    normalized_role = _normalize_role(role)
    if normalized_role not in ADMIN_ASSIGNABLE_ROLES:
        return {'success': False, 'message': '仅支持设置为普通用户、VIP用户或教练'}
    if target_user_id <= 0:
        return {'success': False, 'message': '无效的用户'}
    if not ensure_coach_application_tables() or not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        if not _is_admin_user(cursor, admin_user_id):
            return {'success': False, 'message': '仅管理员可修改用户身份'}

        cursor.execute("SELECT id, role, expertise FROM users WHERE id = %s LIMIT 1", (target_user_id,))
        user_row = cursor.fetchone()
        if not user_row:
            return {'success': False, 'message': '用户不存在'}
        current_role = _normalize_role(user_row.get('role')) or 'normal'
        if current_role == 'admin':
            return {'success': False, 'message': '管理员身份请通过服务器配置维护'}

        _apply_user_role_change(cursor, target_user_id, normalized_role, str(user_row.get('expertise') or ''))
        connection.commit()
        return {
            'success': True,
            'message': '用户身份已更新',
            'user': get_user_profile(target_user_id),
        }
    except Error as exc:
        print(f"Failed to update admin user role: {exc}")
        connection.rollback()
        return {'success': False, 'message': '修改用户身份失败'}
    finally:
        cursor.close()
        connection.close()



def list_admin_coach_applications(admin_user_id: int, status: str = '') -> Dict[str, Any]:
    if not ensure_coach_application_tables():
        return {'success': False, 'message': 'database unavailable', 'applications': []}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable', 'applications': []}

    cursor = connection.cursor(dictionary=True)
    try:
        if not _is_admin_user(cursor, admin_user_id):
            return {'success': False, 'message': '仅管理员可查看教练申请', 'applications': []}

        normalized_status = _normalize_application_status(status) if status else ''
        sql = """
            SELECT id, user_id, status, basic_info_json, materials_json, review_note, reviewed_by, reviewed_at, submitted_at, updated_at
            FROM coach_applications
            WHERE 1 = 1
        """
        params: list[Any] = []
        if normalized_status:
            sql += " AND status = %s"
            params.append(normalized_status)
        sql += " ORDER BY submitted_at DESC LIMIT 200"
        cursor.execute(sql, tuple(params))
        applications = []
        for row in cursor.fetchall() or []:
            applicant = get_user_profile(int(row.get('user_id') or 0))
            applications.append(_serialize_coach_application_row(row, applicant))
        return {'success': True, 'applications': applications}
    except Error as exc:
        print(f"Failed to list admin coach applications: {exc}")
        return {'success': False, 'message': '获取教练申请失败', 'applications': []}
    finally:
        cursor.close()
        connection.close()



def review_admin_coach_application(admin_user_id: int, application_id: int, action: str, review_note: str = '') -> Dict[str, Any]:
    normalized_action = str(action or '').strip().lower()
    if normalized_action not in {'approve', 'reject'}:
        return {'success': False, 'message': '无效的审核动作'}
    if application_id <= 0:
        return {'success': False, 'message': '无效的申请编号'}
    if not ensure_coach_application_tables() or not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        if not _is_admin_user(cursor, admin_user_id):
            return {'success': False, 'message': '仅管理员可审核教练申请'}

        cursor.execute(
            """
            SELECT id, user_id, status, basic_info_json, materials_json
            FROM coach_applications
            WHERE id = %s
            LIMIT 1
            """,
            (application_id,),
        )
        application_row = cursor.fetchone()
        if not application_row:
            return {'success': False, 'message': '申请记录不存在'}

        next_status = 'approved' if normalized_action == 'approve' else 'rejected'
        cursor.execute(
            """
            UPDATE coach_applications
            SET status = %s,
                review_note = %s,
                reviewed_by = %s,
                reviewed_at = NOW()
            WHERE id = %s
            """,
            (next_status, _normalize_text_value(review_note, 500) or None, admin_user_id, application_id),
        )

        if next_status == 'approved':
            basic_info = _safe_json_loads(application_row.get('basic_info_json'), {})
            expertise = _normalize_text_value(basic_info.get('specialties') or '', 200)
            _apply_user_role_change(cursor, int(application_row.get('user_id') or 0), 'coach', expertise)

        connection.commit()
        applicant = get_user_profile(int(application_row.get('user_id') or 0))
        cursor.execute(
            """
            SELECT id, user_id, status, basic_info_json, materials_json, review_note, reviewed_by, reviewed_at, submitted_at, updated_at
            FROM coach_applications
            WHERE id = %s
            LIMIT 1
            """,
            (application_id,),
        )
        latest = cursor.fetchone() or {}
        return {
            'success': True,
            'message': '申请已审核完成',
            'application': _serialize_coach_application_row(latest, applicant),
            'user': applicant,
        }
    except Error as exc:
        print(f"Failed to review coach application: {exc}")
        connection.rollback()
        return {'success': False, 'message': '审核教练申请失败'}
    finally:
        cursor.close()
        connection.close()

def track_app_usage_event(user_id: int = 0, event_type: str = 'page_view', event_name: str = '', page_path: str = '', extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    if not ensure_coach_application_tables():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        normalized_user_id = int(user_id or 0)
        role = 'guest'
        if normalized_user_id > 0:
            cursor.execute("SELECT role FROM users WHERE id = %s LIMIT 1", (normalized_user_id,))
            user_row = cursor.fetchone() or {}
            if user_row:
                role = _normalize_role(user_row.get('role')) or 'normal'
            else:
                normalized_user_id = 0
        now = datetime.now()
        extra_payload = extra if isinstance(extra, dict) else {}
        cursor.execute(
            """
            INSERT INTO app_usage_events (user_id, role, event_type, event_name, page_path, extra_json, event_date, event_month)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                normalized_user_id or None,
                role,
                _normalize_text_value(event_type or 'page_view', 30) or 'page_view',
                _normalize_text_value(event_name or page_path or 'unknown', 100) or 'unknown',
                _normalize_text_value(page_path, 120) or None,
                json.dumps(extra_payload, ensure_ascii=False),
                now.date(),
                f'{now.year:04d}-{now.month:02d}',
            ),
        )
        connection.commit()
        return {'success': True}
    except Error as exc:
        print(f"Failed to track app usage: {exc}")
        connection.rollback()
        return {'success': False, 'message': '记录使用数据失败'}
    finally:
        cursor.close()
        connection.close()



def _recent_month_keys(total: int) -> list[str]:
    normalized_total = max(3, min(12, int(total or 6)))
    now = datetime.now()
    keys: list[str] = []
    for offset in range(normalized_total - 1, -1, -1):
        month_index = now.year * 12 + now.month - 1 - offset
        year = month_index // 12
        month = month_index % 12 + 1
        keys.append(f'{year:04d}-{month:02d}')
    return keys



def get_admin_overview(admin_user_id: int, days: int = 14, months: int = 6) -> Dict[str, Any]:
    if not ensure_coach_application_tables() or not ensure_user_profile_columns():
        return {'success': False, 'message': 'database unavailable'}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {'success': False, 'message': 'database unavailable'}

    cursor = connection.cursor(dictionary=True)
    try:
        if not _is_admin_user(cursor, admin_user_id):
            return {'success': False, 'message': '仅管理员可查看统计数据'}

        cursor.execute("SELECT COUNT(*) AS total FROM users WHERE role <> 'admin'")
        total_users = int((cursor.fetchone() or {}).get('total') or 0)

        cursor.execute(
            """
            SELECT role, COUNT(*) AS total
            FROM users
            WHERE role <> 'admin'
            GROUP BY role
            """
        )
        role_counts = {'normal': 0, 'vip': 0, 'coach': 0}
        for row in cursor.fetchall() or []:
            role_key = _normalize_role(row.get('role')) or 'normal'
            if role_key in role_counts:
                role_counts[role_key] = int(row.get('total') or 0)

        cursor.execute("SELECT COUNT(*) AS total FROM app_usage_events")
        usage_total = int((cursor.fetchone() or {}).get('total') or 0)

        active_since = datetime.now() - timedelta(days=30)
        cursor.execute(
            """
            SELECT COUNT(DISTINCT e.user_id) AS total
            FROM app_usage_events e
            JOIN users u ON u.id = e.user_id
            WHERE e.user_id IS NOT NULL AND e.created_at >= %s AND u.role <> 'admin'
            """,
            (active_since,),
        )
        active_users = int((cursor.fetchone() or {}).get('total') or 0)

        normalized_days = max(7, min(60, int(days or 14)))
        start_date = (datetime.now() - timedelta(days=normalized_days - 1)).date()
        cursor.execute(
            """
            SELECT event_date, COUNT(*) AS total
            FROM app_usage_events
            WHERE event_date >= %s
            GROUP BY event_date
            ORDER BY event_date ASC
            """,
            (start_date,),
        )
        daily_map: Dict[str, int] = {}
        for row in cursor.fetchall() or []:
            event_date = row.get('event_date')
            key = event_date.isoformat() if hasattr(event_date, 'isoformat') else str(event_date)
            daily_map[key] = int(row.get('total') or 0)
        daily_series = []
        for offset in range(normalized_days):
            current_date = start_date + timedelta(days=offset)
            key = current_date.isoformat()
            daily_series.append({
                'date': key,
                'label': current_date.strftime('%m-%d'),
                'value': daily_map.get(key, 0),
            })

        month_keys = _recent_month_keys(months)
        cursor.execute(
            """
            SELECT event_month, COUNT(*) AS total
            FROM app_usage_events
            WHERE event_month >= %s
            GROUP BY event_month
            ORDER BY event_month ASC
            """,
            (month_keys[0],),
        )
        monthly_map = {str(row.get('event_month') or ''): int(row.get('total') or 0) for row in cursor.fetchall() or []}
        monthly_series = [
            {'month': key, 'label': key[5:], 'value': monthly_map.get(key, 0)}
            for key in month_keys
        ]

        return {
            'success': True,
            'overview': {
                'user_total': total_users,
                'active_user_total': active_users,
                'usage_total': usage_total,
                'role_counts': role_counts,
            },
            'daily_series': daily_series,
            'monthly_series': monthly_series,
        }
    except Error as exc:
        print(f"Failed to get admin overview: {exc}")
        return {'success': False, 'message': '获取统计数据失败'}
    finally:
        cursor.close()
        connection.close()

def _wechat_credentials() -> tuple[str, str]:
    if APP_HOST not in ("127.0.0.1", "localhost", "::1"):
        return os.getenv("WECHAT_APP_ID", "").strip(), os.getenv("WECHAT_APP_SECRET", "").strip()

    try:
        settings = dotenv_values(BASE_DIR / ".env", encoding="utf-8-sig")
    except (OSError, UnicodeError):
        settings = {}
    settings.update(_WECHAT_ENV)
    app_id = (settings.get("WECHAT_APP_ID") or "").strip()
    secret = (settings.get("WECHAT_APP_SECRET") or "").strip()
    if not app_id:
        project = BASE_DIR.parent / "VersionSportMiniProgram" / "project.config.json"
        try:
            config = json.loads(project.read_text(encoding="utf-8-sig"))
            candidate = str(config.get("appid") or "").strip() if isinstance(config, dict) else ""
            if re.fullmatch(r"wx[0-9a-fA-F]{16}", candidate):
                app_id = candidate
        except (OSError, ValueError):
            pass
    return app_id, secret


def _wechat_credentials_ready() -> bool:
    return all(_wechat_credentials())


def _wechat_json_request(url: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    data = None
    headers = {"Accept": "application/json"}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"

    request = urllib.request.Request(
        url,
        data=data,
        headers=headers,
        method="POST" if data is not None else "GET",
    )

    try:
        with urllib.request.urlopen(request, timeout=8) as response:
            charset = response.headers.get_content_charset() or "utf-8"
            raw = response.read().decode(charset, errors="ignore")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="ignore")
        try:
            return json.loads(raw) if raw else {"errcode": exc.code, "errmsg": str(exc)}
        except Exception:
            return {"errcode": exc.code, "errmsg": raw or str(exc)}
    except Exception as exc:
        return {"errcode": -1, "errmsg": str(exc)}


def _build_wechat_url(path: str, params: Dict[str, Any]) -> str:
    return f"https://api.weixin.qq.com{path}?{urllib.parse.urlencode(params)}"


def _compose_wechat_error(action: str, data: Dict[str, Any], default_message: str) -> str:
    errcode = data.get("errcode")
    errmsg = str(data.get("errmsg") or "").strip()
    suffix = []
    if errcode not in (None, "", 0, "0"):
        suffix.append(f"errcode={errcode}")
    if errmsg:
        suffix.append(errmsg)
    if suffix:
        return f"{action}: {'; '.join(suffix)}"
    return f"{action}: {default_message}"


def _exchange_wechat_code(login_code: Any) -> Dict[str, Any]:
    code = str(login_code or "").strip()
    if not code:
        return {"success": False, "message": "Missing WeChat login code"}
    app_id, secret = _wechat_credentials()
    if not app_id or not secret:
        return {"success": False, "code": "WECHAT_NOT_CONFIGURED", "message": WECHAT_CONFIG_ERROR_MESSAGE}

    data = _wechat_json_request(
        _build_wechat_url(
            "/sns/jscode2session",
            {
                "appid": app_id,
                "secret": secret,
                "js_code": code,
                "grant_type": "authorization_code",
            },
        )
    )

    openid = _normalize_wechat_openid(data.get("openid"))
    session_key = str(data.get("session_key") or "").strip()
    if data.get("errcode") or not openid or not session_key:
        return {
            "success": False,
            "message": "微信登录暂不可用，请重试或使用账号密码登录",
        }

    return {
        "success": True,
        "openid": openid,
        "session_key": session_key,
        "unionid": str(data.get("unionid") or "").strip() or None,
    }


def _get_wechat_access_token(force_refresh: bool = False) -> Dict[str, Any]:
    app_id, secret = _wechat_credentials()
    if not app_id or not secret:
        return {"success": False, "code": "WECHAT_NOT_CONFIGURED", "message": WECHAT_CONFIG_ERROR_MESSAGE}
    key = hashlib.sha256(f"{app_id}:{secret}".encode()).digest()
    now = datetime.utcnow()
    cached = WECHAT_ACCESS_TOKEN_CACHE.copy()
    if not force_refresh and cached.get("key") == key and cached["expires_at"] > now:
        return {"success": True, "access_token": cached["value"]}

    data = _wechat_json_request(
        _build_wechat_url(
            "/cgi-bin/token",
            {
                "grant_type": "client_credential",
                "appid": app_id,
                "secret": secret,
            },
        )
    )

    access_token = str(data.get("access_token") or "").strip()
    if data.get("errcode") or not access_token:
        return {
            "success": False,
            "message": _compose_wechat_error("Failed to get WeChat access_token", data, "token request failed"),
        }

    expires_in = int(data.get("expires_in") or 7200)
    WECHAT_ACCESS_TOKEN_CACHE.update(
        key=key, value=access_token, expires_at=now + timedelta(seconds=max(expires_in - 300, 300))
    )
    return {"success": True, "access_token": access_token}


def login_wechat_user(payload: Dict[str, Any]) -> Dict[str, Any]:
    code = str(payload.get("code") or "").strip()
    if not code:
        return {"success": False, "message": "缺少微信登录凭证 code"}

    session_result = _exchange_wechat_code(code)
    if not session_result.get("success"):
        return session_result

    if not check_db_connection():
        return {"success": False, "message": "database unavailable"}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {"success": False, "message": "database unavailable"}

    cursor = connection.cursor(dictionary=True)
    try:
        wechat_openid = session_result["openid"]
        cursor.execute("SELECT id FROM users WHERE wechat_openid = %s LIMIT 1", (wechat_openid,))
        existing = cursor.fetchone()
        if not existing:
            return {"success": False, "code": "WECHAT_ACCOUNT_NOT_REGISTERED", "message": "该微信尚未注册，请先注册"}

        cursor.execute("UPDATE users SET login_type = %s WHERE id = %s", ("wechat", existing["id"]))
        connection.commit()
        user_id = existing['id']
    except Error as e:
        print(f"Failed to login wechat user: {e}")
        connection.rollback()
        return {"success": False, "message": "WeChat login failed"}
    except Exception as e:
        print(f"Unexpected error while logging in wechat user: {e}")
        connection.rollback()
        return {"success": False, "message": "WeChat login failed"}
    finally:
        cursor.close()
        connection.close()
    return {"success": True, "message": "登录成功", "user": get_user_profile(user_id)}


def login_account_user(payload: Dict[str, Any]) -> Dict[str, Any]:
    account = str(payload.get("account") or payload.get("username") or "").strip()
    password = str(payload.get("password") or "")
    if not account:
        return {"success": False, "message": "Please enter an account"}
    if not password:
        return {"success": False, "message": "Please enter a password"}

    if not check_db_connection():
        return {"success": False, "message": "database unavailable"}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {"success": False, "message": "database unavailable"}

    cursor = connection.cursor(dictionary=True)
    try:
        normalized_phone = _normalize_phone(account) if re.fullmatch(r"[0-9 +()-]+", account) else ""
        cursor.execute(
            """
            SELECT id, password, role
            FROM users
            WHERE username = %s OR email = %s OR phone = NULLIF(%s, '')
            ORDER BY (phone = %s AND phone_verified_at IS NOT NULL) DESC
            LIMIT 1
            """,
            (account, account, normalized_phone, normalized_phone),
        )
        existing = cursor.fetchone()
        if not existing or (existing['role'] == 'admin' and password in {'admin123456', 'change_admin_password'}):
            return {"success": False, "message": "账号或密码错误"}

        password_check = _verify_password(password, existing.get("password"))
        if not password_check.get("success"):
            return {"success": False, "message": "账号或密码错误"}

        # 密码计算期间不锁定候选账号。只在发放会话前锁定已验证的那一行并复核。
        cursor.execute(
            """SELECT password FROM users WHERE id = %s
               AND (username = %s OR email = %s OR phone = NULLIF(%s, '')) FOR UPDATE""",
            (existing["id"], account, account, normalized_phone),
        )
        current = cursor.fetchone()
        if not current or current["password"] != existing["password"]:
            return {"success": False, "message": "账号或密码错误"}

        if password_check.get("needs_upgrade"):
            cursor.execute(
                "UPDATE users SET password = %s, login_type = %s WHERE id = %s",
                (_hash_password(password), "account", existing["id"]),
            )
        else:
            cursor.execute("UPDATE users SET login_type = %s WHERE id = %s", ("account", existing["id"]))
        user_id = existing['id']
        # 与重置密码使用同一用户行锁，防止旧密码刚验证通过，重置后才补发登录令牌。
        session = _insert_app_session(cursor, user_id)
        connection.commit()
    except Error as e:
        print(f"Failed to login account user: {e}")
        connection.rollback()
        return {"success": False, "message": "Account login failed"}
    finally:
        cursor.close()
        connection.close()
    return {"success": True, "message": "登录成功", "user": get_user_profile(user_id), **session}


def _normalize_registration_phone(payload: Dict[str, Any]) -> Dict[str, Any]:
    phone_raw = payload.get("phone")
    if phone_raw in (None, ""):
        return {"success": True, "phone": None}

    phone = _normalize_phone(phone_raw)
    if not phone:
        return {"success": False, "message": "请输入正确的 11 位手机号"}
    return {"success": True, "phone": phone}


def _ensure_unique_generated_email_value(cursor, namespace: str, seed: str) -> str:
    base_email = _build_local_email(namespace, seed)
    if "@" not in base_email:
        base_email = f"{namespace}_{uuid.uuid4().hex[:8]}@versionsport.local"

    local_part, domain_part = base_email.split("@", 1)
    candidate = base_email
    index = 1
    while True:
        cursor.execute("SELECT id FROM users WHERE email = %s LIMIT 1", (candidate,))
        if not cursor.fetchone():
            return candidate
        candidate = f"{local_part}_{index}@{domain_part}"
        index += 1


def register_account_user(payload: Dict[str, Any]) -> Dict[str, Any]:
    username = _sanitize_username(payload.get("username"))
    password = str(payload.get("password") or "")
    avatar_url = str(payload.get("avatar_url") or "").strip() or None
    updates = _build_profile_updates(payload)
    phone_result = _normalize_registration_phone(payload)

    if not username:
        return {"success": False, "message": "Please enter a username"}
    if len(password) < 6:
        return {"success": False, "message": "Password must be at least 6 characters"}
    if not phone_result.get("success"):
        return phone_result

    if not check_db_connection():
        return {"success": False, "message": "database unavailable"}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {"success": False, "message": "database unavailable"}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("SELECT id FROM users WHERE username = %s LIMIT 1", (username,))
        if cursor.fetchone():
            return {"success": False, "message": "Username already registered"}

        phone = phone_result.get("phone")
        if phone:
            cursor.execute("SELECT id FROM users WHERE phone = %s LIMIT 1", (phone,))
            if cursor.fetchone():
                return {"success": False, "message": "Phone number already registered"}

        email = _ensure_unique_generated_email_value(cursor, "account", username)
        cursor.execute(
            """
            INSERT INTO users (username, password, email, phone, avatar_url, gender, height_cm, weight_kg, age, login_type)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                username,
                _hash_password(password),
                email,
                phone,
                avatar_url,
                updates.get("gender"),
                updates.get("height_cm"),
                updates.get("weight_kg"),
                updates.get("age"),
                "account",
            ),
        )
        connection.commit()
        user_id = cursor.lastrowid
    except Error as e:
        print(f"Failed to register account user: {e}")
        connection.rollback()
        return {"success": False, "message": "Account registration failed"}
    finally:
        cursor.close()
        connection.close()
    return {"success": True, "message": "注册成功", "user": get_user_profile(user_id)}


def login_or_register_wechat(payload: Dict[str, Any]) -> Dict[str, Any]:
    code = str(payload.get("code") or "").strip()
    session_result = _exchange_wechat_code(code)
    if not session_result.get("success"):
        return session_result
    wechat_openid = session_result["openid"]

    username = _sanitize_username(payload.get("username")) or f"wechat_user_{wechat_openid[-4:]}"
    avatar_url = str(payload.get("avatar_url") or "").strip() or None
    updates = _build_profile_updates(payload)
    password_result = _resolve_register_password(payload)
    phone_result = _normalize_registration_phone(payload)
    if not password_result.get("success"):
        return password_result
    if not phone_result.get("success"):
        return phone_result

    if not check_db_connection():
        return {"success": False, "message": "database unavailable"}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {"success": False, "message": "database unavailable"}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("SELECT id FROM users WHERE wechat_openid = %s LIMIT 1", (wechat_openid,))
        existing = cursor.fetchone()

        if existing:
            return {"success": False, "message": "WeChat account already registered. Please log in directly"}

        phone = phone_result.get("phone")
        if phone:
            cursor.execute("SELECT id FROM users WHERE phone = %s LIMIT 1", (phone,))
            if cursor.fetchone():
                return {"success": False, "message": "Phone number already registered"}

        cursor.execute("SELECT id FROM users WHERE username = %s LIMIT 1", (username,))
        if cursor.fetchone():
            return {"success": False, "message": "该昵称已被使用，请换一个昵称"}
        email = _ensure_unique_generated_email_value(cursor, "wechat", wechat_openid)
        cursor.execute(
            """
            INSERT INTO users (username, password, email, phone, avatar_url, gender, height_cm, weight_kg, age, login_type, wechat_openid)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                username,
                password_result["password_hash"],
                email,
                phone,
                avatar_url,
                updates.get("gender"),
                updates.get("height_cm"),
                updates.get("weight_kg"),
                updates.get("age"),
                "wechat",
                wechat_openid,
            ),
        )
        connection.commit()
        user_id = cursor.lastrowid
    except Error as e:
        print(f"Failed to login or register wechat user: {e}")
        connection.rollback()
        return {"success": False, "message": "WeChat quick registration failed"}
    except Exception as e:
        print(f"Unexpected error while logging in or registering wechat user: {e}")
        connection.rollback()
        return {"success": False, "message": "WeChat quick registration failed"}
    finally:
        cursor.close()
        connection.close()
    return {"success": True, "message": "注册成功", "user": get_user_profile(user_id)}


def _read_json_payload(data: Any) -> Dict[str, Any]:    return data if isinstance(data, dict) else {}


def _save_avatar_file(user_id: int, upload: UploadFile, contents: bytes) -> Dict[str, Any]:
    ensure_upload_dirs()
    extension = os.path.splitext(upload.filename or "")[1].lower() or ".png"
    filename = f"user_{user_id}_{uuid.uuid4().hex}{extension}"
    target_path = AVATAR_DIR / filename

    try:
        with open(target_path, "wb") as file_obj:
            file_obj.write(contents)
    except PermissionError as exc:
        print(f"Avatar storage permission error: {exc}")
        return {"success": False, "message": "Avatar storage directory is not writable on the server"}
    except OSError as exc:
        print(f"Failed to write avatar file: {exc}")
        return {"success": False, "message": "Failed to save avatar file"}

    avatar_url = f"/static/uploads/avatars/{filename}"
    if not update_user_avatar(user_id, avatar_url):
        return {"success": False, "message": "Failed to update user avatar"}

    return {"success": True, "message": "uploaded", "avatar_url": avatar_url, "user": get_user_profile(user_id)}

def _normalize_filename(upload: UploadFile) -> str:
    return (upload.filename or "").strip().lower()


def _normalize_mime(upload: UploadFile) -> str:
    return (upload.content_type or "").strip().lower()


def _pick_upload(primary: Optional[UploadFile], fallback: Optional[UploadFile]) -> Optional[UploadFile]:
    return primary or fallback


def _limit_text(text: str, max_len: int = 200) -> str:
    source = (text or "").strip()
    return source if len(source) <= max_len else source[:max_len].rstrip()


def _format_score_items(detailed_scores: Dict[str, Any]) -> str:
    if not detailed_scores:
        return "暂无分项得分"

    name_map = {
        "angle": "关节角度",
        "amplitude": "动作幅度",
        "speed": "动作节奏",
        "symmetry": "左右对称性",
        "alignment": "身体对齐",
        "leg_width": "站距",
    }
    lines = []
    for key, value in detailed_scores.items():
        label = name_map.get(key, "其他维度")
        try:
            score = round(float(value), 2)
        except Exception:
            score = 0
        lines.append(f"- {label}: {score}")
    return "\n".join(lines)


def _build_rule_based_advice(
    exercise_type: str, total_score: float, detailed_scores: Dict[str, Any], *, photo: bool = False,
) -> str:
    if total_score >= 90:
        diagnosis = "可见姿势与参考角度较为接近。"
    elif total_score >= 75:
        diagnosis = "动作质量良好，个别细节可进一步优化。"
    else:
        diagnosis = "部分姿势与参考位置有差距，可结合拍摄角度复查。"

    suggestion_map = {
        "angle": "请对照动作示范检查关节角度。",
        "amplitude": "建议完成完整动作幅度，避免半程动作。",
        "speed": "请检查每次动作的节奏，留意过快的往返或较长的停顿。",
        "symmetry": "画面中左右角度差异较大，请检查拍摄方向和两侧动作是否同步。",
        "alignment": "收紧核心肌群，保持躯干在动作全程中处于中立位。",
        "leg_width": "保持稳定的站距，避免过宽或过窄。",
    }
    target_map = {
        "squat": "膝关节沿脚尖方向运动，站起时保持躯干稳定。",
        "pushup": "肩、髋、踝保持在一条直线上，肘关节自然屈伸。",
        "plank": "避免塌腰或拱臀，全程保持核心收紧。",
        "lunge": "垂直下蹲，前侧膝关节对准脚尖方向保持稳定。",
        "jumping_jack": "手脚同步开合，落地时保持稳定站距。",
        "shoulder_press": "垂直向上推举，推至顶点时避免耸肩。",
        "bicep_curl": "肘关节贴近躯干两侧，避免上臂前后摆动。",
    }

    weak_items = []
    for key, value in (detailed_scores or {}).items():
        try:
            score = float(value)
        except Exception:
            continue
        if score < 75:
            weak_items.append((score, key))

    weak_items.sort(key=lambda item: item[0])
    suggestions = [suggestion_map[key] for _, key in weak_items[:2] if key in suggestion_map]
    if not suggestions:
        suggestions.append("可拍摄完整往返或持续支撑的视频，查看动态评估。" if photo else "请继续保持动作控制。")

    advice = "\n".join([
        f"- 综合评估：{diagnosis}",
        f"- 改进建议：{''.join(suggestions)}",
        f"- 动作要点：{target_map.get(exercise_type, '保持节奏稳定，注意呼吸配合。')}",
    ])
    return _limit_text(advice, 200)


def _build_ai_prompt(exercise_type: str, result: Dict[str, Any], detailed_scores: Dict[str, Any]) -> str:
    total_score = result.get("score")
    if total_score is None:
        total_score = (result.get("summary") or {}).get("avg_score", 0)

    base_feedback = result.get("feedback") or (result.get("summary") or {}).get("most_common_feedback", "")
    score_items_text = _format_score_items(detailed_scores)
    basis = result.get("score_basis") or (result.get("summary") or {}).get("score_basis")
    evidence = {
        "pose": "仅一张照片。只评价可见姿势，不推断速度、运动幅度、次数或稳定性。",
        "repetitions": "仅汇总已完成的往返动作，每次等权。",
        "hold": "仅按有效支撑时间加权汇总。",
    }.get(basis, "仅依据提供的评分项。")

    return (
        "你是一名专业运动教练。请根据以下信息，用简体中文给出简洁的动作纠正建议。\n"
        f"评分范围：{evidence}缺失的分项无法判断。\n"
        f"运动类型：{EXERCISE_LABELS.get(exercise_type, '运动训练')}\n"
        f"总分：{round(float(total_score or 0), 2)}\n"
        f"实时反馈：{base_feedback}\n"
        f"各维度评分：\n{score_items_text}\n"
        "请用简体中文回答，使用 Markdown 列表格式，控制在 200 字以内，按以下结构输出：\n"
        "- 总体评价：用一两句话概括动作质量\n"
        "- 具体建议：针对薄弱维度逐条给出纠正方法\n"
        "- 动作要点：给出该动作最关键的一条技术提示\n"
    )


def _call_external_ai(prompt: str) -> Optional[str]:
    if not AI_API_BASE_URL or not AI_API_KEY:
        return None

    payload = {
        "model": AI_MODEL,
        "messages": [
            {"role": "system", "content": "你是运动教练。包括用户用英文提问时，都只用简体中文给出清晰、具体的建议。"},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.3,
        "max_tokens": 600,
    }
    try:
        req = urllib.request.Request(
            AI_API_BASE_URL,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {AI_API_KEY}"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=12) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        choice = data["choices"][0]
        if choice.get("finish_reason") in {"length", "content_filter"}:
            return None
        content = choice["message"]["content"]
        if isinstance(content, list):
            content = "\n".join(
                part["text"] for part in content if isinstance(part, dict) and isinstance(part.get("text"), str)
            )
        return content if isinstance(content, str) else None
    except (OSError, HTTPExceptionFromClient, ValueError, KeyError, IndexError, TypeError, AttributeError):
        return None


def _extract_detailed_scores(result: Dict[str, Any]) -> Dict[str, Any]:
    if result.get("detailed_scores"):
        return result["detailed_scores"]

    summary = result.get("summary") or {}
    if summary.get("detailed_scores_avg"):
        return summary.get("detailed_scores_avg") or {}

    frames = result.get("frames") or []
    accum: Dict[str, float] = {}
    counts: Dict[str, int] = {}
    for frame in frames:
        detailed = frame.get("detailed_scores") or {}
        for key, value in detailed.items():
            try:
                numeric = float(value)
            except Exception:
                continue
            accum[key] = accum.get(key, 0.0) + numeric
            counts[key] = counts.get(key, 0) + 1

    avg_scores = {}
    for key, total in accum.items():
        if counts.get(key):
            avg_scores[key] = round(total / counts[key], 2)
    return avg_scores


def generate_ai_feedback(exercise_type: str, result: Dict[str, Any], allow_cloud: bool = False) -> str:
    detailed_scores = _extract_detailed_scores(result)
    total_score = result.get("score")
    if total_score is None:
        total_score = (result.get("summary") or {}).get("avg_score", 0)

    if allow_cloud:
        prompt = _build_ai_prompt(exercise_type, result, detailed_scores)
        ai_text = coach_zh.chinese_answer(_call_external_ai(prompt))
        if ai_text:
            return _limit_text(ai_text, 200)

    return _build_rule_based_advice(exercise_type, float(total_score or 0), detailed_scores,
                                    photo=result.get("score_basis") == "pose")


def _coach_doc_to_prompt_text(doc: Dict[str, Any]) -> str:
    title = str(doc.get("title") or "").strip()
    summary = str(doc.get("summary") or "").strip()
    steps = [str(item).strip() for item in (doc.get("steps") or []) if str(item).strip()]
    mistakes = [str(item).strip() for item in (doc.get("mistakes") or []) if str(item).strip()]
    breathing = str(doc.get("breathing") or "").strip()
    progression = str(doc.get("progression") or "").strip()

    sections = []
    if title:
        sections.append(f"主题：{title}")
    if summary:
        sections.append(f"概述：{summary}")
    if steps:
        sections.append("关键步骤：" + "；".join(steps))
    if mistakes:
        sections.append("常见错误：" + "；".join(mistakes))
    if breathing:
        sections.append(f"呼吸方法：{breathing}")
    if progression:
        sections.append(f"进阶建议：{progression}")
    return "\n".join(sections)



def _coach_doc_to_card(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": doc.get("id"),
        "title": doc.get("title"),
        "summary": doc.get("summary"),
        "keywords": list(doc.get("keywords") or [])[:3],
    }



def _normalize_chat_history(history: Any, limit: int = 6) -> list[Dict[str, str]]:
    if not isinstance(history, list):
        return []

    normalized: list[Dict[str, str]] = []
    for item in history[-limit:]:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip().lower()
        content = _limit_text(str(item.get("content") or "").strip(), 300)
        if role not in {"user", "assistant"} or not content:
            continue
        normalized.append({"role": role, "content": content})
    return normalized






def _build_coach_suggestions(knowledge_docs: list[Dict[str, Any]]) -> list[str]:
    suggestions: list[str] = []
    for doc in knowledge_docs:
        for item in doc.get("suggested_questions") or []:
            question = str(item or "").strip()
            if question and question not in suggestions:
                suggestions.append(question)

    for item in coach_zh.COACH_DEFAULT_SUGGESTIONS:
        if item not in suggestions:
            suggestions.append(item)

    return suggestions[:4]



def _safe_int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0



def _safe_float(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0



def _merge_coach_user_profile(user_id: int, user_profile: Any = None) -> Dict[str, Any]:
    merged: Dict[str, Any] = {}
    if isinstance(user_profile, dict):
        merged.update(user_profile)

    if user_id > 0:
        try:
            fetched_profile = get_user_profile(user_id) or {}
            if isinstance(fetched_profile, dict):
                merged = {**merged, **fetched_profile}
        except Exception as exc:
            print(f"Failed to load coach user profile: {exc}")

    return merged



def _build_basic_profile_context(user_id: int = 0, user_profile: Any = None) -> str:
    profile = _merge_coach_user_profile(user_id, user_profile)
    if not profile or not profile.get("id"):
        return "暂无用户身体数据。"

    gender_map = {"男": "男", "女": "女", "其他": "其他", "保密": "未设置"}
    gender = gender_map.get(str(profile.get("gender") or ""), "未设置")
    age = profile.get("age")
    height_cm = profile.get("height_cm")
    weight_kg = profile.get("weight_kg")

    profile_parts = []
    if gender != "未设置":
        profile_parts.append(f"性别：{gender}")
    if age is not None:
        profile_parts.append(f"年龄：{age}岁")
    if height_cm is not None:
        profile_parts.append(f"身高：{height_cm}cm")
    if weight_kg is not None and float(weight_kg or 0) > 0:
        profile_parts.append(f"体重：{round(float(weight_kg), 1)}kg")
    
    if not profile_parts:
        return "暂无用户身体数据。"
    return "用户基础信息：" + "，".join(profile_parts) + "。"



def _build_user_training_context(user_id: int = 0, user_profile: Any = None) -> str:
    profile_text = _build_basic_profile_context(user_id, user_profile)
    if user_id <= 0 or not check_db_connection():
        return f"{profile_text} 暂无登录训练记录。"

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return f"{profile_text} 暂无训练记录。"

    cursor = connection.cursor(dictionary=True)
    try:
        week = _build_training_week(cursor, user_id)
        rows = week["exercise_stats"]
        if not rows:
            return f"{profile_text} 过去7天没有训练记录，请按新手标准给出保守建议。"

        summary = week["summary"]
        score_text = (f"已评分动作的平均得分 {summary['avg_score']}"
                      if summary['scored_count'] else "没有动作评分")
        top_exercises = [
            EXERCISE_LABELS.get(str(row.get("exercise_type") or ""), str(row.get("exercise_type") or "未知动作"))
            for row in rows[:3]
        ]
        top_text = "、".join(top_exercises) if top_exercises else "暂无明显偏好动作"
        return (
            f"{profile_text} 近7天共完成 {summary['count']} 次训练，总时长 {summary['duration_seconds']} 秒，{score_text}。"
            f"主要训练动作：{top_text}。"
            f"请根据用户近期的训练量和身体数据给出个性化进阶建议。"
        )
    except Error as exc:
        print(f"Failed to build user context: {exc}")
        return f"{profile_text} 暂无训练记录。"
    finally:
        cursor.close()
        connection.close()


def _build_ai_coach_prompt(question, knowledge_docs, history, user_context):
    history_text = "\n".join(
        f"{'用户' if item['role'] == 'user' else '教练'}：{item['content']}" for item in history
    )
    knowledge_text = "\n\n".join(_coach_doc_to_prompt_text(doc) for doc in knowledge_docs)
    return (
        "请用简体中文直接回答用户最新的问题，结合之前的对话理解省略的动作名称。"
        "先给出结论和能执行的建议。问候要简短，问动作时再分步骤。"
        "不编造个人数据，不做医疗诊断。使用纯文本，不输出思考过程，控制在300字内。\n"
        f"训练背景：{user_context}\n对话记录：{history_text}\n"
        f"动作参考：{knowledge_text}\n当前问题：{question}"
    )


def _coach_record_answer(question, history, user_id):
    """Use the same signed-in user's diary totals as the energy page, never model guesses."""
    if not user_id or not re.search("今日|今天|昨天|昨日", question):
        return ""
    if re.search("应该|应当|建议|计划|想要|打算|怎么|如何|还要|痛|疼|受伤|头晕|胸闷", question):
        return ""
    if re.fullmatch(r"那?(今天|昨天|昨日|今日)(呢|的呢)?[?？。]*", question):
        previous = next((item["content"] for item in reversed(history) if item["role"] == "user"), "")
    else:
        previous = ""
    asks_nutrition = re.search(r"蛋白质|碳水|膳食脂肪|脂肪摄入|摄入.*脂肪|吃.*脂肪|营养", previous or question)
    if not asks_nutrition and not re.search(r"消耗|摄入|热量|卡路里|千卡|吃了|运动了|练了|训练了|记录", previous or question):
        return ""
    yesterday = bool(re.search("昨天|昨日", question))
    label = "昨天" if yesterday else "今天"
    day = diary_date(None) - timedelta(days=int(yesterday))
    try:
        data = read_energy_day(
            day.isoformat(), user_id, get_db_connection, EXERCISE_LABELS, _normalize_duration_seconds
        )
    except HTTPException as exc:
        if exc.status_code != 503:
            raise
        return "暂时读不到你的记录，请稍后在「饮食」页刷新查看。"
    meals = data["meals"]
    activities = data["exercises"]
    lines = [f"按{label}保存的记录汇总："]
    if meals:
        lines.append(f"饮食共 {len(meals)} 条，摄入 {data['intake_kcal']} 千卡。")
        if asks_nutrition:
            totals = data["nutrition"]
            for key, name in (("protein", "蛋白质"), ("carbs", "碳水化合物"), ("fat", "脂肪")):
                known = totals[key + "_count"]
                if not known:
                    lines.append(f"{name}未记录。")
                else:
                    scope = f"（仅 {known}/{len(meals)} 条有数据）" if known < len(meals) else ""
                    lines.append(f"{name} {totals[key + '_g']} 克{scope}。")
    else:
        lines.append("还没有饮食记录，可以从首页点「记饮食」补充。")
    if asks_nutrition and not re.search("消耗|运动|训练", previous or question):
        return "\n".join(lines)
    if not activities:
        lines.append("还没有计时训练记录。照片快评不计入消耗。")
    else:
        minutes = sum(item["duration_seconds"] for item in activities) / 60
        moves = "、".join(item["name"] for item in activities)
        lines.append(f"{moves}共练了约 {minutes:.1f} 分钟。")
        if data["exercise_kcal"] is None:
            lines.append("部分训练没有保存当时的体重，无法估算当天总消耗。可在训练前补充体重，用于估算之后的运动消耗。")
        else:
            lines.append(f"运动额外消耗约 {data['exercise_kcal']} 千卡，不含静息代谢。")
    return "\n".join(lines)


def generate_ai_coach_answer(question: str, history: Any = None, user_id: int = 0, user_profile: Any = None,
                             *, allow_cloud: bool = False) -> Dict[str, Any]:
    question = _limit_text(question, 300) if isinstance(question, str) else ""
    if not question:
        return {"success": False, "message": "请输入想问教练的问题。"}

    history = _normalize_chat_history(history)
    docs = coach_zh.references(question, history)
    source = "guide"
    answer = _coach_record_answer(question, history, user_id)
    if answer:
        docs = []
        source = "records"
    if not answer and allow_cloud and AI_API_KEY and AI_API_BASE_URL:
        context = _build_user_training_context(user_id, user_profile)
        prompt = _build_ai_coach_prompt(question, docs, history, context)
        answer = coach_zh.chinese_answer(_call_external_ai(prompt))
        if answer:
            source = "cloud"

    if not answer:
        answer = coach_zh.direct_answer(question, docs)
    if not answer:
        reference = "\n".join(_coach_doc_to_prompt_text(doc) for doc in docs)
        answer = coach_zh.chinese_answer(coach_local.complete(question, history, reference))
        if answer:
            source = "local_model"
        else:
            answer = coach_zh.fallback(question, docs)

    return {
        "success": True,
        "question": question,
        "answer": _limit_text(answer, 600),
        "reply_source": source,
        "knowledge_cards": [_coach_doc_to_card(doc) for doc in docs],
        "suggested_questions": _build_coach_suggestions(docs),
    }


def ensure_daily_checkin_table() -> bool:
    if not check_db_connection():
        return False

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor()
    try:
        cursor.execute(
            """
            CREATE TABLE IF NOT EXISTS daily_checkins (
                id INT AUTO_INCREMENT PRIMARY KEY,
                user_id INT NOT NULL,
                checkin_date DATE NOT NULL,
                total_sessions INT NOT NULL DEFAULT 0,
                total_duration_seconds INT NOT NULL DEFAULT 0,
                avg_score DECIMAL(5,2) NOT NULL DEFAULT 0,
                exercise_stats_json TEXT,
                last_exercise_at DATETIME DEFAULT NULL,
                reward_coins INT NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY uk_daily_checkins_user_date (user_id, checkin_date),
                INDEX idx_daily_checkins_user (user_id),
                CONSTRAINT fk_daily_checkins_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            )
            """
        )
        _ensure_column(cursor, 'daily_checkins', 'reward_coins', 'INT NOT NULL DEFAULT 0')
        cursor.execute("UPDATE daily_checkins SET reward_coins = 0 WHERE reward_coins IS NULL")
        connection.commit()
        return True
    except Error as e:
        print(f"Failed to ensure daily checkin table: {e}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()


def _get_range_start(range_type: str, now=None) -> datetime:
    now = now or _china_now()
    today_start = datetime(now.year, now.month, now.day)
    if range_type == "today":
        return today_start
    if range_type == "week":
        return today_start - timedelta(days=6)
    if range_type == "month":
        return today_start - timedelta(days=29)
    return today_start



def _normalize_duration_seconds(duration: Optional[float], video_path: Optional[str] = None) -> float:
    if duration is None:
        return 0.0
    try:
        value = float(duration)
    except (TypeError, ValueError):
        return 0.0

    if value <= 0:
        return 0.0

    if video_path and value > 60:
        return round(value / 30.0, 2)
    return round(value, 2)


def _fetch_exercise_rows(user_id: int, start_date: datetime, end_date: datetime) -> Optional[list[Dict[str, Any]]]:
    if not check_db_connection():
        return None

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return None

    cursor = connection.cursor(dictionary=True)
    try:
        return _read_training_rows(cursor, user_id, start_date, end_date)
    except Error as e:
        print(f"Failed to get exercise rows: {e}")
        return None
    finally:
        cursor.close()
        connection.close()


def _read_training_rows(cursor, user_id, start_date, end_date):
    cursor.execute("SET SESSION time_zone = '+08:00'")
    cursor.execute(
        f"""SELECT {RECORD_FIELDS} FROM exercise_records
            WHERE user_id = %s AND created_at >= %s AND created_at <= %s AND duration > 0
            ORDER BY created_at ASC, id ASC""",
        (user_id, start_date, end_date),
    )
    return cursor.fetchall() or []


def _build_daily_score_payload(daily_score_map: Dict[str, Dict[str, Any]]) -> list[Dict[str, Any]]:
    daily_score = []
    for date_key, bucket in daily_score_map.items():
        count = int(bucket.get("count") or 0)
        total = float(bucket.get("total") or 0)
        avg_score = round(total / count, 1) if count else None
        daily_score.append({
            "date": date_key,
            "avg_score": avg_score,
            "session_count": len(bucket["sessions"]),
            "scored_count": count,
        })
    return daily_score

def _build_score_trend(daily_score: list[Dict[str, Any]]) -> Dict[str, Any]:
    active_days = [item for item in daily_score if int(item.get("session_count") or 0) > 0]
    valid_scores = [float(item.get("avg_score") or 0) for item in active_days]
    if not valid_scores:
        return {
            "active_days": 0,
            "start_score": 0,
            "latest_score": 0,
            "change_value": 0,
            "change_label": "0.0",
            "highest_score": 0,
            "lowest_score": 0,
            "trend_direction": "flat",
        }

    start_score = round(valid_scores[0], 1)
    latest_score = round(valid_scores[-1], 1)
    change_value = round(latest_score - start_score, 1)
    if change_value > 0:
        change_label = f"+{change_value:.1f}"
        trend_direction = "up"
    elif change_value < 0:
        change_label = f"{change_value:.1f}"
        trend_direction = "down"
    else:
        change_label = "0.0"
        trend_direction = "flat"

    return {
        "active_days": len(valid_scores),
        "start_score": start_score,
        "latest_score": latest_score,
        "change_value": change_value,
        "change_label": change_label,
        "highest_score": round(max(valid_scores), 1),
        "lowest_score": round(min(valid_scores), 1),
        "trend_direction": trend_direction,
    }

def _build_history_summary(rows: list[Dict[str, Any]], normalized_range: str, start_date: datetime, now: datetime) -> Dict[str, Any]:
    sessions = set()
    total_score = 0.0
    scored_sessions = 0
    total_duration_seconds = 0.0
    exercise_buckets: Dict[str, Dict[str, Any]] = defaultdict(lambda: {
        "exercise_type": "",
        "sessions": set(),
        "duration_seconds": 0.0,
        "score_total": 0.0,
        "score_count": 0,
    })

    daily_duration_map: Dict[str, float] = {}
    daily_score_map: Dict[str, Dict[str, Any]] = {}
    days = 1 if normalized_range == "today" else (7 if normalized_range == "week" else 30)
    for offset in range(days):
        day = start_date + timedelta(days=offset)
        if day > now:
            break
        day_key = day.strftime("%Y-%m-%d")
        daily_duration_map[day_key] = 0.0
        daily_score_map[day_key] = {"total": 0.0, "count": 0, "sessions": set()}

    for row in rows:
        if not is_timed_training(row):
            continue
        session = session_key(row)
        sessions.add(session)
        exercise_type = row.get("exercise_type") or "unknown"
        score = training_score(row)
        duration_seconds = _normalize_duration_seconds(row.get("duration"), row.get("video_path"))
        created_at = row.get("created_at")
        day_key = created_at.strftime("%Y-%m-%d") if created_at else start_date.strftime("%Y-%m-%d")
        if score is not None:
            total_score += score
            scored_sessions += 1
        total_duration_seconds += duration_seconds

        bucket = exercise_buckets[exercise_type]
        bucket["exercise_type"] = exercise_type
        bucket["sessions"].add(session)
        bucket["duration_seconds"] += duration_seconds
        if score is not None:
            bucket["score_total"] += score
            bucket["score_count"] += 1

        daily_duration_map[day_key] = daily_duration_map.get(day_key, 0.0) + duration_seconds
        if score is not None:
            daily_score_bucket = daily_score_map.setdefault(day_key, {"total": 0.0, "count": 0, "sessions": set()})
            daily_score_bucket["sessions"].add(session)
            daily_score_bucket["total"] += score
            daily_score_bucket["count"] += 1

    exercise_stats = []
    for exercise_type, bucket in exercise_buckets.items():
        score_count = int(bucket.get("score_count") or 0)
        avg_score = round(bucket["score_total"] / score_count, 1) if score_count else None
        duration_minutes = round(bucket["duration_seconds"] / 60.0, 1)
        exercise_stats.append({
            "exercise_type": exercise_type,
            "sessions": len(bucket["sessions"]),
            "scored_count": score_count,
            "duration_minutes": duration_minutes,
            "avg_score": avg_score,
        })

    exercise_stats.sort(key=lambda item: (-item["duration_minutes"], -(item["avg_score"] or 0), item["exercise_type"]))

    daily_duration = [
        {"date": date_key, "duration_minutes": round(seconds / 60.0, 1)}
        for date_key, seconds in daily_duration_map.items()
    ]
    daily_score = _build_daily_score_payload(daily_score_map)
    score_trend = _build_score_trend(daily_score)

    avg_score = round(total_score / scored_sessions, 1) if scored_sessions else None
    return {
        "summary": {
            "count": len(sessions),
            "duration_seconds": round(total_duration_seconds, 2),
            "scored_count": scored_sessions,
            "duration_minutes": round(total_duration_seconds / 60.0, 1),
            "avg_score": avg_score,
        },
        "exercise_stats": exercise_stats,
        "daily_duration": daily_duration,
        "daily_score": daily_score,
        "score_trend": score_trend,
    }


def get_user_history_summary(user_id: int, range_type: str = "today") -> Dict[str, Any]:
    normalized_range = range_type if range_type in {"today", "week", "month"} else "today"
    now = _china_now()
    start_date = _get_range_start(normalized_range, now)
    rows = _fetch_exercise_rows(user_id, start_date, now)
    if rows is None:
        raise HTTPException(503, "运动记录暂时无法读取，请稍后重试")

    return {
        "user_id": user_id,
        "range": normalized_range,
        **_build_history_summary(rows, normalized_range, start_date, now),
    }


def _get_today_checkin_row(user_id: int) -> Optional[Dict[str, Any]]:
    if user_id <= 0 or not ensure_daily_checkin_table():
        return None

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return None

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("SET SESSION time_zone = '+08:00'")
        cursor.execute(
            """
            SELECT id, checkin_date, total_sessions, total_duration_seconds, avg_score,
                   exercise_stats_json, last_exercise_at, reward_coins, created_at, updated_at
            FROM daily_checkins
            WHERE user_id = %s AND checkin_date = %s
            LIMIT 1
            """,
            (user_id, diary_date(None)),
        )
        return cursor.fetchone()
    except Error as e:
        print(f"Failed to query today checkin: {e}")
        return None
    finally:
        cursor.close()
        connection.close()


def sync_today_checkin_snapshot(user_id: int, create_if_missing: bool = False) -> bool:
    if user_id <= 0 or not ensure_daily_checkin_table():
        return False

    try:
        history_payload = get_user_history_summary(user_id, "today")
    except HTTPException:
        # The training write already committed. Do not replace a good snapshot with zeros.
        return False
    summary = history_payload.get("summary") or {}
    exercise_stats = history_payload.get("exercise_stats") or []
    today_date = diary_date(None)
    total_sessions = int(summary.get("count") or 0)
    total_duration_seconds = round(summary.get("duration_seconds") or 0)
    avg_score = float(summary.get("avg_score") or 0)
    serialized_stats = json.dumps(exercise_stats, ensure_ascii=False)
    last_exercise_at = _china_now() if total_sessions > 0 else None

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return False

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(
            "SELECT id FROM daily_checkins WHERE user_id = %s AND checkin_date = %s LIMIT 1",
            (user_id, today_date),
        )
        existing = cursor.fetchone()

        if not existing and not create_if_missing:
            return True

        if existing:
            cursor.execute(
                """
                UPDATE daily_checkins
                SET total_sessions = %s,
                    total_duration_seconds = %s,
                    avg_score = %s,
                    exercise_stats_json = %s,
                    last_exercise_at = %s
                WHERE id = %s
                """,
                (total_sessions, total_duration_seconds, avg_score, serialized_stats, last_exercise_at, existing["id"]),
            )
        else:
            cursor.execute(
                """
                INSERT INTO daily_checkins
                (user_id, checkin_date, total_sessions, total_duration_seconds, avg_score, exercise_stats_json, last_exercise_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (user_id, today_date, total_sessions, total_duration_seconds, avg_score, serialized_stats, last_exercise_at),
            )

        connection.commit()
        return True
    except Error as e:
        print(f"Failed to sync today checkin snapshot: {e}")
        connection.rollback()
        return False
    finally:
        cursor.close()
        connection.close()


def get_today_checkin_status(user_id: int) -> Dict[str, Any]:
    history_payload = get_user_history_summary(user_id, "today")
    row = _get_today_checkin_row(user_id)
    user_profile = get_user_profile(user_id) if user_id > 0 else {}
    checkin_time = row.get("created_at") if row else None
    updated_at = row.get("updated_at") if row else None

    return {
        "user_id": user_id,
        "date": diary_date(None).isoformat(),
        "checked_in": bool(row),
        "checkin_time": checkin_time.isoformat() if checkin_time else None,
        "updated_at": updated_at.isoformat() if updated_at else None,
        "reward_coins": int(row.get("reward_coins") or 0) if row else 0,
        "coin_balance": int(user_profile.get("coin_balance") or 0),
        "user": user_profile,
        "summary": history_payload.get("summary") or {"count": 0, "duration_minutes": 0, "avg_score": None},
        "exercise_stats": history_payload.get("exercise_stats") or [],
    }


def submit_today_checkin(user_id: int) -> Dict[str, Any]:
    if user_id <= 0:
        return {"success": False, "message": "user_id must be a positive integer"}
    if not ensure_daily_checkin_table() or not ensure_user_profile_columns():
        return {"success": False, "message": "database unavailable"}

    history_payload = get_user_history_summary(user_id, "today")
    summary = history_payload.get("summary") or {}
    exercise_stats = history_payload.get("exercise_stats") or []
    today_date = diary_date(None)
    total_sessions = int(summary.get("count") or 0)
    total_duration_seconds = round(summary.get("duration_seconds") or 0)
    avg_score = float(summary.get("avg_score") or 0)
    serialized_stats = json.dumps(exercise_stats, ensure_ascii=False)
    last_exercise_at = _china_now() if total_sessions > 0 else None

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {"success": False, "message": "database unavailable"}

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute("SELECT id, role FROM users WHERE id = %s LIMIT 1", (user_id,))
        user_row = cursor.fetchone()
        if not user_row:
            return {"success": False, "message": "用户不存在"}

        role = _normalize_role(user_row.get("role")) or "normal"
        reward_coins = _resolve_checkin_reward(role)

        cursor.execute(
            """
            SELECT id, reward_coins
            FROM daily_checkins
            WHERE user_id = %s AND checkin_date = %s
            LIMIT 1
            """,
            (user_id, today_date),
        )
        existing = cursor.fetchone()
        earned_coins = 0

        if existing:
            cursor.execute(
                """
                UPDATE daily_checkins
                SET total_sessions = %s,
                    total_duration_seconds = %s,
                    avg_score = %s,
                    exercise_stats_json = %s,
                    last_exercise_at = %s
                WHERE id = %s
                """,
                (total_sessions, total_duration_seconds, avg_score, serialized_stats, last_exercise_at, existing["id"]),
            )
        else:
            earned_coins = reward_coins
            cursor.execute(
                """
                INSERT INTO daily_checkins
                (user_id, checkin_date, total_sessions, total_duration_seconds, avg_score, exercise_stats_json, last_exercise_at, reward_coins)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (user_id, today_date, total_sessions, total_duration_seconds, avg_score, serialized_stats, last_exercise_at, earned_coins),
            )
            if earned_coins > 0:
                cursor.execute(
                    "UPDATE users SET coin_balance = coin_balance + %s WHERE id = %s",
                    (earned_coins, user_id),
                )

        connection.commit()

        latest_status = get_today_checkin_status(user_id)
        if existing:
            message = "今日已完成签到"
        elif earned_coins > 0:
            message = f"签到成功，获得{earned_coins}金币"
        else:
            message = "签到成功"

        return {
            "success": True,
            "message": message,
            "earned_coins": earned_coins,
            **latest_status,
        }
    except Error as e:
        print(f"Failed to submit today checkin: {e}")
        connection.rollback()
        return {"success": False, "message": "签到失败"}
    finally:
        cursor.close()
        connection.close()


def get_vip_overview(user_id: int) -> Dict[str, Any]:
    profile = get_user_profile(user_id)
    if not profile:
        return {"success": False, "message": "用户不存在"}

    role = profile.get("role") or "normal"
    coin_balance = int(profile.get("coin_balance") or 0)
    missing_coins = max(0, VIP_OPEN_COST - coin_balance)

    return {
        "success": True,
        "user": profile,
        "benefits": _build_vip_benefits(),
        "vip_open_cost": VIP_OPEN_COST,
        "can_activate": role == "normal" and coin_balance >= VIP_OPEN_COST,
        "missing_coins": missing_coins,
        "already_vip": role == "vip",
        "is_coach": role == "coach",
        "is_admin": role == "admin",
    }



def activate_vip_membership(user_id: int) -> Dict[str, Any]:
    if user_id <= 0:
        return {"success": False, "message": "无效的用户"}
    if not ensure_user_profile_columns():
        return {"success": False, "message": "database unavailable"}

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return {"success": False, "message": "database unavailable"}

    try:
        with connection.cursor(dictionary=True) as cursor:
            cursor.execute(
                """
                UPDATE users
                SET coin_balance = coin_balance - %s,
                    role = 'vip',
                    vip_opened_at = COALESCE(vip_opened_at, NOW())
                WHERE id = %s AND role = 'normal' AND coin_balance >= %s
                """,
                (VIP_OPEN_COST, user_id, VIP_OPEN_COST),
            )
            opened = cursor.rowcount > 0
            user_row = None
            if not opened:
                cursor.execute('SELECT role, coin_balance FROM users WHERE id = %s FOR UPDATE', (user_id,))
                user_row = cursor.fetchone()
        connection.commit()
    except Error as exc:
        print(f"Failed to activate vip membership: {exc}")
        connection.rollback()
        return {"success": False, "message": "VIP开通失败"}
    finally:
        connection.close()

    if opened:
        return {
            "success": True,
            "message": "VIP开通成功",
            "user": get_user_profile(user_id),
            "vip_open_cost": VIP_OPEN_COST,
        }
    if not user_row:
        return {"success": False, "message": "用户不存在"}
    role = _normalize_role(user_row["role"]) or "normal"
    if role == "admin":
        return {"success": False, "message": "管理员账号无需开通 VIP"}
    if role == "coach":
        return {"success": False, "message": "教练身份无需开通VIP"}
    if role == "vip":
        return {"success": True, "message": "已开通VIP", "user": get_user_profile(user_id)}
    missing_coins = max(0, VIP_OPEN_COST - int(user_row["coin_balance"] or 0))
    return {"success": False, "message": f"金币不足，还差{missing_coins}金币", "missing_coins": missing_coins}



def _normalize_year_month(year: Any, month: Any) -> tuple[int, int]:
    today = _china_now()

    try:
        normalized_year = int(year)
    except (TypeError, ValueError):
        normalized_year = today.year

    try:
        normalized_month = int(month)
    except (TypeError, ValueError):
        normalized_month = today.month

    if normalized_year < 2000 or normalized_year > 2100:
        normalized_year = today.year
    if normalized_month < 1 or normalized_month > 12:
        normalized_month = today.month

    return normalized_year, normalized_month


def get_checkin_calendar(user_id: int, year: Any = None, month: Any = None) -> Dict[str, Any]:
    normalized_year, normalized_month = _normalize_year_month(year, month)
    month_start = datetime(normalized_year, normalized_month, 1).date()
    if normalized_month == 12:
        next_month_start = datetime(normalized_year + 1, 1, 1).date()
    else:
        next_month_start = datetime(normalized_year, normalized_month + 1, 1).date()

    payload = {
        "user_id": user_id,
        "year": normalized_year,
        "month": normalized_month,
        "month_label": f"{normalized_year}-{normalized_month:02d}",
        "month_checkin_days": 0,
        "total_checkin_days": 0,
        "checked_dates": [],
        "today": diary_date(None).isoformat(),
    }

    if user_id <= 0 or not ensure_daily_checkin_table():
        return payload

    connection = get_db_connection()
    if not connection or not connection.is_connected():
        return payload

    cursor = connection.cursor(dictionary=True)
    try:
        cursor.execute(
            """
            SELECT checkin_date
            FROM daily_checkins
            WHERE user_id = %s AND checkin_date >= %s AND checkin_date < %s
            ORDER BY checkin_date ASC
            """,
            (user_id, month_start, next_month_start),
        )
        checked_dates = []
        for row in cursor.fetchall() or []:
            value = row.get("checkin_date")
            if hasattr(value, "isoformat"):
                checked_dates.append(value.isoformat())
            elif value:
                checked_dates.append(str(value))

        cursor.execute("SELECT COUNT(*) AS total FROM daily_checkins WHERE user_id = %s", (user_id,))
        total_row = cursor.fetchone() or {}

        payload["checked_dates"] = checked_dates
        payload["month_checkin_days"] = len(checked_dates)
        payload["total_checkin_days"] = int(total_row.get("total") or 0)
        return payload
    except Error as e:
        print(f"Failed to get checkin calendar: {e}")
        return payload
    finally:
        cursor.close()
        connection.close()


admin_features = AdminFeatureSet(
    base_dir=BASE_DIR,
    exercise_info=EXERCISE_INFO,
    check_db_connection=check_db_connection,
    get_db_connection=get_db_connection,
    hash_password=_hash_password,
    verify_password=_verify_password,
    sanitize_username=_sanitize_username,
    normalize_phone=_normalize_phone,
    normalize_gender=_normalize_gender,
    normalize_int=_normalize_int,
    normalize_float=_normalize_float,
    build_local_email=_build_local_email,
    get_user_profile=get_user_profile,
    json_response=_json_response,
    active_sessions=active_sessions,
    db_pool_getter=lambda: db_pool,
    wechat_ready=_wechat_credentials_ready,
    admin_username=os.getenv("ADMIN_USERNAME", "admin").strip() or "admin",
    admin_password=os.getenv("ADMIN_PASSWORD", "").strip(),
    admin_display_name=os.getenv("ADMIN_DISPLAY_NAME", "System Admin").strip() or "System Admin",
    session_ttl_hours=_env_int("ADMIN_SESSION_TTL_HOURS", 12),
)

def ensure_measurements_table() -> bool:
    connection = get_db_connection()
    if not connection:
        return False
    try:
        with connection.cursor() as cursor:
            ensure_body_metrics(cursor)
        connection.commit()
        return True
    except Error as exc:
        print(f"Failed to initialize body measurements: {exc.errno}")
        return False
    finally:
        connection.close()


@asynccontextmanager
async def lifespan(app: FastAPI):
    print("Starting server...")
    initialize_db_pool()
    app.state.schema_ready = all((
        ensure_upload_dirs(),
        ensure_user_profile_columns(),
        ensure_coach_feature_tables(),
        ensure_coach_application_tables(),
        ensure_daily_checkin_table(),
        ensure_meal_table(get_db_connection),
        ensure_measurements_table(),
        ensure_training_plan_tables(),
        ensure_app_session_table(),
        ensure_sms_tables(get_db_connection),
        admin_features.ensure_tables(),
    ))
    if app.state.schema_ready:
        app.state.schema_ready = ensure_app_admin_user()
    try:
        yield
    finally:
        print("Shutting down server...")
        close_db_pool()


app = FastAPI(title="AI Sports Analysis API", version="1.0.0", lifespan=lifespan)

cors_allow_origins = ["*"] if not ALLOWED_ORIGINS or "*" in ALLOWED_ORIGINS else ALLOWED_ORIGINS
cors_allow_origin_regex = ".*" if "*" in cors_allow_origins else (ALLOWED_ORIGIN_REGEX or None)

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_allow_origins,
    allow_credentials=False if "*" in cors_allow_origins else True,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_origin_regex=cors_allow_origin_regex,
)

if TRUSTED_HOSTS and "*" not in TRUSTED_HOSTS:
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=TRUSTED_HOSTS)

admin_features.register_routes(app)
sms_recovery = SmsRecovery(get_db_connection, _hash_password, _verify_password, _exchange_wechat_code)
register_sms_routes(app, require_app_user, sms_recovery)
register_body_routes(app, require_app_user, get_db_connection)
register_slim_routes(app, require_app_user, get_db_connection, _normalize_training_plan_items,
                     EXERCISE_LABELS, _normalize_duration_seconds)
register_energy_routes(app, get_db_connection, require_app_user, EXERCISE_LABELS, _normalize_duration_seconds)
register_privacy_routes(app, get_db_connection, require_app_user, EXERCISE_LABELS, _normalize_duration_seconds,
                        _build_history_summary, _verify_password, _exchange_wechat_code, UPLOAD_DIR)

@app.get("/")
async def root():
    return {
        "message": "AI Sports Analysis API",
        "version": "1.0.0",
        "supported_modes": ["realtime", "video", "image"],
        "supported_exercises": list(EXERCISE_INFO.keys()),
        "admin_portal": "/admin",
        "api_endpoints": {
            "realtime": {
                "websocket": "/ws/analyze/{session_id}/{exercise_type}",
                "description": "real-time camera analysis",
            },
            "video": {
                "upload": "/analyze_video?exercise_type={type}",
                "method": "POST",
                "description": "video upload analysis",
            },
            "image": {
                "upload": "/analyze_image?exercise_type={type}",
                "method": "POST",
                "description": "image upload analysis",
            },
        },
    }


@app.get("/static/uploads/{file_path:path}")
async def serve_uploaded_file(file_path: str, expires: int = 0, signature: str = ''):
    target = (UPLOAD_DIR / file_path).resolve()
    root = UPLOAD_DIR.resolve()
    if root not in target.parents:
        return _json_response(status_code=404, content={"success": False, "error": "file not found"})
    private = target.relative_to(root).parts[0] in {'coach_media', 'coach_applications'}
    if private:
        valid = re.fullmatch(r'[a-f0-9]{64}', signature) and expires > datetime.now(timezone.utc).timestamp()
        if not valid or not hmac.compare_digest(_media_signature(f'{MEDIA_URL_PREFIX}{file_path}', expires), signature):
            return _json_response(status_code=404, content={"success": False, "error": "file not found"})
    if not target.is_file():
        return _json_response(status_code=404, content={"success": False, "error": "file not found"})
    headers = {'X-Content-Type-Options': 'nosniff'}
    if private:
        headers['Cache-Control'] = 'private, no-store'
    return FileResponse(str(target), headers=headers)

def _analyze_camera_frame(
    analyzer, exercise_type: str, contents: bytes, rgba_size: Optional[tuple[int, int]] = None,
    preview: bool = True, timestamp: Optional[float] = None, i420_size: Optional[tuple[int, int]] = None,
) -> Dict[str, Any]:
    pixels = np.frombuffer(contents, np.uint8)
    if i420_size:
        width, height = i420_size
        image = cv2.cvtColor(pixels.reshape(height * 3 // 2, width), cv2.COLOR_YUV2BGR_I420)
    elif rgba_size:
        width, height = rgba_size
        image = cv2.cvtColor(pixels.reshape(height, width, 4), cv2.COLOR_RGBA2BGR)
    else:
        image = cv2.imdecode(pixels, cv2.IMREAD_COLOR)
    if image is None:
        raise ValueError('无法解码相机画面')
    if isinstance(analyzer, MotionSession):
        result = analyzer.process(image, round(timestamp * 1000) if timestamp is not None else None, preview)
    else:
        # 独立单帧接口没有训练时钟。带时钟的内部回放同样按毫秒取样。
        result = analyzer.analyze(image, draw=preview, timestamp=round(timestamp, 3) if timestamp is not None else 0)
    payload = {
        'count': result.get('count', 0),
        'feedback': result.get('feedback', ''),
        'score': result.get('score', 0),
        'stage': result.get('stage', ''),
        'pose_detected': result.get('pose_detected', False),
        'capture_status': result.get('capture_status', ''),
        'capture_hint': result.get('capture_hint', ''),
        'capture_ready': result.get('capture_ready', False),
        'capture_quality': result.get('capture_quality'),
        'result_quality': result.get('result_quality'),
        'form_review': result.get('form_review'),
        'summary': result.get('summary'),
        'angles': result.get('angles', {}),
        'detailed_scores': result.get('detailed_scores', {}),
    }
    if preview:
        _, buffer = cv2.imencode('.jpg', result['img'], [cv2.IMWRITE_JPEG_QUALITY, 80])
        payload['processed_image'] = base64.b64encode(buffer).decode('ascii')
    if exercise_type == 'plank':
        payload['hold_time'] = result.get('hold_time', 0)
    return payload


def _analyze_single_frame(exercise_type: str, contents: bytes) -> Dict[str, Any]:
    analyzer = create_exercise_analyzer(exercise_type)
    try:
        return _analyze_camera_frame(analyzer, exercise_type, contents)
    finally:
        analyzer.detector.close()


@app.post("/analyze_frame")
async def analyze_frame(
    exercise_type: str = 'squat',
    frame: UploadFile = File(...),
    user_id: int = Depends(require_app_user),
):
    if exercise_type not in ANALYZER_FACTORIES:
        raise HTTPException(status_code=400, detail='不支持此训练动作')
    contents = await frame.read(MAX_IMAGE_BYTES + 1)
    if not contents or len(contents) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=422, detail='图片为空或超过 5 MB')
    try:
        return {
            'exercise_type': exercise_type,
            **await run_in_threadpool(_analyze_single_frame, exercise_type, contents),
        }
    except (ValueError, cv2.error) as exc:
        raise HTTPException(status_code=422, detail='无法解码相机画面') from exc


@app.websocket("/ws/analyze/{session_id}/{exercise_type}")
async def websocket_analyze(websocket: WebSocket, session_id: str, exercise_type: str):
    await _serve_camera(websocket, session_id, exercise_type, follow=False)


@app.websocket("/ws/follow/{session_id}/{exercise_type}")
async def websocket_follow(websocket: WebSocket, session_id: str, exercise_type: str):
    await _serve_camera(websocket, session_id, exercise_type, follow=True)


async def _serve_camera(websocket: WebSocket, session_id: str, exercise_type: str, *, follow: bool):
    scheme, _, token = websocket.headers.get('authorization', '').partition(' ')
    try:
        session = await run_in_threadpool(_get_app_session, token) if scheme.lower() == 'bearer' else None
    except HTTPException:
        await websocket.close(code=1013)
        return
    if not session or exercise_type not in ANALYZER_FACTORIES or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}', session_id):
        await websocket.close(code=1008)
        return

    session_key = (session['user_id'], session_id)
    if session_key in active_sessions:
        await websocket.close(code=1008)
        return

    session_analyzer = None
    active_session = {'reset_requested': False}
    active_sessions[session_key] = active_session
    expires_at = session['expires_at']
    max_base64_length = ((MAX_IMAGE_BYTES + 2) // 3) * 4
    loop = asyncio.get_running_loop()
    next_session_check = loop.time() + 20
    last_capture_ms = -1
    live = None
    deferred_live = False

    try:
        session_analyzer = await run_in_threadpool(create_exercise_analyzer, exercise_type)
        stream = FollowStream(FOLLOW_SIGNING_KEY, session['user_id'], exercise_type,
                              session_analyzer, _follow_group_duration) if follow else None
        if not follow:
            forget_previous(*session_key)
            live = MotionSession(session_analyzer, exercise_type)
        await websocket.accept()
        while True:
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            timeout = min(45, (expires_at - now).total_seconds())
            if timeout <= 0:
                # 只有已确认的登录失效才用 4401。空闲超时和服务异常不应让小程序退出登录。
                await websocket.close(code=4401)
                return

            try:
                data = await asyncio.wait_for(websocket.receive() if follow else websocket.receive_text(), timeout=timeout)
            except asyncio.TimeoutError:
                expired = datetime.now(timezone.utc).replace(tzinfo=None) >= expires_at
                await websocket.close(code=4401 if expired else 1000)
                return
            if stream is not None:
                if data.get('type') == 'websocket.disconnect':
                    return
                if active_session['reset_requested']:
                    await websocket.close(code=1008)
                    return
                if loop.time() >= next_session_check:
                    if not await run_in_threadpool(_get_app_session, token):
                        await websocket.close(code=4401)
                        return
                    next_session_check = loop.time() + 20
                try:
                    if not isinstance(data.get('bytes'), bytes):
                        text = data.get('text')
                        if not isinstance(text, str) or len(text) > 128:
                            raise ValueError("无效的跟练请求")
                        command = json.loads(text)
                        if command == {"type": "settle_v1"}:
                            stream.negotiate()
                            continue
                        if not isinstance(command, dict) or command.get("type") != "finish":
                            raise ValueError("无效的跟练请求")
                        await websocket.send_json(stream.finish(command.get("seq")))
                        await websocket.close(code=1000)
                        return
                    result = await run_in_threadpool(stream.process, data['bytes'])
                except (ValueError, cv2.error) as exc:
                    await websocket.send_json({'type': 'error', 'message': str(exc) if isinstance(exc, ValueError)
                                               else '无法分析相机画面'})
                    await websocket.close(code=1008)
                    return
                await websocket.send_json(result)
                continue
            if len(data) > max_base64_length + 256:
                await websocket.close(code=1009)
                return
            try:
                message = json.loads(data)
                if not isinstance(message, dict):
                    raise ValueError
            except ValueError:
                await websocket.send_json({'type': 'error', 'message': '无效的实时请求'})
                continue

            message_type = message.get('type')
            if message_type == 'ping' or loop.time() >= next_session_check:
                if not await run_in_threadpool(_get_app_session, token):
                    await websocket.close(code=4401)
                    return
                next_session_check = loop.time() + 20
            if message_type == 'ping':
                await websocket.send_json({'type': 'pong'})
            elif message_type == 'finish':
                if (active_session['reset_requested'] or type(message.get('capture_ms')) is not int
                        or last_capture_ms < 0 or message['capture_ms'] != last_capture_ms):
                    await websocket.send_json({'type': 'error', 'message': '末帧未确认，请重新录制'})
                    await websocket.close(code=1008)
                    return
                final = live.finish()
                proof = issue_live(LIVE_SIGNING_KEY, *session_key, exercise_type, final)
                await websocket.send_json({'type': 'final_result', 'capture_ms': last_capture_ms,
                                           'record_seconds': record_seconds(exercise_type, final['summary'])
                                           if final['summary'] else None,
                                           'score_receipt': proof, **final})
                await websocket.close(code=1000)
                return
            elif message_type == 'reset':
                session_analyzer.reset()
                session_analyzer.detector.reset_tracking()
                live = MotionSession(session_analyzer, exercise_type)
                last_capture_ms = -1
                await websocket.send_json({'type': 'reset_complete', 'status': 'reset_complete'})
            elif message_type == 'frame':
                deferred_live |= message.get('settle_v1') is True
                if active_session['reset_requested']:
                    session_analyzer.reset()
                    session_analyzer.detector.reset_tracking()
                    live = MotionSession(session_analyzer, exercise_type)
                    last_capture_ms = -1
                    active_session['reset_requested'] = False
                try:
                    frame_data = message.get('data', '')
                    if not isinstance(frame_data, str) or len(frame_data) > max_base64_length:
                        raise ValueError
                    contents = base64.b64decode(frame_data, validate=True)
                    if not contents or len(contents) > MAX_IMAGE_BYTES:
                        raise ValueError
                    rgba_size = i420_size = None
                    if message.get('encoding') == 'rgba':
                        width, height = message.get('width'), message.get('height')
                        if type(width) is not int or type(height) is not int or not (
                            1 <= width <= 1920 and 1 <= height <= 1920 and len(contents) == width * height * 4
                        ):
                            raise ValueError
                        rgba_size = (width, height)
                    elif message.get('encoding') == 'i420':
                        width, height = message.get('width'), message.get('height')
                        if (type(width) is not int or type(height) is not int
                                or not 64 <= min(width, height) <= max(width, height) <= 480
                                or width % 2 or height % 2 or len(contents) != width * height * 3 // 2):
                            raise ValueError
                        i420_size = (width, height)
                    # 新小程序上报相机采样的相对毫秒数，避免网络抖动和推理耗时影响节奏。
                    capture_ms = message.get('capture_ms')
                    if capture_ms is not None and (type(capture_ms) is not int or not 0 <= capture_ms <= 86_400_000):
                        raise ValueError
                    if (capture_ms is None and (i420_size or last_capture_ms >= 0)
                            or capture_ms is not None and capture_ms <= last_capture_ms):
                        raise ValueError
                    timestamp = capture_ms / 1000 if capture_ms is not None else None
                    result = await run_in_threadpool(
                        _analyze_camera_frame, live, exercise_type, contents, rgba_size,
                        message.get('preview') is not False, timestamp, i420_size,
                    )
                    if capture_ms is not None:
                        last_capture_ms = capture_ms
                    await websocket.send_json({'type': 'analysis_result', 'capture_ms': capture_ms,
                                               'record_seconds': record_seconds(exercise_type, result['summary'])
                                               if result['summary'] else None,
                                               'supports_i420': True, 'supports_finish': True, **result})
                except (ValueError, cv2.error):
                    await websocket.send_json({'type': 'error', 'message': '无法分析相机画面'})
    except WebSocketDisconnect as exc:
        if (exc.code == 1000 and live and not deferred_live and live.final is None
                and not active_session['reset_requested']):
            confirm_legacy(*session_key, issue_live(LIVE_SIGNING_KEY, *session_key, exercise_type, live.finish()))
    except HTTPException:
        await websocket.close(code=1013)
    finally:
        active_sessions.pop(session_key, None)
        if session_analyzer is not None:
            session_analyzer.detector.close()


@app.post("/reset_session/{session_id}")
async def reset_session(session_id: str, user_id: int = Depends(require_app_user)):
    session = active_sessions.get((user_id, session_id))
    if not session:
        raise HTTPException(status_code=404, detail='实时训练会话不存在')
    session['reset_requested'] = True
    return {'status': 'success', 'message': 'Session reset'}


@app.get("/health")
def health_check(request: Request):
    db_connected = check_db_connection()
    schema_ready = getattr(request.app.state, 'schema_ready', False)
    ready = db_connected and schema_ready
    return _json_response(status_code=200 if ready else 503, content={
        "status": "healthy" if ready else "unavailable",
        "schema_ready": schema_ready,
        "active_sessions": len(active_sessions),
        "supported_exercises": list(ANALYZER_FACTORIES),
        "database_status": "connected" if db_connected else "disconnected",
        "database_pool": "active" if db_pool else "inactive",
        "wechat_login_ready": _wechat_credentials_ready(),
        "sms_configured": sms_recovery.configured,
    })


@app.get("/database/check")
async def check_database():
    connection_ok = check_db_connection()
    return {
        "database_connected": connection_ok,
        "pool_status": "active" if db_pool else "inactive",
        "pool_size": getattr(db_pool, "pool_size", 0) if db_pool else 0,
        "message": "Database connection ok" if connection_ok else "Database connection failed",
    }


@app.post("/debug_upload")
async def debug_upload(request: Request, user_id: int = Depends(require_app_admin)):
    try:
        body = await request.body()
        form = await request.form()
        if "file" not in form:
            return {"status": "error", "message": "No file field", "request_size": len(body)}

        upload = form["file"]
        data = await upload.read()
        return {
            "status": "success",
            "filename": upload.filename,
            "file_size": len(data),
            "content_type": upload.content_type,
            "request_size": len(body),
        }
    except Exception as e:
        return {"status": "error", "message": str(e)}


def _run_ai_coach_chat(user_id: int, payload: Dict[str, Any]):
    question = payload.get("question") or payload.get("query") or ""
    if not isinstance(question, str) or not question.strip():
        raise HTTPException(status_code=400, detail="请输入想问教练的问题。")
    cloud = payload.get("allow_cloud") is True and bool(AI_API_BASE_URL and AI_API_KEY)
    quota, reserved = _update_ai_quota(user_id, reserve=True if cloud else None)
    if not quota["success"]:
        raise HTTPException(status_code=503, detail="暂时无法读取教练资料，请重试。")

    # Keep the existing cloud limit. Local answers do not use cloud credits.
    result = {}
    try:
        result = generate_ai_coach_answer(
            question, payload.get("history"), user_id, payload.get("user_profile") or payload.get("user"),
            allow_cloud=cloud and (reserved or quota["unlimited"]),
        )
    finally:
        if reserved and result.get("reply_source") != "cloud":
            quota, _ = _update_ai_quota(user_id, reserve=False)
    if quota["success"]:
        result["quota"] = quota
    return _json_response(status_code=200 if result.get("success") else 400, content=result)


@app.post("/ai/coach/chat")
async def ai_coach_chat_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    return await run_in_threadpool(_run_ai_coach_chat, user_id, payload)

@app.get("/exercise_info")
async def get_exercise_info():
    return {"exercises": admin_features.get_exercise_info_payload()}


@app.get("/exercise_images/{exercise_type}")
async def get_exercise_images_endpoint(exercise_type: str):
    images = get_exercise_images(exercise_type)
    return {"images": images}


@app.get("/user/profile")
async def get_user_profile_endpoint(user_id: int = Depends(require_app_user)):
    profile = get_user_profile(user_id)
    if not profile:
        raise HTTPException(status_code=503, detail='暂时无法读取个人资料')
    return {"success": True, "user": profile}


async def _app_auth_response(result: Dict[str, Any]):
    if not result.get('success'):
        if result.get('code') == 'WECHAT_NOT_CONFIGURED':
            return _json_response(status_code=503, content=result)
        if result.get('code') == 'WECHAT_ACCOUNT_NOT_REGISTERED':
            # 微信已验证，下一步是填写注册资料。此时不能签发登录会话。
            return _json_response(content={**result, 'registration_required': True})
        if result.get('message') == 'database unavailable':
            raise HTTPException(status_code=503, detail='登录服务暂不可用，请稍后重试')
        return _json_response(status_code=400, content=result)
    user_id = (result.get('user') or {}).get('id')
    if not user_id:
        raise HTTPException(status_code=503, detail='暂时无法读取个人资料，请重新登录')
    if result.get('token'):
        return _json_response(content=result)
    session = await run_in_threadpool(_create_app_session, user_id)
    return _json_response(content={**result, **session})


@app.post("/auth/wechat_quick_login")
async def wechat_quick_login_endpoint(request: Request):
    payload = _read_json_payload(await request.json())
    return await _app_auth_response(await run_in_threadpool(login_or_register_wechat, payload))


@app.post("/auth/wechat_login")
async def wechat_login_endpoint(request: Request):
    payload = _read_json_payload(await request.json())
    return await _app_auth_response(await run_in_threadpool(login_wechat_user, payload))


@app.post("/auth/account_register")
async def account_register_endpoint(request: Request):
    payload = _read_json_payload(await request.json())
    return await _app_auth_response(await run_in_threadpool(register_account_user, payload))


@app.post("/auth/account_login")
async def account_login_endpoint(request: Request):
    payload = _read_json_payload(await request.json())
    return await _app_auth_response(await run_in_threadpool(login_account_user, payload))


@app.post('/auth/logout')
def app_logout(credentials: Optional[HTTPAuthorizationCredentials] = Depends(app_bearer)):
    if not credentials:
        return {'success': True}
    connection = get_db_connection()
    if not connection:
        raise HTTPException(status_code=503, detail='暂时无法退出登录，请重试')
    try:
        with connection.cursor() as cursor:
            cursor.execute('DELETE FROM app_sessions WHERE token_hash = %s', (_app_session_digest(credentials.credentials),))
        connection.commit()
    finally:
        connection.close()
    return {'success': True}


@app.post("/user/profile/update")
async def update_user_profile_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    result = update_user_profile(user_id, payload)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/user/avatar")
async def update_user_avatar_endpoint(avatar_url: str, user_id: int = Depends(require_app_user)):
    ok = update_user_avatar(user_id, avatar_url)
    return _json_response(content={"success": ok, "message": "updated" if ok else "failed"})


@app.post("/user/avatar/upload")
async def upload_user_avatar_endpoint(
    user_id: int = Depends(require_app_user),
    avatar: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
):
    try:
        upload = _pick_upload(avatar, file)
        if not upload or not upload.filename:
            return _json_response(status_code=422, content={"success": False, "error": "No avatar file selected"})

        filename = _normalize_filename(upload)
        if not any(filename.endswith(ext) for ext in ALLOWED_IMAGE_EXTENSIONS):
            return _json_response(status_code=422, content={"success": False, "error": "Only jpg/jpeg/png are supported"})

        contents = await upload.read(MAX_IMAGE_BYTES + 1)
        file_size = len(contents)
        if file_size == 0:
            return _json_response(status_code=422, content={"success": False, "error": "Empty file"})
        if file_size > MAX_IMAGE_BYTES:
            return _json_response(status_code=422, content={"success": False, "error": "Avatar exceeds 5MB"})

        result = _save_avatar_file(user_id, upload, contents)
        status_code = 200 if result.get("success") else 500
        return _json_response(status_code=status_code, content=result)
    except Exception as e:
        return _json_response(status_code=500, content={"success": False, "error": f"Avatar upload failed: {e}"})


@app.post("/save_exercise_record")
async def save_exercise_record_endpoint(
    exercise_type: str,
    score: float = Query(..., ge=0, le=100),
    count: int = Query(..., ge=0),
    duration: Optional[int] = Query(None, ge=0),
    feedback: Optional[str] = Query(None, max_length=1000),
    client_record_key: Optional[str] = Query(None, pattern=r'^[A-Za-z0-9_-]{1,100}$'),
    user_id: int = Depends(require_app_user),
    score_receipt: Annotated[Optional[str], Header(alias="X-Score-Receipt", max_length=90)] = None,
):
    if exercise_type not in EXERCISE_INFO:
        raise HTTPException(status_code=400, detail='不支持此训练动作')
    if not verify_live(LIVE_SIGNING_KEY, user_id, client_record_key, exercise_type,
                       count, duration, score, score_receipt):
        return _json_response(content={"success": False, "record_saved": False,
                                       "message": "成绩未经确认或已过期，请重新录制"})
    ok = save_exercise_record(user_id, exercise_type, score, count, duration, feedback=feedback, client_record_key=client_record_key)
    return _json_response(status_code=200 if ok else 503, content={"success": ok, "message": "训练记录已保存" if ok else "保存训练记录失败"})


@app.get("/exercise_records/summary")
async def get_user_history_summary_endpoint(
    user_id: int = Depends(require_app_user),
    range_type: str = Query("today"),
):
    return {"success": True, **get_user_history_summary(user_id, range_type)}


@app.get("/checkins/today")
async def get_today_checkin_endpoint(user_id: int = Depends(require_app_user)):
    return {"success": True, **get_today_checkin_status(user_id)}


@app.post("/checkins/today")
async def submit_today_checkin_endpoint(user_id: int = Depends(require_app_user)):
    result = submit_today_checkin(user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/checkins/calendar")
async def get_checkin_calendar_endpoint(
    user_id: int = Depends(require_app_user),
    year: Optional[int] = Query(None),
    month: Optional[int] = Query(None),
):
    return {"success": True, **get_checkin_calendar(user_id, year, month)}


@app.get("/training-plans/home")
async def get_training_plan_home_endpoint(user_id: int = Depends(require_app_user)):
    result = get_training_plan_home(user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/training-plans/templates")
async def create_training_plan_template_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    result = create_training_plan_template(user_id, payload)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/training-plans/templates/favorite")
async def toggle_training_plan_favorite_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    try:
        template_id = int(payload.get("template_id") or 0)
    except (TypeError, ValueError):
        template_id = 0
    result = toggle_training_plan_favorite(user_id, template_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/training-plans")
async def create_training_plan_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    result = create_training_plan(user_id, payload)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/training-plans/coach-share")
async def share_coach_training_plan_endpoint(request: Request, coach_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    try:
        student_id = int(payload.get("student_id") or 0)
    except (TypeError, ValueError):
        student_id = 0
    result = share_coach_training_plan(coach_id, student_id, payload)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/training-plans/complete")
async def complete_training_plan_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    try:
        plan_id = int(payload.get("plan_id") or 0)
    except (TypeError, ValueError):
        plan_id = 0
    result = complete_training_plan(user_id, plan_id, payload.get("record_ids"))
    failures = {'choose_training_records': 409, 'vip_required': 403}
    status_code = 200 if result.get("success") else failures.get(result.get('code'), 400)
    return _json_response(status_code=status_code, content=result)


@app.post("/training-plans/follow/finish")
async def finish_follow_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    try:
        payload = _read_json_payload(await request.json())
    except ValueError as exc:
        raise HTTPException(422, "无法读取跟练记录") from exc
    plan_id = payload.get('plan_id')
    seconds = payload.get('seconds')
    receipts = payload.get('receipts')
    if (set(payload) - {'plan_id', 'seconds', 'receipts'} or type(plan_id) is not int
            or ('receipts' in payload and (not isinstance(receipts, list) or len(receipts) > MAX_RECEIPTS))
            or not isinstance(seconds, list) or not 1 <= len(seconds) <= MAX_TRAINING_PLAN_ITEMS * MAX_TRAINING_PLAN_SETS):
        raise HTTPException(422, "请提交计划编号和每组的训练秒数")
    result = await run_in_threadpool(complete_training_plan, user_id, plan_id, follow_seconds=seconds,
                                     follow_receipts=receipts)
    failures = {'already_completed': 409, 'vip_required': 403, 'invalid_capture': 422}
    status = 200 if result.get("success") else failures.get(result.get('code'), 400)
    return _json_response(status_code=status, content=result)


@app.get("/vip/overview")
async def get_vip_overview_endpoint(user_id: int = Depends(require_app_user)):
    result = get_vip_overview(user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/vip/activate")
async def activate_vip_membership_endpoint(user_id: int = Depends(require_app_user)):

    result = activate_vip_membership(user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/coach/cards")
async def get_coach_cards_endpoint(user_id: int = Depends(require_app_user)):
    result = get_coach_cards(user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/coach/binding/status")
async def get_coach_binding_status_endpoint(user_id: int = Depends(require_app_user)):
    result = get_binding_status(user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/coach/binding/request")
async def request_coach_binding_endpoint(request: Request, student_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    try:
        coach_id = int(payload.get("coach_id") or 0)
    except (TypeError, ValueError):
        coach_id = 0
    note = str(payload.get("note") or '').strip()
    result = request_bind_coach(student_id, coach_id, note)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/coach/students/dashboard")
async def get_coach_dashboard_endpoint(coach_id: int = Depends(require_app_user)):
    result = get_coach_dashboard(coach_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/coach/binding/respond")
async def respond_coach_binding_endpoint(request: Request, coach_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    try:
        request_id = int(payload.get("request_id") or 0)
    except (TypeError, ValueError):
        request_id = 0
    action = str(payload.get("action") or '').strip()
    result = respond_bind_request(coach_id, request_id, action)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/coach/chat/messages")
async def get_coach_chat_messages_endpoint(target_user_id: int = Query(...), user_id: int = Depends(require_app_user)):
    result = get_chat_room(user_id, target_user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/coach/chat/messages")
async def send_coach_chat_message_endpoint(request: Request, sender_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    try:
        receiver_id = int(payload.get("receiver_id") or payload.get("target_user_id") or 0)
    except (TypeError, ValueError):
        receiver_id = 0
    result = send_chat_message(
        sender_id,
        receiver_id,
        str(payload.get("content") or ''),
        str(payload.get("message_type") or 'text'),
        str(payload.get("media_url") or ''),
        payload.get("metadata") if isinstance(payload.get("metadata"), dict) else {},
    )
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/coach/chat/media/upload")
async def upload_coach_chat_media_endpoint(
    user_id: int = Depends(require_app_user),
    image: Optional[UploadFile] = File(None),
    video: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
):
    upload = image or video or file
    if not upload or not upload.filename:
        return _json_response(status_code=422, content={"success": False, "message": "请选择要上传的文件"})
    contents = await upload.read(MAX_VIDEO_BYTES + 1)
    result = save_chat_media(user_id, upload, contents)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/coach/live/request")
async def request_live_guidance_endpoint(request: Request, student_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    try:
        coach_id = int(payload.get("coach_id") or payload.get("target_user_id") or 0)
    except (TypeError, ValueError):
        coach_id = 0
    result = create_live_guidance_request(student_id, coach_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)

@app.get("/coach/applications/status")
async def get_coach_application_status_endpoint(user_id: int = Depends(require_app_user)):
    result = get_coach_application_status(user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/coach/applications/submit")
async def submit_coach_application_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    result = submit_coach_application(user_id, payload)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/coach/applications/media/upload")
async def upload_coach_application_media_endpoint(
    user_id: int = Depends(require_app_user),
    image: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
):
    upload = _pick_upload(image, file)
    if not upload or not upload.filename:
        return _json_response(status_code=422, content={"success": False, "message": "请选择要上传的文件"})
    contents = await upload.read(MAX_IMAGE_BYTES + 1)
    result = save_coach_application_media(user_id, upload, contents)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/coach/detail")
async def get_coach_detail_endpoint(coach_id: int = Query(...), viewer_id: int = Depends(require_app_user)):
    result = get_coach_detail(coach_id, viewer_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/app/usage/track")
async def track_app_usage_endpoint(request: Request, user_id: int = Depends(require_app_user)):
    payload = _read_json_payload(await request.json())
    result = track_app_usage_event(
        user_id=user_id,
        event_type=str(payload.get("event_type") or 'page_view'),
        event_name=str(payload.get("event_name") or ''),
        page_path=str(payload.get("page_path") or ''),
        extra=payload.get("extra") if isinstance(payload.get("extra"), dict) else {},
    )
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/admin/app/overview")
async def get_admin_overview_endpoint(user_id: int = Depends(require_app_admin), days: int = Query(14), months: int = Query(6)):
    result = get_admin_overview(user_id, days, months)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/admin/app/users/detail")
async def get_admin_user_detail_endpoint(target_user_id: int = Query(...), user_id: int = Depends(require_app_admin)):
    result = get_admin_user_detail(user_id, target_user_id)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)

@app.get("/admin/app/users")
async def list_admin_users_endpoint(user_id: int = Depends(require_app_admin), keyword: str = Query(''), role: str = Query('')):
    result = list_admin_users(user_id, keyword, role)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/admin/app/users/role")
async def update_admin_user_role_endpoint(request: Request, admin_user_id: int = Depends(require_app_admin)):
    payload = _read_json_payload(await request.json())
    try:
        target_user_id = int(payload.get("target_user_id") or 0)
    except (TypeError, ValueError):
        target_user_id = 0
    result = update_admin_user_role(admin_user_id, target_user_id, str(payload.get("role") or ''))
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.get("/admin/app/coach-applications")
async def list_admin_coach_applications_endpoint(user_id: int = Depends(require_app_admin), status: str = Query('')):
    result = list_admin_coach_applications(user_id, status)
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)


@app.post("/admin/app/coach-applications/review")
async def review_admin_coach_application_endpoint(request: Request, admin_user_id: int = Depends(require_app_admin)):
    payload = _read_json_payload(await request.json())
    try:
        application_id = int(payload.get("application_id") or 0)
    except (TypeError, ValueError):
        application_id = 0
    result = review_admin_coach_application(
        admin_user_id,
        application_id,
        str(payload.get("action") or ''),
        str(payload.get("review_note") or ''),
    )
    status_code = 200 if result.get("success") else 400
    return _json_response(status_code=status_code, content=result)

@app.post("/analyze_image")
async def analyze_image_file(
    exercise_type: str = Query("squat"),
    allow_cloud: bool = False,
    user_id: int = Depends(require_app_user),
    client_record_key: Optional[str] = Query(None, pattern=r'^[A-Za-z0-9_-]{1,100}$'),
    image: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
):
    try:
        upload = _pick_upload(image, file)
        if not upload or not upload.filename:
            return _json_response(status_code=422, content={"error": "No image file selected", "success": False})

        filename = _normalize_filename(upload)
        if not any(filename.endswith(ext) for ext in ALLOWED_IMAGE_EXTENSIONS):
            return _json_response(status_code=422, content={"error": "Only jpg/jpeg/png are supported", "success": False})

        contents = await upload.read(MAX_IMAGE_BYTES + 1)
        file_size = len(contents)
        if file_size == 0:
            return _json_response(status_code=422, content={"error": "Empty file", "success": False})
        if file_size > MAX_IMAGE_BYTES:
            return _json_response(status_code=422, content={"error": "Image exceeds 5MB", "success": False})

        content_type = _normalize_mime(upload)
        if content_type and content_type not in ALLOWED_IMAGE_MIME_TYPES:
            return _json_response(status_code=422, content={"error": "Unsupported image MIME type", "success": False})

        result = await run_in_threadpool(file_analyzer.analyze_image, contents, exercise_type)
        if not result.get("success"):
            return _json_response(status_code=400, content=result)

        result["ai_feedback"] = await run_in_threadpool(generate_ai_feedback, exercise_type, result, allow_cloud)

        result['record_saved'] = save_exercise_record(
            user_id=user_id,
            exercise_type=exercise_type,
            score=result.get("score", 0),
            count=result.get("count", 0),
            duration=0,
            feedback=result.get("feedback", ""),
            client_record_key=client_record_key,
            record_source='photo',
        )
        return _json_response(content=result)
    except Exception as e:
        print(f'Image analysis failed: {e}')
        return _json_response(status_code=500, content={"error": "图片分析失败，请稍后重试", "success": False})


@app.post("/analyze_video")
async def analyze_video_file(
    exercise_type: str = Query("squat"),
    allow_cloud: bool = False,
    user_id: int = Depends(require_app_user),
    client_record_key: Optional[str] = Query(None, pattern=r'^[A-Za-z0-9_-]{1,100}$'),
    video: Optional[UploadFile] = File(None),
    file: Optional[UploadFile] = File(None),
):
    try:
        upload = _pick_upload(video, file)
        if not upload or not upload.filename:
            return _json_response(status_code=422, content={"error": "No video file selected", "success": False})

        filename = _normalize_filename(upload)
        if not any(filename.endswith(ext) for ext in ALLOWED_VIDEO_EXTENSIONS):
            return _json_response(status_code=422, content={"error": "Only mp4/mov/avi/mkv are supported", "success": False})

        contents = await upload.read(MAX_VIDEO_BYTES + 1)
        file_size = len(contents)
        if file_size == 0:
            return _json_response(status_code=422, content={"error": "Empty file", "success": False})
        if file_size > MAX_VIDEO_BYTES:
            return _json_response(status_code=422, content={"error": "Video exceeds 50MB", "success": False})

        content_type = _normalize_mime(upload)
        if content_type and content_type not in ALLOWED_VIDEO_MIME_TYPES:
            return _json_response(status_code=422, content={"error": "Unsupported video MIME type", "success": False})

        result = await run_in_threadpool(
            file_analyzer.analyze_video,
            contents,
            exercise_type,
            max_duration_seconds=MAX_VIDEO_DURATION_SECONDS,
        )
        if not result.get("success"):
            return _json_response(status_code=400, content=result)

        if not trusted(result):
            result["record_saved"] = False
            return _json_response(content=result)

        result["ai_feedback"] = await run_in_threadpool(generate_ai_feedback, exercise_type, result, allow_cloud)

        summary = result.get("summary", {})
        result['record_saved'] = save_exercise_record(
            user_id=user_id,
            exercise_type=exercise_type,
            score=summary.get("avg_score", 0),
            count=summary.get("final_count", 0),
            duration=record_seconds(exercise_type, summary),
            feedback=summary.get("most_common_feedback", ""),
            client_record_key=client_record_key,
            record_source='video',
        )
        return _json_response(content=result)
    except Exception as e:
        print(f'Video analysis failed: {e}')
        return _json_response(status_code=500, content={"error": "视频分析失败，请稍后重试", "success": False})


def _local_server_running() -> bool:
    """Only reuse a healthy local VersionSport backend on repeated launches."""
    if os.name != "nt" or APP_HOST != "127.0.0.1":
        return False
    client = HTTPConnection(APP_HOST, APP_PORT, timeout=2)
    try:
        client.request("GET", "/health")
        response = client.getresponse()
        if response.status != 200:
            return False
        state = json.loads(response.read(8192))
        return (
            isinstance(state, dict)
            and state.get("status") == "healthy"
            and state.get("schema_ready") is True
            and state.get("database_status") == "connected"
            and state.get("supported_exercises") == list(ANALYZER_FACTORIES)
        )
    except (OSError, HTTPExceptionFromClient, ValueError):
        return False
    finally:
        client.close()


if __name__ == "__main__":
    import uvicorn

    ensure_portable_database()
    if _local_server_running():
        print(f"VersionSport 已在运行，地址为 http://{APP_HOST}:{APP_PORT}/health 。如需加载新代码，请先停止原服务。")
        sys.exit(0)
    uvicorn.run(
        app,
        host=APP_HOST,
        port=APP_PORT,
        proxy_headers=True,
        forwarded_allow_ips="127.0.0.1,::1",
    )




































