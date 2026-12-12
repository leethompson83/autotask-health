from dataclasses import dataclass
from datetime import datetime, timezone
import re
from rapidfuzz import fuzz
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import ServiceCall, ServiceCallTicket, Ticket, TicketNote, TimeEntry
from app.rules_config import (
    DONE_STATUS_IDS,
    PUBLISH_INTERNAL_TEAM,
    SC_CANCELED_STATUS_IDS,
    STATUS_RULES,
)
from app.services.business_hours import business_days_between, ensure_utc

KEEP_ALIVE_PATTERNS = re.compile(
    r"\b("
    r"left\s+(a\s+)?(voicemail|vm|message|msg)|"
    r"sent\s+(an?\s+)?email|emailed\s+(the\s+)?(user|client|customer)|"
    r"called\s*(,|-)?\s*no\s+answer|no\s+answer\s+on\s+call|"
    r"following\s+up|follow\s*-?\s*up|checking\s+in|touching\s+base|"
    r"any\s+update\??|pinged\s+(the\s+)?(user|client|customer)"
    r")\b",
    re.IGNORECASE,
)

SCHEDULING_NOTE_PATTERNS = re.compile(
    r"\b(scheduled\s+(for|with|on)|booked\s+(for|with|on)|appointment\s+set)\b",
    re.IGNORECASE,
)


@dataclass
class TicketFlag:
    code: str
    severity: str  # WARNING | STALE | CRITICAL
    message: str


@dataclass
class TicketHealthResult:
    ticket_id: int
    is_stale: bool
    stale_biz_days: float
    days_since_progress: float
    flags: list[TicketFlag]


def _clean_text(text: str | None) -> str:
    if not text:
        return ""
    return re.sub(r"\s+", " ", text).strip()


def evaluate_ticket_health(
    db: Session,
    ticket: Ticket,
    holidays: set,
    now_utc: datetime | None = None,
) -> TicketHealthResult:
    now = ensure_utc(now_utc) or datetime.now(timezone.utc)
    if ticket.status_id in DONE_STATUS_IDS:
        return TicketHealthResult(ticket.id, False, 0.0, 0.0, [])

    rule = STATUS_RULES.get(ticket.status_id)
    flags: list[TicketFlag] = []

    notes = db.scalars(
        select(TicketNote)
        .where(TicketNote.ticket_id == ticket.id)
        .order_by(TicketNote.create_date_time.asc())
    ).all()

    time_entries = db.scalars(
        select(TimeEntry)
        .where(TimeEntry.ticket_id == ticket.id)
        .order_by(TimeEntry.date_worked.asc())
    ).all()

    sc_rows = db.scalars(
        select(ServiceCall)
        .join(ServiceCallTicket, ServiceCallTicket.service_call_id == ServiceCall.id)
        .where(
            ServiceCallTicket.ticket_id == ticket.id,
            ServiceCall.is_canceled.is_(False),
            ServiceCall.status_id.not_in(SC_CANCELED_STATUS_IDS),
        )
        .order_by(ServiceCall.end_date_time.asc())
    ).all()

    # 1. Reopened after Complete
    if ticket.reopened_count > 0 and ticket.status_id in {19, 21}:
        flags.append(
            TicketFlag(
                code="REOPENED_AFTER_COMPLETE",
                severity="WARNING",
                message=f"Ticket reopened after completion ({ticket.reopened_count}x).",
            )
        )

    # 2. Qualifying progress timestamp (substantive TimeEntry >= 0.1h or human non-automated Note)
    substantive_te_times = [
        ensure_utc(te.end_date_time or te.start_date_time or te.date_worked)
        for te in time_entries
        if float(te.hours_worked or 0) >= 0.1
    ]
    human_notes = [n for n in notes if not n.is_automated_system]
    human_note_times = [ensure_utc(n.create_date_time) for n in human_notes]

    progress_anchors = [ensure_utc(ticket.create_date)] + substantive_te_times + human_note_times
    last_progress_at = max(dt for dt in progress_anchors if dt is not None)
    days_since_progress = business_days_between(last_progress_at, now, holidays)

    # 3. Schedule Drift vs. Status Stale Thresholds
    is_stale = False
    stale_biz_days = 0.0

    if rule and rule.requires_future_service_call:
        future_scs = [sc for sc in sc_rows if ensure_utc(sc.end_date_time) >= now]
        if not sc_rows:
            is_stale = True
            stale_biz_days = days_since_progress
            flags.append(
                TicketFlag(
                    code="SCHEDULE_DRIFT",
                    severity="STALE",
                    message=f"Status is '{rule.name}' with no active Service Call.",
                )
            )
        elif not future_scs:
            latest_sc_end = max(ensure_utc(sc.end_date_time) for sc in sc_rows)
            drift_days = business_days_between(latest_sc_end, now, holidays)
            if drift_days > (rule.stale_biz_days or 1.0):
                is_stale = True
                stale_biz_days = drift_days
                flags.append(
                    TicketFlag(
                        code="SCHEDULE_DRIFT",
                        severity="STALE",
                        message=f"Latest Service Call ended {drift_days:.1f} business days ago; status still '{rule.name}'.",
                    )
                )
    elif rule:
        if rule.stale_biz_days is not None and days_since_progress > rule.stale_biz_days:
            is_stale = True
            stale_biz_days = round(days_since_progress - rule.stale_biz_days, 2)
            flags.append(
                TicketFlag(
                    code="STALE_STATUS",
                    severity="STALE",
                    message=f"In '{rule.name}' for {days_since_progress:.1f} business days (limit: {rule.stale_biz_days:.1f}).",
                )
            )
        elif rule.warn_biz_days is not None and days_since_progress > rule.warn_biz_days:
            flags.append(
                TicketFlag(
                    code="WARN_AGING",
                    severity="WARNING",
                    message=f"In '{rule.name}' for {days_since_progress:.1f} business days (approaching {rule.stale_biz_days:.1f}-day limit).",
                )
            )

    # 4. Keep-Alive Loop Detection (2+ consecutive 0-hr notes across multiple business days with no >=0.1h work between them)
    if len(human_notes) >= 2:
        last_work_dt = max(substantive_te_times) if substantive_te_times else ensure_utc(ticket.create_date)
        trailing_notes = [
            n for n in human_notes
            if ensure_utc(n.create_date_time) > last_work_dt and n.publish_id != PUBLISH_INTERNAL_TEAM
        ]
        if len(trailing_notes) >= 2:
            span_days = business_days_between(
                trailing_notes[0].create_date_time,
                trailing_notes[-1].create_date_time,
                holidays,
            )
            if span_days >= 0.5:
                texts = [_clean_text(f"{n.title or ''} {n.description or ''}") for n in trailing_notes]
                pattern_hits = sum(1 for t in texts if KEEP_ALIVE_PATTERNS.search(t))
                max_similarity = 0.0
                for idx in range(1, len(texts)):
                    if texts[idx - 1] and texts[idx]:
                        sim = fuzz.token_set_ratio(texts[idx - 1], texts[idx])
                        max_similarity = max(max_similarity, sim)

                if pattern_hits >= 2 or max_similarity >= 65.0:
                    is_stale = True
                    stale_biz_days = max(stale_biz_days, span_days)
                    flags.append(
                        TicketFlag(
                            code="KEEP_ALIVE_LOOP",
                            severity="STALE",
                            message=(
                                f"{len(trailing_notes)} consecutive 0-hour follow-up notes across "
                                f"{span_days:.1f} business days without logged work "
                                f"(similarity {max_similarity:.0f}%)."
                            ),
                        )
                    )

    # 5. Status / Note Mismatch Hygiene Flags
    if human_notes:
        latest_note = human_notes[-1]
        latest_text = _clean_text(f"{latest_note.title or ''} {latest_note.description or ''}")

        if ticket.status_id == 8 and KEEP_ALIVE_PATTERNS.search(latest_text):
            flags.append(
                TicketFlag(
                    code="MISMATCH_WAIT_CUST",
                    severity="WARNING",
                    message="Latest note indicates customer outreach/voicemail, but status is still 'In Progress'.",
                )
            )

        if ticket.status_id not in {10, 24} and SCHEDULING_NOTE_PATTERNS.search(latest_text):
            has_future_sc = any(ensure_utc(sc.end_date_time) >= now for sc in sc_rows)
            if not has_future_sc:
                flags.append(
                    TicketFlag(
                        code="MISMATCH_SCHEDULED",
                        severity="WARNING",
                        message="Latest note mentions scheduling work, but status is not 'Scheduled' or lacks a future Service Call.",
                    )
                )

    return TicketHealthResult(
        ticket_id=ticket.id,
        is_stale=is_stale,
        stale_biz_days=stale_biz_days,
        days_since_progress=days_since_progress,
        flags=flags,
    )
