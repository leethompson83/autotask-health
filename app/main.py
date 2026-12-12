import csv
import io
from typing import Any
from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import AutotaskPicklist, Company, Resource
from app.db.session import SessionLocal
from app.services.metrics_service import (
    get_action_queue,
    get_department_scorecard,
    get_technician_scorecard,
    get_ticket_timeline,
)

app = FastAPI(title="Autotask Ticket Health & Metrics API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@app.get("/api/health")
def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/filters")
def list_filter_options(db: Session = Depends(get_db)) -> dict[str, Any]:
    queues = db.scalars(
        select(AutotaskPicklist).where(
            AutotaskPicklist.entity_name == "Tickets",
            AutotaskPicklist.field_name == "queueID",
            AutotaskPicklist.is_active.is_(True),
        )
    ).all()
    statuses = db.scalars(
        select(AutotaskPicklist).where(
            AutotaskPicklist.entity_name == "Tickets",
            AutotaskPicklist.field_name == "status",
            AutotaskPicklist.is_active.is_(True),
        )
    ).all()
    resources = db.scalars(
        select(Resource).where(Resource.is_active.is_(True), Resource.is_system_account.is_(False))
    ).all()
    companies = db.scalars(
        select(Company).where(Company.is_active.is_(True)).order_by(Company.company_name.asc())
    ).all()

    return {
        "queues": [{"id": q.value_id, "label": q.label} for q in queues],
        "statuses": [{"id": s.value_id, "label": s.label, "bucket": s.status_bucket} for s in statuses],
        "resources": [
            {"id": r.id, "name": f"{r.first_name or ''} {r.last_name or ''}".strip()}
            for r in resources
        ],
        "companies": [{"id": c.id, "name": c.company_name} for c in companies],
        "flag_codes": [
            "STALE_STATUS",
            "KEEP_ALIVE_LOOP",
            "SCHEDULE_DRIFT",
            "MISMATCH_WAIT_CUST",
            "MISMATCH_SCHEDULED",
            "REOPENED_AFTER_COMPLETE",
            "WARN_AGING",
        ],
    }


@app.get("/api/action-queue")
def action_queue(
    flag_code: str | None = Query(default=None),
    resource_id: int | None = Query(default=None),
    queue_id: int | None = Query(default=None),
    status_id: int | None = Query(default=None),
    company_id: int | None = Query(default=None),
    only_flagged: bool = Query(default=True),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    return get_action_queue(
        db=db,
        flag_code=flag_code,
        resource_id=resource_id,
        queue_id=queue_id,
        status_id=status_id,
        company_id=company_id,
        only_flagged=only_flagged,
    )


@app.get("/api/tickets/{ticket_id}/timeline")
def ticket_timeline(ticket_id: int, db: Session = Depends(get_db)) -> dict[str, Any]:
    data = get_ticket_timeline(db, ticket_id)
    if not data:
        raise HTTPException(status_code=404, detail="Ticket not found")
    return data


@app.get("/api/scorecards/department")
def department_scorecard(
    days: int = Query(default=30, ge=1, le=365),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    return get_department_scorecard(db, days=days)


@app.get("/api/scorecards/technicians")
def technician_scorecard(
    days: int = Query(default=30, ge=1, le=365),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    return get_technician_scorecard(db, days=days)


@app.get("/api/export/technicians.csv")
def export_technicians_csv(
    days: int = Query(default=30, ge=1, le=365),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    rows = get_technician_scorecard(db, days=days)
    buf = io.StringIO()
    if rows:
        writer = csv.DictWriter(buf, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename=technician_scorecard_{days}d.csv"},
    )


@app.get("/api/export/action-queue.csv")
def export_action_queue_csv(
    db: Session = Depends(get_db),
) -> StreamingResponse:
    rows = get_action_queue(db, only_flagged=True)
    flat_rows = [
        {
            "ticket_number": r["ticket_number"],
            "title": r["title"],
            "company": r["company"],
            "queue": r["queue"],
            "status": r["status"],
            "owner": r["owner"],
            "is_stale": r["is_stale"],
            "stale_biz_days": r["stale_biz_days"],
            "days_since_progress": r["days_since_progress"],
            "flags": "; ".join(f"{f['code']}: {f['message']}" for f in r["flags"]),
        }
        for r in rows
    ]
    buf = io.StringIO()
    if flat_rows:
        writer = csv.DictWriter(buf, fieldnames=list(flat_rows[0].keys()))
        writer.writeheader()
        writer.writerows(flat_rows)
    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=daily_action_queue.csv"},
    )
