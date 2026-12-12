from datetime import datetime, timezone
from sqlalchemy import select

from app.db.models import Resource, Ticket, TicketStateHistory
from app.db.session import SessionLocal
from app.rules_config import STATUS_RULES
from app.services.business_hours import CHICAGO_TZ, business_minutes_between
from app.services.sync_service import get_holidays


def fmt_hrs(mins: int | None) -> str:
    if mins is None:
        return "N/A"
    return f"{mins / 60:.2f} biz hrs"


def main() -> None:
    db = SessionLocal()
    now_utc = datetime.now(timezone.utc)
    holidays = get_holidays(db)
    resources = {
        r.id: f"{r.first_name or ''} {r.last_name or ''}".strip()
        for r in db.scalars(select(Resource)).all()
    }

    tickets = db.scalars(
        select(Ticket).order_by(Ticket.last_activity_date.desc()).limit(10)
    ).all()

    for t in tickets:
        status_name = STATUS_RULES.get(t.status_id).name if t.status_id in STATUS_RULES else str(t.status_id)
        owner = resources.get(t.assigned_resource_id, "Unassigned")
        fr_owner = resources.get(t.first_response_resource_id, "None")
        created_ct = t.create_date.astimezone(CHICAGO_TZ).strftime("%Y-%m-%d %H:%M CT")

        comp_mins = (
            business_minutes_between(t.create_date, t.completed_date, holidays)
            if t.completed_date
            else None
        )

        # Delay breakdown from ticket_state_history
        intervals = db.scalars(
            select(TicketStateHistory).where(TicketStateHistory.ticket_id == t.id)
        ).all()
        on_us_mins = 0
        ext_mins = 0
        for iv in intervals:
            mins = iv.business_minutes
            if mins is None:
                mins = business_minutes_between(iv.started_at, now_utc, holidays)
            rule = STATUS_RULES.get(iv.status_id)
            if rule and rule.bucket == "ON_US":
                on_us_mins += mins
            elif rule and rule.bucket == "EXTERNAL_WAIT":
                ext_mins += mins

        print("-" * 75)
        print(f"[{t.ticket_number}] {t.title[:65]}")
        print(f"  Created: {created_ct} | Status: {status_name} | Owner: {owner}")
        print(f"  First Response: {fmt_hrs(t.first_response_biz_minutes)} (by {fr_owner})")
        print(f"  Delay -> On Us: {fmt_hrs(on_us_mins)} | External: {fmt_hrs(ext_mins)}")
        print(f"  Completion: {fmt_hrs(comp_mins)} | Reopened Count: {t.reopened_count}")

    db.close()


if __name__ == "__main__":
    main()
