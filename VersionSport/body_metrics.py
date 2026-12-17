"""Private measurements by Beijing calendar date, independent of profile and workout weight."""
from datetime import date, timedelta
from decimal import Decimal
from secrets import randbits
from typing import Annotated

from fastapi import Depends, HTTPException, Query
from mysql.connector import IntegrityError, errorcode
from pydantic import BaseModel, ConfigDict, Field, model_validator

from energy import diary_date
from privacy import transaction


TABLE_SQL = """
CREATE TABLE IF NOT EXISTS body_measurements (
    user_id INT NOT NULL,
    measured_on DATE NOT NULL,
    weight_kg DECIMAL(5,1) DEFAULT NULL,
    waist_cm DECIMAL(5,1) DEFAULT NULL,
    hip_cm DECIMAL(5,1) DEFAULT NULL,
    revision BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY (user_id, measured_on),
    CONSTRAINT fk_body_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
"""


def ensure_body_metrics(cursor):
    cursor.execute(TABLE_SQL)


FIRST_DAY = date(1900, 1, 1)
MAX_REVISION = 1 << 52
CONFLICT = "当天记录已变更，请刷新后核对"
MeasurementValue = Annotated[Decimal, Field(ge=20, le=300, max_digits=4, decimal_places=1)]


class Measurement(BaseModel):
    model_config = ConfigDict(extra="forbid")
    weight_kg: MeasurementValue | None = None
    waist_cm: MeasurementValue | None = None
    hip_cm: MeasurementValue | None = None
    revision: int = Field(default=0, ge=0, le=MAX_REVISION, strict=True)

    @model_validator(mode="after")
    def check_values(self):
        if self.weight_kg is None and self.waist_cm is None and self.hip_cm is None:
            raise ValueError("请至少填写一项测量值")
        return self


def _day(value):
    day = diary_date(value)
    if day < FIRST_DAY:
        raise HTTPException(422, "请选择 1900 年以来的日期")
    return day


def _save(cursor, uid, day, entry):
    # An old confirmation must not match a day that was deleted and then re-created.
    # Keep the token exactly representable in JavaScript.
    revision = randbits(52) + 1
    values = (entry.weight_kg, entry.waist_cm, entry.hip_cm, revision, uid, day)
    if entry.revision:
        cursor.execute(
            """UPDATE body_measurements SET weight_kg=%s, waist_cm=%s, hip_cm=%s, revision=%s
               WHERE user_id=%s AND measured_on=%s AND revision=%s""",
            (*values, entry.revision),
        )
        if cursor.rowcount != 1:
            raise HTTPException(409, CONFLICT)
    else:
        try:
            cursor.execute(
                """INSERT INTO body_measurements (weight_kg, waist_cm, hip_cm, revision, user_id, measured_on)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                values,
            )
        except IntegrityError as exc:
            if exc.errno == errorcode.ER_DUP_ENTRY:
                raise HTTPException(409, CONFLICT) from exc
            raise
    return {**entry.model_dump(), "measured_on": day, "revision": revision}


def register_body_routes(app, require_app_user, get_db_connection):
    @app.get("/body/measurements")
    def measurements(end: str | None = None, days: int = Query(30, ge=1, le=90),
                     uid: int = Depends(require_app_user)):
        last = _day(end)
        first = max(FIRST_DAY, last - timedelta(days=days - 1))
        with transaction(get_db_connection) as cursor:
            cursor.execute(
                """SELECT measured_on, weight_kg, waist_cm, hip_cm, revision FROM body_measurements
                   WHERE user_id=%s AND measured_on BETWEEN %s AND %s ORDER BY measured_on""",
                (uid, first, last),
            )
            records = cursor.fetchall()
        return {"success": True, "start": first, "end": last, "records": records}

    @app.put("/body/measurements/{day}")
    def save_measurement(day: str, entry: Measurement, uid: int = Depends(require_app_user)):
        """Replace one day's measurements. Omitted or null values clear that field."""
        measured_on = _day(day)
        with transaction(get_db_connection) as cursor:
            record = _save(cursor, uid, measured_on, entry)
        return {"success": True, "record": record}

    @app.delete("/body/measurements/{day}")
    def delete_measurement(day: str, revision: int = Query(..., ge=1, le=MAX_REVISION),
                           uid: int = Depends(require_app_user)):
        measured_on = _day(day)
        with transaction(get_db_connection) as cursor:
            cursor.execute(
                "DELETE FROM body_measurements WHERE user_id=%s AND measured_on=%s AND revision=%s",
                (uid, measured_on, revision),
            )
            if cursor.rowcount != 1:
                raise HTTPException(409, CONFLICT)
        return {"success": True, "measured_on": measured_on}
