"""One interpretation of exercise records for history, plans and energy."""

PLAN_COMPLETION_FEEDBACK_PREFIX = "[plan_completion]"
RECORD_FIELDS = (
    "id, exercise_type, score, count, duration, video_path, image_path, "
    "feedback, created_at, record_source, plan_id, weight_kg_snapshot"
)

# SQL equivalent for the cross-user dashboard. The dashboard aggregates in the
# database rather than loading every user's workout history into memory.
_LEGACY_PLAN_SQL = (
    f"COALESCE(record_source, '') = '' AND "
    f"SUBSTR(feedback, 1, {len(PLAN_COMPLETION_FEEDBACK_PREFIX)}) = '{PLAN_COMPLETION_FEEDBACK_PREFIX}'"
)
TRAINING_ROWS_SQL = f"""
    SELECT id, user_id, exercise_type, count, created_at,
           CASE WHEN record_source = 'plan' OR ({_LEGACY_PLAN_SQL}) THEN NULL ELSE score END AS score,
           CASE WHEN plan_id IS NOT NULL THEN CONCAT('p:', user_id, ':', plan_id)
                WHEN ({_LEGACY_PLAN_SQL}) AND created_at IS NOT NULL
                    THEN CONCAT('l:', user_id, ':', created_at, ':', HEX(feedback))
                ELSE CONCAT('r:', id) END AS session_id
    FROM exercise_records
    WHERE duration > 0 AND COALESCE(record_source, '') <> 'photo'
      AND (COALESCE(image_path, '') = '' OR COALESCE(video_path, '') <> '')
"""


def is_plan_entry(row):
    """Manual plan entries have no measured score, including old placeholder 100s."""
    source = row.get("record_source")
    if source:
        return source == "plan"
    return str(row.get("feedback") or "").startswith(PLAN_COMPLETION_FEEDBACK_PREFIX)


def is_timed_training(row):
    # Older photo evaluations can have either an image path or just zero duration.
    if row.get("record_source") == "photo" or (row.get("image_path") and not row.get("video_path")):
        return False
    return (row.get("duration") or 0) > 0


def training_score(row):
    if not is_timed_training(row) or is_plan_entry(row) or row.get("score") is None:
        return None
    return float(row["score"])


def session_key(row):
    """Keys are scoped to one user's rows. Never collapse independent timed sessions."""
    if row.get("plan_id"):
        return ("plan", row["plan_id"])
    if is_plan_entry(row) and row.get("created_at"):
        # Older clients inserted one row per movement in a single transaction.
        # A title alone is insufficient as plans can be repeated on the same day.
        return ("legacy_plan", row.get("feedback"), row["created_at"])
    return ("record", row.get("id", id(row)))
