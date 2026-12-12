from collections import defaultdict
from datetime import datetime, timedelta, timezone
from statistics import median
from typing import Any
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import (
    AutotaskPicklist,
    Company,
    DailyTicketSnapshot,
    Resource,
    ServiceCall,
    ServiceCallTicket,
    Ticket,
    TicketNote,
    TicketStateHistory,
    TimeEntry,
)
from app.rules_config import DONE_STATUS_IDS, STATUS_RULES
from app.services.business_hours import business_minutes_between, ensure_utc
from app.services.rules_engine import evaluate_ticket_health
from app.services.sync_service import get_holidays

SEVERITY_RANK = {"CRITICAL": 0, "STALE": 1, "WARNING": 2}


def _lookup_maps(db: Session) -> tuple[dict[int, str], dict[int, str], dict[int, str], dict[int, str]]:
    statuses = {
        p.value_id: p.label
        for p in db.scalars(
            select(AutotaskPicklist).where(
                AutotaskPicklist.entity_name == "Tickets",
                AutotaskPicklist.field_name == "status",
            )
        ).all()
    }
    queues = {
        p.value_id: p.label
        for p in db.scalars(
            select(AutotaskPicklist).where(
                AutotaskPicklist.entity_name == "Tickets",
                AutotaskPicklist.field_name == "queueID",
            )
        ).all()
    }
    resources = {
        r.id: f"{r.first_name or ''} {r.last_name or ''}".strip() or f"Resource {r.id}"
        for r in db.scalars(select(Resource)).all()
    }
    companies = {c.id: c.company_name for c in db.scalars(select(Company)).all()}
    return statuses, queues, resources, companies


def get_action_queue(
    db: Session,
    flag_code: str | None = None,
    resource_id: int | None = None,
    queue_id: int | None = None,
    status_id: int | None = None,
    company_id: int | None = None,
    only_flagged: bool = True,
) -> list[dict[str, Any]]:
    now_utc = datetime.now(timezone.utc)
    holidays = get_holidays(db)
    statuses, queues, resources, companies = _lookup_maps(db)

    stmt = select(Ticket).where(Ticket.status_id.not_in(DONE_STATUS_IDS))
    if resource_id is not None:
        stmt = stmt.where(Ticket.assigned_resource_id == resource_id)
    if queue_id is not None:
        stmt = stmt.where(Ticket.queue_id == queue_id)
    if status_id is not None:
        stmt = stmt.where(Ticket.status_id == status_id)
    if company_id is not None:
        stmt = stmt.where(Ticket.company_id == company_id)

    tickets = db.scalars(stmt).all()
    rows: list[dict[str, Any]] = []

    for t in tickets:
        health = evaluate_ticket_health(db, t, holidays, now_utc=now_utc)
        if only_flagged and not health.flags:
            continue
        if flag_code and not any(f.code == flag_code for f in health.flags):
            continue

        top_sev = (
            min((SEVERITY_RANK.get(f.severity, 9) for f in health.flags), default=9)
        )
        rows.append(
            {
                "ticket_id": t.id,
                "ticket_number": t.ticket_number,
                "title": t.title,
                "company_id": t.company_id,
                "company": companies.get(t.company_id or -1, "Unknown"),
                "queue_id": t.queue_id,
                "queue": queues.get(t.queue_id or -1, "Unassigned"),
                "status_id": t.status_id,
                "status": statuses.get(t.status_id, str(t.status_id)),
                "bucket": STATUS_RULES[t.status_id].bucket if t.status_id in STATUS_RULES else "ON_US",
                "owner_id": t.assigned_resource_id,
                "owner": resources.get(t.assigned_resource_id or -1, "Unassigned"),
                "create_date": t.create_date.isoformat(),
                "is_stale": health.is_stale,
                "stale_biz_days": health.stale_biz_days,
                "days_since_progress": health.days_since_progress,
                "top_severity_rank": top_sev,
                "flags": [
                    {"code": f.code, "severity": f.severity, "message": f.message}
                    for f in health.flags
                ],
            }
        )

    rows.sort(key=lambda r: (r["top_severity_rank"], -r["stale_biz_days"], -r["days_since_progress"]))
    return rows


def get_ticket_timeline(db: Session, ticket_id: int) -> dict[str, Any] | None:
    ticket = db.get(Ticket, ticket_id)
    if not ticket:
        return None

    now_utc = datetime.now(timezone.utc)
    holidays = get_holidays(db)
    statuses, queues, resources, companies = _lookup_maps(db)
    health = evaluate_ticket_health(db, ticket, holidays, now_utc=now_utc)

    events: list[dict[str, Any]] = [
        {
            "timestamp": ensure_utc(ticket.create_date).isoformat(),
            "type": "CREATED",
            "actor": "System",
            "title": "Ticket Created",
            "detail": f"Queue: {queues.get(ticket.queue_id or -1, 'Unknown')}",
            "hours": None,
            "is_zero_hour": False,
        }
    ]

    for h in db.scalars(
        select(TicketStateHistory)
        .where(TicketStateHistory.ticket_id == ticket.id)
        .order_by(TicketStateHistory.started_at.asc())
    ).all():
        events.append(
            {
                "timestamp": ensure_utc(h.started_at).isoformat(),
                "type": "STATE_CHANGE",
                "actor": resources.get(h.assigned_resource_id or -1, "Unassigned"),
                "title": f"Status: {statuses.get(h.status_id, str(h.status_id))}",
                "detail": f"Owner: {resources.get(h.assigned_resource_id or -1, 'Unassigned')}",
                "hours": round((h.business_minutes or 0) / 60.0, 2) if h.business_minutes else None,
                "is_zero_hour": False,
            }
        )

    for te in db.scalars(
        select(TimeEntry)
        .where(TimeEntry.ticket_id == ticket.id)
        .order_by(TimeEntry.date_worked.asc())
    ).all():
        hrs = float(te.hours_worked or 0)
        ts = ensure_utc(te.start_date_time or te.date_worked)
        events.append(
            {
                "timestamp": ts.isoformat(),
                "type": "TIME_ENTRY",
                "actor": resources.get(te.resource_id or -1, "Unknown"),
                "title": f"Time Entry ({hrs:.2f} hrs)",
                "detail": te.summary_notes or "",
                "hours": hrs,
                "is_zero_hour": hrs <= 0,
            }
        )

    for n in db.scalars(
        select(TicketNote)
        .where(TicketNote.ticket_id == ticket.id)
        .order_by(TicketNote.create_date_time.asc())
    ).all():
        events.append(
            {
                "timestamp": ensure_utc(n.create_date_time).isoformat(),
                "type": "NOTE",
                "actor": resources.get(n.creator_resource_id or -1, "System / Customer"),
                "title": n.title or "Ticket Note (0 hr)",
                "detail": n.description or "",
                "hours": 0.0,
                "is_zero_hour": True,
                "is_automated": n.is_automated_system,
            }
        )

    for sc in db.scalars(
        select(ServiceCall)
        .join(ServiceCallTicket, ServiceCallTicket.service_call_id == ServiceCall.id)
        .where(ServiceCallTicket.ticket_id == ticket.id)
        .order_by(ServiceCall.start_date_time.asc())
    ).all():
        events.append(
            {
                "timestamp": ensure_utc(sc.start_date_time).isoformat(),
                "type": "SERVICE_CALL",
                "actor": "Dispatch",
                "title": f"Service Call ({'Canceled' if sc.is_canceled else 'Scheduled'})",
                "detail": f"{ensure_utc(sc.start_date_time).isoformat()} -> {ensure_utc(sc.end_date_time).isoformat()} | {sc.description or ''}",
                "hours": None,
                "is_zero_hour": False,
            }
        )

    events.sort(key=lambda e: e["timestamp"])

    return {
        "ticket_id": ticket.id,
        "ticket_number": ticket.ticket_number,
        "title": ticket.title,
        "company": companies.get(ticket.company_id or -1, "Unknown"),
        "queue": queues.get(ticket.queue_id or -1, "Unassigned"),
        "status": statuses.get(ticket.status_id, str(ticket.status_id)),
        "owner": resources.get(ticket.assigned_resource_id or -1, "Unassigned"),
        "is_stale": health.is_stale,
        "stale_biz_days": health.stale_biz_days,
        "flags": [{"code": f.code, "severity": f.severity, "message": f.message} for f in health.flags],
        "timeline": events,
    }


def get_department_scorecard(db: Session, days: int = 30) -> dict[str, Any]:
    now_utc = datetime.now(timezone.utc)
    cutoff = now_utc - timedelta(days=days)
    holidays = get_holidays(db)
    statuses, queues, _, _ = _lookup_maps(db)

    created_tickets = db.scalars(select(Ticket).where(Ticket.create_date >= cutoff)).all()
    completed_tickets = db.scalars(
        select(Ticket).where(Ticket.completed_date.is_not(None), Ticket.completed_date >= cutoff)
    ).all()

    fr_mins = [
        t.first_response_biz_minutes
        for t in created_tickets
        if t.first_response_biz_minutes is not None
    ]
    comp_mins = [
        business_minutes_between(t.create_date, t.completed_date, holidays)
        for t in completed_tickets
        if t.completed_date
    ]

    # Delay breakdown from state intervals overlapping the window
    intervals = db.scalars(
        select(TicketStateHistory).where(
            (TicketStateHistory.ended_at.is_(None)) | (TicketStateHistory.ended_at >= cutoff)
        )
    ).all()

    delay_by_status_mins: dict[int, int] = defaultdict(int)
    on_us_mins = 0
    external_wait_mins = 0

    for iv in intervals:
        iv_start = max(ensure_utc(iv.started_at), cutoff)
        iv_end = ensure_utc(iv.ended_at) or now_utc
        mins = business_minutes_between(iv_start, iv_end, holidays)
        if mins <= 0:
            continue
        delay_by_status_mins[iv.status_id] += mins
        rule = STATUS_RULES.get(iv.status_id)
        if rule and rule.bucket == "EXTERNAL_WAIT":
            external_wait_mins += mins
        elif not rule or rule.bucket == "ON_US":
            on_us_mins += mins

    # Current open health & stale rate
    open_tickets = db.scalars(select(Ticket).where(Ticket.status_id.not_in(DONE_STATUS_IDS))).all()
    stale_open = sum(
        1 for t in open_tickets if evaluate_ticket_health(db, t, holidays, now_utc=now_utc).is_stale
    )

    by_queue: dict[str, int] = defaultdict(int)
    for t in created_tickets:
        by_queue[queues.get(t.queue_id or -1, "Unassigned")] += 1

    return {
        "window_days": days,
        "creation_count": len(created_tickets),
        "creation_by_queue": dict(sorted(by_queue.items(), key=lambda x: -x[1])),
        "first_response": {
            "sample_count": len(fr_mins),
            "avg_biz_hrs": round((sum(fr_mins) / len(fr_mins)) / 60.0, 2) if fr_mins else 0.0,
            "median_biz_hrs": round(median(fr_mins) / 60.0, 2) if fr_mins else 0.0,
        },
        "completion": {
            "completed_count": len(comp_mins),
            "avg_biz_hrs": round((sum(comp_mins) / len(comp_mins)) / 60.0, 2) if comp_mins else 0.0,
            "median_biz_hrs": round(median(comp_mins) / 60.0, 2) if comp_mins else 0.0,
            "reopened_tickets_in_window": sum(1 for t in created_tickets if t.reopened_count > 0),
        },
        "delay_breakdown": {
            "on_us_biz_hrs": round(on_us_mins / 60.0, 2),
            "external_wait_biz_hrs": round(external_wait_mins / 60.0, 2),
            "by_status_biz_hrs": {
                statuses.get(sid, str(sid)): round(m / 60.0, 2)
                for sid, m in sorted(delay_by_status_mins.items(), key=lambda x: -x[1])
            },
        },
        "current_open_health": {
            "open_count": len(open_tickets),
            "stale_count": stale_open,
            "stale_rate_pct": round((stale_open / len(open_tickets)) * 100.0, 1) if open_tickets else 0.0,
        },
    }


def get_technician_scorecard(db: Session, days: int = 30) -> list[dict[str, Any]]:
    now_utc = datetime.now(timezone.utc)
    cutoff = now_utc - timedelta(days=days)
    cutoff_date = cutoff.date()
    holidays = get_holidays(db)
    _, _, resources, _ = _lookup_maps(db)

    active_techs = db.scalars(
        select(Resource).where(Resource.is_active.is_(True), Resource.is_system_account.is_(False))
    ).all()

    tech_stats: dict[int, dict[str, Any]] = {
        r.id: {
            "resource_id": r.id,
            "technician": resources.get(r.id, f"Resource {r.id}"),
            "fr_minutes": [],
            "fr_within_1_biz_day": 0,
            "on_us_delay_mins": 0,
            "waiting_te_mins": 0,
            "stale_snapshot_days": 0,
            "keep_alive_flags": 0,
            "schedule_drift_flags": 0,
            "mismatch_flags": 0,
            "current_open_tickets": 0,
            "current_stale_tickets": 0,
        }
        for r in active_techs
    }

    # 1. First Response attributed to Primary Resource at response time
    fr_tickets = db.scalars(
        select(Ticket).where(
            Ticket.create_date >= cutoff,
            Ticket.first_response_resource_id.is_not(None),
            Ticket.first_response_biz_minutes.is_not(None),
        )
    ).all()
    for t in fr_tickets:
        rid = t.first_response_resource_id
        if rid in tech_stats:
            mins = t.first_response_biz_minutes or 0
            tech_stats[rid]["fr_minutes"].append(mins)
            if mins <= 540:  # <= 1 business day (9 hrs)
                tech_stats[rid]["fr_within_1_biz_day"] += 1

    # 2. Fair Historical Delay & Waiting Time Entries lag from state intervals
    intervals = db.scalars(
        select(TicketStateHistory).where(
            TicketStateHistory.assigned_resource_id.is_not(None),
            (TicketStateHistory.ended_at.is_(None)) | (TicketStateHistory.ended_at >= cutoff),
        )
    ).all()
    for iv in intervals:
        rid = iv.assigned_resource_id
        if rid not in tech_stats:
            continue
        iv_start = max(ensure_utc(iv.started_at), cutoff)
        iv_end = ensure_utc(iv.ended_at) or now_utc
        mins = business_minutes_between(iv_start, iv_end, holidays)
        if mins <= 0:
            continue
        rule = STATUS_RULES.get(iv.status_id)
        if not rule or rule.bucket == "ON_US":
            tech_stats[rid]["on_us_delay_mins"] += mins
        if iv.status_id == 26:  # Waiting Time Entries
            tech_stats[rid]["waiting_te_mins"] += mins

    # 3. Historical Stale-Ticket Days & Flag Counts from nightly snapshots
    snaps = db.scalars(
        select(DailyTicketSnapshot).where(
            DailyTicketSnapshot.snapshot_date >= cutoff_date,
            DailyTicketSnapshot.assigned_resource_id.is_not(None),
        )
    ).all()
    for s in snaps:
        rid = s.assigned_resource_id
        if rid not in tech_stats:
            continue
        if s.is_stale:
            tech_stats[rid]["stale_snapshot_days"] += 1
        for fl in s.flags or []:
            code = fl.get("code")
            if code == "KEEP_ALIVE_LOOP":
                tech_stats[rid]["keep_alive_flags"] += 1
            elif code == "SCHEDULE_DRIFT":
                tech_stats[rid]["schedule_drift_flags"] += 1
            elif code and code.startswith("MISMATCH_"):
                tech_stats[rid]["mismatch_flags"] += 1

    # 4. Current Live Open Workload
    open_tickets = db.scalars(
        select(Ticket).where(
            Ticket.status_id.not_in(DONE_STATUS_IDS),
            Ticket.assigned_resource_id.is_not(None),
        )
    ).all()
    for t in open_tickets:
        rid = t.assigned_resource_id
        if rid not in tech_stats:
            continue
        tech_stats[rid]["current_open_tickets"] += 1
        if evaluate_ticket_health(db, t, holidays, now_utc=now_utc).is_stale:
            tech_stats[rid]["current_stale_tickets"] += 1

    output: list[dict[str, Any]] = []
    for rid, st in tech_stats.items():
        fr_list = st["fr_minutes"]
        fr_count = len(fr_list)
        # Only include techs with activity or open tickets
        if fr_count == 0 and st["on_us_delay_mins"] == 0 and st["current_open_tickets"] == 0:
            continue
        output.append(
            {
                "resource_id": rid,
                "technician": st["technician"],
                "fr_count": fr_count,
                "avg_fr_biz_hrs": round((sum(fr_list) / fr_count) / 60.0, 2) if fr_count else None,
                "fr_sla_1day_pct": round((st["fr_within_1_biz_day"] / fr_count) * 100.0, 1) if fr_count else None,
                "on_us_delay_biz_hrs": round(st["on_us_delay_mins"] / 60.0, 2),
                "waiting_time_entries_biz_hrs": round(st["waiting_te_mins"] / 60.0, 2),
                "stale_ticket_days": st["stale_snapshot_days"],
                "keep_alive_count": st["keep_alive_flags"],
                "schedule_drift_count": st["schedule_drift_flags"],
                "mismatch_count": st["mismatch_flags"],
                "current_open_tickets": st["current_open_tickets"],
                "current_stale_tickets": st["current_stale_tickets"],
            }
        )

    output.sort(key=lambda r: (-r["current_stale_tickets"], -r["stale_ticket_days"], r["technician"]))
    return output
