from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

CHICAGO_TZ = ZoneInfo("America/Chicago")
WORK_START = time(8, 0)
WORK_END = time(17, 0)
BIZ_MINUTES_PER_DAY = 9 * 60  # 540 minutes


def ensure_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def business_minutes_between(
    start_dt: datetime,
    end_dt: datetime,
    holidays: set[date] | None = None,
) -> int:
    """Compute exact business minutes between two datetimes in America/Chicago (Mon-Fri 8a-5p)."""
    start_local = ensure_utc(start_dt).astimezone(CHICAGO_TZ)
    end_local = ensure_utc(end_dt).astimezone(CHICAGO_TZ)

    if end_local <= start_local:
        return 0

    holiday_set = holidays or set()
    total_minutes = 0
    current_day = start_local.date()
    last_day = end_local.date()

    while current_day <= last_day:
        if current_day.weekday() < 5 and current_day not in holiday_set:
            day_open = datetime.combine(current_day, WORK_START, tzinfo=CHICAGO_TZ)
            day_close = datetime.combine(current_day, WORK_END, tzinfo=CHICAGO_TZ)

            overlap_start = max(start_local, day_open)
            overlap_end = min(end_local, day_close)
            if overlap_end > overlap_start:
                total_minutes += int((overlap_end - overlap_start).total_seconds() // 60)

        current_day += timedelta(days=1)

    return total_minutes


def business_days_between(
    start_dt: datetime,
    end_dt: datetime,
    holidays: set[date] | None = None,
) -> float:
    mins = business_minutes_between(start_dt, end_dt, holidays)
    return round(mins / BIZ_MINUTES_PER_DAY, 2)
