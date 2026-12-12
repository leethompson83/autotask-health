from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.db.models import DailyTicketSnapshot, Ticket
from app.rules_config import DONE_STATUS_IDS
from app.services.rules_engine import evaluate_ticket_health
from app.services.sync_service import get_holidays

CHICAGO_TZ = ZoneInfo("America/Chicago")


def take_daily_snapshot(db: Session) -> int:
    now_utc = datetime.now(timezone.utc)
    today_ct = now_utc.astimezone(CHICAGO_TZ).date()
    holidays = get_holidays(db)

    open_tickets = db.scalars(
        select(Ticket).where(Ticket.status_id.not_in(DONE_STATUS_IDS))
    ).all()

    for t in open_tickets:
        health = evaluate_ticket_health(db, t, holidays, now_utc=now_utc)
        serialized_flags = [
            {"code": f.code, "severity": f.severity, "message": f.message}
            for f in health.flags
        ]
        stmt = pg_insert(DailyTicketSnapshot).values(
            snapshot_date=today_ct,
            ticket_id=t.id,
            status_id=t.status_id,
            queue_id=t.queue_id,
            assigned_resource_id=t.assigned_resource_id,
            is_stale=health.is_stale,
            stale_biz_days=health.stale_biz_days,
            flags=serialized_flags,
        ).on_conflict_do_update(
            constraint="uq_snapshot_date_ticket",
            set_={
                "status_id": t.status_id,
                "queue_id": t.queue_id,
                "assigned_resource_id": t.assigned_resource_id,
                "is_stale": health.is_stale,
                "stale_biz_days": health.stale_biz_days,
                "flags": serialized_flags,
            },
        )
        db.execute(stmt)

    db.commit()
    return len(open_tickets)
