from datetime import datetime, timedelta, timezone
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.autotask_client import AutotaskClient
from app.config import settings
from app.db.models import (
    AutotaskPicklist,
    Company,
    CompanyHoliday,
    Resource,
    ServiceCall,
    ServiceCallTicket,
    SyncState,
    Ticket,
    TicketNote,
    TicketSecondaryResource,
    TicketStateHistory,
    TimeEntry,
)
from app.rules_config import (
    DONE_STATUS_IDS,
    PUBLISH_INTERNAL_TEAM,
    REOPEN_STATUS_IDS,
    SC_CANCELED_STATUS_IDS,
    STATUS_RULES,
    SYSTEM_RESOURCE_IDS,
    is_automated_note,
)
from app.services.business_hours import business_minutes_between, ensure_utc


def parse_at_dt(val: str | None) -> datetime | None:
    if not val:
        return None
    dt = datetime.fromisoformat(val.replace("Z", "+00:00"))
    return ensure_utc(dt)


def get_holidays(db: Session) -> set:
    return {h.holiday_date for h in db.scalars(select(CompanyHoliday)).all()}


def sync_reference_data(db: Session, client: AutotaskClient) -> set[int]:
    """Sync picklists, resources, and companies. Returns excluded queue IDs."""
    # 1. Picklists
    picklist_targets = [
        ("Tickets", "status"),
        ("Tickets", "queueID"),
        ("Tickets", "priority"),
        ("Tickets", "source"),
        ("TicketNotes", "noteType"),
        ("TicketNotes", "publish"),
        ("ServiceCalls", "status"),
    ]
    excluded_queue_ids: set[int] = set()

    for entity_name, field_name in picklist_targets:
        fields = client.get_entity_fields(entity_name)
        for f in fields:
            if f.get("name") != field_name:
                continue
            for pv in f.get("picklistValues", []):
                val_id = int(pv["value"])
                label = pv["label"]
                bucket = STATUS_RULES[val_id].bucket if (entity_name == "Tickets" and field_name == "status" and val_id in STATUS_RULES) else None
                if entity_name == "Tickets" and field_name == "queueID":
                    if label.strip().lower() in settings.excluded_queue_list:
                        excluded_queue_ids.add(val_id)

                stmt = pg_insert(AutotaskPicklist).values(
                    entity_name=entity_name,
                    field_name=field_name,
                    value_id=val_id,
                    label=label,
                    is_active=pv.get("isActive", True),
                    status_bucket=bucket,
                ).on_conflict_do_update(
                    constraint="uq_picklist_val",
                    set_={
                        "label": label,
                        "is_active": pv.get("isActive", True),
                        "status_bucket": bucket,
                    },
                )
                db.execute(stmt)

    # 2. Resources
    resources = client.query("Resources", [{"op": "exist", "field": "id"}])
    for r in resources:
        rid = r["id"]
        stmt = pg_insert(Resource).values(
            id=rid,
            first_name=r.get("firstName"),
            last_name=r.get("lastName"),
            email=r.get("email"),
            is_active=r.get("isActive", True),
            is_system_account=rid in SYSTEM_RESOURCE_IDS,
        ).on_conflict_do_update(
            index_elements=["id"],
            set_={
                "first_name": r.get("firstName"),
                "last_name": r.get("lastName"),
                "email": r.get("email"),
                "is_active": r.get("isActive", True),
                "is_system_account": rid in SYSTEM_RESOURCE_IDS,
            },
        )
        db.execute(stmt)

    # 3. Companies (all active/recent)
    companies = client.query("Companies", [{"op": "exist", "field": "id"}])
    for c in companies:
        stmt = pg_insert(Company).values(
            id=c["id"],
            company_name=c.get("companyName") or f"Company {c['id']}",
            is_active=c.get("isActive", True),
        ).on_conflict_do_update(
            index_elements=["id"],
            set_={
                "company_name": c.get("companyName") or f"Company {c['id']}",
                "is_active": c.get("isActive", True),
            },
        )
        db.execute(stmt)

    db.commit()
    return excluded_queue_ids


def compute_first_response(db: Session, ticket: Ticket, holidays: set) -> None:
    """
    Qualifying First Response = earliest outbound customer-facing Note
    (human creator, non-automated, publish != Internal Project Team)
    OR earliest human TimeEntry (>0 hours).
    """
    notes = db.scalars(
        select(TicketNote)
        .where(TicketNote.ticket_id == ticket.id)
        .order_by(TicketNote.create_date_time.asc())
    ).all()

    qualifying_note: TicketNote | None = None
    for n in notes:
        if n.is_automated_system:
            continue
        if n.publish_id == PUBLISH_INTERNAL_TEAM:
            continue
        qualifying_note = n
        break

    first_te = db.scalars(
        select(TimeEntry)
        .where(
            TimeEntry.ticket_id == ticket.id,
            TimeEntry.hours_worked > 0,
            TimeEntry.resource_id.is_not(None),
        )
        .order_by(TimeEntry.date_worked.asc())
    ).first()

    candidates: list[tuple[datetime, int | None]] = []
    if qualifying_note:
        candidates.append((qualifying_note.create_date_time, qualifying_note.creator_resource_id))
    if first_te:
        te_dt = first_te.start_date_time or first_te.date_worked
        if first_te.resource_id not in SYSTEM_RESOURCE_IDS:
            candidates.append((te_dt, first_te.resource_id))

    if not candidates:
        return

    resp_dt, resp_res_id = min(candidates, key=lambda x: x[0])
    ticket.computed_first_response_at = resp_dt
    ticket.first_response_resource_id = resp_res_id
    ticket.first_response_biz_minutes = business_minutes_between(ticket.create_date, resp_dt, holidays)


def update_ticket_state_history(
    db: Session,
    ticket_id: int,
    new_status_id: int,
    new_resource_id: int | None,
    observed_at: datetime,
    holidays: set,
    ticket_row: Ticket,
) -> None:
    open_interval = db.scalars(
        select(TicketStateHistory)
        .where(TicketStateHistory.ticket_id == ticket_id, TicketStateHistory.ended_at.is_(None))
        .order_by(TicketStateHistory.started_at.desc())
    ).first()

    if open_interval is None:
        # Initial observation: anchor start at ticket.create_date if this is a brand new record
        db.add(
            TicketStateHistory(
                ticket_id=ticket_id,
                status_id=new_status_id,
                assigned_resource_id=new_resource_id,
                started_at=ticket_row.create_date,
                ended_at=None,
            )
        )
        return

    if (
        open_interval.status_id == new_status_id
        and open_interval.assigned_resource_id == new_resource_id
    ):
        return  # No change

    # Track reopening if transitioning from DONE -> Customer Note Added / Reopened
    if open_interval.status_id in DONE_STATUS_IDS and new_status_id in REOPEN_STATUS_IDS:
        ticket_row.reopened_count += 1

    # Close prior interval
    open_interval.ended_at = observed_at
    open_interval.business_minutes = business_minutes_between(
        open_interval.started_at, observed_at, holidays
    )

    # Open new interval
    db.add(
        TicketStateHistory(
            ticket_id=ticket_id,
            status_id=new_status_id,
            assigned_resource_id=new_resource_id,
            started_at=observed_at,
            ended_at=None,
        )
    )


def sync_tickets_incremental(db: Session, client: AutotaskClient, lookback_days: int = 90) -> int:
    """
    Syncs modified tickets since last sync (or last `lookback_days` on first run),
    plus all currently open tickets so stale/service-call tracking stays fresh.
    """
    now_utc = datetime.now(timezone.utc)
    holidays = get_holidays(db)
    excluded_queue_ids = sync_reference_data(db, client)

    sync_row = db.get(SyncState, "tickets_last_sync")
    if sync_row:
        # Overlap by 10 minutes defensively for API clock skew
        since_dt = sync_row.last_synced_at - timedelta(minutes=10)
    else:
        since_dt = now_utc - timedelta(days=lookback_days)

    since_iso = since_dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    raw_tickets = client.query(
        "Tickets",
        [{"op": "gte", "field": "lastActivityDate", "value": since_iso}],
    )

    # On initial backfill, also include any older still-open tickets (status not Complete / Closed-Incomplete)
    if sync_row is None:
        open_tickets = client.query(
            "Tickets",
            [{"op": "notIn", "field": "status", "value": list(DONE_STATUS_IDS)}],
        )
        by_id = {t["id"]: t for t in raw_tickets}
        for ot in open_tickets:
            by_id[ot["id"]] = ot
        raw_tickets = list(by_id.values())

    tickets_to_process = [
        t for t in raw_tickets if t.get("queueID") not in excluded_queue_ids
    ]

    if not tickets_to_process:
        db.merge(SyncState(key="tickets_last_sync", last_synced_at=now_utc))
        db.commit()
        return 0

    ticket_ids = [t["id"] for t in tickets_to_process]

    # Batch-fetch child entities
    raw_notes = client.query_in_chunks("TicketNotes", "ticketID", ticket_ids)
    raw_time_entries = client.query_in_chunks("TimeEntries", "ticketID", ticket_ids)
    raw_sc_links = client.query_in_chunks("ServiceCallTickets", "ticketID", ticket_ids)

    sc_ids = [link["serviceCallID"] for link in raw_sc_links if link.get("serviceCallID")]
    raw_service_calls = (
        client.query_in_chunks("ServiceCalls", "id", sc_ids) if sc_ids else []
    )

    # Optional secondary resources
    raw_sec_res: list[dict] = []
    try:
        raw_sec_res = client.query_in_chunks("TicketSecondaryResources", "ticketID", ticket_ids)
    except Exception:
        raw_sec_res = []

    # Upsert Tickets & update state history
    for t in tickets_to_process:
        tid = t["id"]
        create_dt = parse_at_dt(t.get("createDate")) or now_utc
        stmt = pg_insert(Ticket).values(
            id=tid,
            ticket_number=t.get("ticketNumber") or str(tid),
            title=(t.get("title") or "")[:500],
            company_id=t.get("companyID"),
            queue_id=t.get("queueID"),
            status_id=t["status"],
            priority_id=t.get("priority"),
            source_id=t.get("source"),
            assigned_resource_id=t.get("assignedResourceID"),
            create_date=create_dt,
            completed_date=parse_at_dt(t.get("completedDate")),
            last_activity_date=parse_at_dt(t.get("lastActivityDate")),
            first_response_date_at=parse_at_dt(t.get("firstResponseDateTime")),
            due_date_time=parse_at_dt(t.get("dueDateTime")),
            updated_locally_at=now_utc,
        ).on_conflict_do_update(
            index_elements=["id"],
            set_={
                "ticket_number": t.get("ticketNumber") or str(tid),
                "title": (t.get("title") or "")[:500],
                "company_id": t.get("companyID"),
                "queue_id": t.get("queueID"),
                "status_id": t["status"],
                "priority_id": t.get("priority"),
                "source_id": t.get("source"),
                "assigned_resource_id": t.get("assignedResourceID"),
                "completed_date": parse_at_dt(t.get("completedDate")),
                "last_activity_date": parse_at_dt(t.get("lastActivityDate")),
                "first_response_date_at": parse_at_dt(t.get("firstResponseDateTime")),
                "due_date_time": parse_at_dt(t.get("dueDateTime")),
                "updated_locally_at": now_utc,
            },
        )
        db.execute(stmt)
        db.flush()

        ticket_row = db.get(Ticket, tid)
        update_ticket_state_history(
            db=db,
            ticket_id=tid,
            new_status_id=t["status"],
            new_resource_id=t.get("assignedResourceID"),
            observed_at=now_utc,
            holidays=holidays,
            ticket_row=ticket_row,
        )

    # Upsert TicketNotes
    for n in raw_notes:
        auto = is_automated_note(
            creator_resource_id=n.get("creatorResourceID"),
            note_type_id=n.get("noteType"),
            title=n.get("title"),
        )
        stmt = pg_insert(TicketNote).values(
            id=n["id"],
            ticket_id=n["ticketID"],
            creator_resource_id=n.get("creatorResourceID"),
            note_type_id=n.get("noteType"),
            publish_id=n.get("publish"),
            title=(n.get("title") or "")[:500] if n.get("title") else None,
            description=n.get("description"),
            create_date_time=parse_at_dt(n.get("createDateTime")) or now_utc,
            is_automated_system=auto,
        ).on_conflict_do_update(
            index_elements=["id"],
            set_={
                "note_type_id": n.get("noteType"),
                "publish_id": n.get("publish"),
                "title": (n.get("title") or "")[:500] if n.get("title") else None,
                "description": n.get("description"),
                "is_automated_system": auto,
            },
        )
        db.execute(stmt)

    # Upsert TimeEntries
    for te in raw_time_entries:
        stmt = pg_insert(TimeEntry).values(
            id=te["id"],
            ticket_id=te["ticketID"],
            resource_id=te.get("resourceID"),
            date_worked=parse_at_dt(te.get("dateWorked")) or now_utc,
            start_date_time=parse_at_dt(te.get("startDateTime")),
            end_date_time=parse_at_dt(te.get("endDateTime")),
            hours_worked=float(te.get("hoursWorked") or 0),
            summary_notes=te.get("summaryNotes"),
            internal_notes=te.get("internalNotes"),
            is_non_billable=bool(te.get("isNonBillable", False)),
        ).on_conflict_do_update(
            index_elements=["id"],
            set_={
                "resource_id": te.get("resourceID"),
                "hours_worked": float(te.get("hoursWorked") or 0),
                "summary_notes": te.get("summaryNotes"),
                "internal_notes": te.get("internalNotes"),
                "is_non_billable": bool(te.get("isNonBillable", False)),
            },
        )
        db.execute(stmt)

    # Upsert ServiceCalls & Links (delete missing links for synced tickets so deleted SCs disappear)
    for sc in raw_service_calls:
        sc_status = sc.get("status")
        stmt = pg_insert(ServiceCall).values(
            id=sc["id"],
            status_id=sc_status,
            start_date_time=parse_at_dt(sc.get("startDateTime")) or now_utc,
            end_date_time=parse_at_dt(sc.get("endDateTime")) or now_utc,
            is_complete=bool(sc.get("isComplete", 0)),
            is_canceled=sc_status in SC_CANCELED_STATUS_IDS,
            description=sc.get("description"),
        ).on_conflict_do_update(
            index_elements=["id"],
            set_={
                "status_id": sc_status,
                "start_date_time": parse_at_dt(sc.get("startDateTime")) or now_utc,
                "end_date_time": parse_at_dt(sc.get("endDateTime")) or now_utc,
                "is_complete": bool(sc.get("isComplete", 0)),
                "is_canceled": sc_status in SC_CANCELED_STATUS_IDS,
                "description": sc.get("description"),
            },
        )
        db.execute(stmt)

    # Refresh ServiceCallTicket links for synced tickets (handles deleted/moved Service Calls)
    db.query(ServiceCallTicket).filter(ServiceCallTicket.ticket_id.in_(ticket_ids)).delete(
        synchronize_session=False
    )
    for link in raw_sc_links:
        if link.get("serviceCallID") and link.get("ticketID"):
            db.execute(
                pg_insert(ServiceCallTicket)
                .values(
                    id=link["id"],
                    service_call_id=link["serviceCallID"],
                    ticket_id=link["ticketID"],
                )
                .on_conflict_do_nothing()
            )

    # Refresh Secondary Resources
    if raw_sec_res:
        db.query(TicketSecondaryResource).filter(
            TicketSecondaryResource.ticket_id.in_(ticket_ids)
        ).delete(synchronize_session=False)
        for sr in raw_sec_res:
            if sr.get("ticketID") and sr.get("resourceID"):
                db.execute(
                    pg_insert(TicketSecondaryResource)
                    .values(ticket_id=sr["ticketID"], resource_id=sr["resourceID"])
                    .on_conflict_do_nothing()
                )

    db.flush()

    # Recompute First Response for synced tickets
    for tid in ticket_ids:
        t_row = db.get(Ticket, tid)
        if t_row:
            compute_first_response(db, t_row, holidays)

    db.merge(SyncState(key="tickets_last_sync", last_synced_at=now_utc))
    db.commit()
    return len(tickets_to_process)
