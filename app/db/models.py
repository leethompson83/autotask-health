from datetime import date, datetime
from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


# --- Reference / Lookup Tables ---

class AutotaskPicklist(Base):
    __tablename__ = "autotask_picklists"
    __table_args__ = (
        UniqueConstraint("entity_name", "field_name", "value_id", name="uq_picklist_val"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    entity_name: Mapped[str] = mapped_column(String(64), nullable=False)
    field_name: Mapped[str] = mapped_column(String(64), nullable=False)
    value_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # Custom mapping for statuses: ON_US, EXTERNAL_WAIT, DONE
    status_bucket: Mapped[str | None] = mapped_column(String(32), nullable=True)


class Resource(Base):
    __tablename__ = "resources"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    first_name: Mapped[str | None] = mapped_column(String(100))
    last_name: Mapped[str | None] = mapped_column(String(100))
    email: Mapped[str | None] = mapped_column(String(255))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_system_account: Mapped[bool] = mapped_column(Boolean, default=False)
    role_tag: Mapped[str | None] = mapped_column(String(50))  # engineer, coordinator, sales, system


class Company(Base):
    __tablename__ = "companies"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    company_name: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


class CompanyHoliday(Base):
    __tablename__ = "company_holidays"

    holiday_date: Mapped[date] = mapped_column(Date, primary_key=True)
    description: Mapped[str] = mapped_column(String(255), nullable=False)


# --- Core Autotask Entities ---

class Ticket(Base):
    __tablename__ = "tickets"
    __table_args__ = (
        Index("ix_tickets_status_queue", "status_id", "queue_id"),
        Index("ix_tickets_assigned_resource", "assigned_resource_id"),
        Index("ix_tickets_last_activity", "last_activity_date"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    ticket_number: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    title: Mapped[str] = mapped_column(String(500), nullable=False)
    company_id: Mapped[int | None] = mapped_column(BigInteger)
    queue_id: Mapped[int | None] = mapped_column(BigInteger)
    status_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    priority_id: Mapped[int | None] = mapped_column(BigInteger)
    source_id: Mapped[int | None] = mapped_column(BigInteger)
    assigned_resource_id: Mapped[int | None] = mapped_column(BigInteger)
    create_date: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_activity_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    first_response_date_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    due_date_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Computed lifecycle fields
    computed_first_response_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    first_response_resource_id: Mapped[int | None] = mapped_column(BigInteger)
    first_response_biz_minutes: Mapped[int | None] = mapped_column(Integer)
    reopened_count: Mapped[int] = mapped_column(Integer, default=0)
    updated_locally_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class TicketSecondaryResource(Base):
    __tablename__ = "ticket_secondary_resources"
    __table_args__ = (
        UniqueConstraint("ticket_id", "resource_id", name="uq_ticket_sec_resource"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    ticket_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("tickets.id", ondelete="CASCADE"))
    resource_id: Mapped[int] = mapped_column(BigInteger, nullable=False)


class TicketNote(Base):
    __tablename__ = "ticket_notes"
    __table_args__ = (Index("ix_ticket_notes_ticket_created", "ticket_id", "create_date_time"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    ticket_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("tickets.id", ondelete="CASCADE"))
    creator_resource_id: Mapped[int | None] = mapped_column(BigInteger)
    note_type_id: Mapped[int | None] = mapped_column(BigInteger)
    publish_id: Mapped[int | None] = mapped_column(BigInteger)
    title: Mapped[str | None] = mapped_column(String(500))
    description: Mapped[str | None] = mapped_column(Text)
    create_date_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    is_automated_system: Mapped[bool] = mapped_column(Boolean, default=False)


class TimeEntry(Base):
    __tablename__ = "time_entries"
    __table_args__ = (Index("ix_time_entries_ticket_worked", "ticket_id", "date_worked"),)

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    ticket_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("tickets.id", ondelete="CASCADE"))
    resource_id: Mapped[int | None] = mapped_column(BigInteger)
    date_worked: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    start_date_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    end_date_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    hours_worked: Mapped[float] = mapped_column(Numeric(8, 2), default=0)
    summary_notes: Mapped[str | None] = mapped_column(Text)
    internal_notes: Mapped[str | None] = mapped_column(Text)
    is_non_billable: Mapped[bool] = mapped_column(Boolean, default=False)


class ServiceCall(Base):
    __tablename__ = "service_calls"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    status_id: Mapped[int | None] = mapped_column(BigInteger)
    start_date_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    end_date_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    is_complete: Mapped[bool] = mapped_column(Boolean, default=False)
    is_canceled: Mapped[bool] = mapped_column(Boolean, default=False)
    description: Mapped[str | None] = mapped_column(Text)


class ServiceCallTicket(Base):
    __tablename__ = "service_call_tickets"
    __table_args__ = (
        UniqueConstraint("service_call_id", "ticket_id", name="uq_sc_ticket"),
        Index("ix_sc_tickets_ticket", "ticket_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    service_call_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("service_calls.id", ondelete="CASCADE")
    )
    ticket_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("tickets.id", ondelete="CASCADE"))


# --- Historical Ownership, Snapshots & Flags ---

class TicketStateHistory(Base):
    """Tracks every (status, primary_resource) interval for fair technician attribution."""
    __tablename__ = "ticket_state_history"
    __table_args__ = (
        Index("ix_state_hist_ticket_open", "ticket_id", "ended_at"),
        Index("ix_state_hist_resource", "assigned_resource_id", "started_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    ticket_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("tickets.id", ondelete="CASCADE"))
    status_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    assigned_resource_id: Mapped[int | None] = mapped_column(BigInteger)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    business_minutes: Mapped[int | None] = mapped_column(Integer)


class DailyTicketSnapshot(Base):
    """Immutable nightly snapshot at 5:15 PM CT for 30/90-day technician scorecards."""
    __tablename__ = "daily_ticket_snapshots"
    __table_args__ = (
        UniqueConstraint("snapshot_date", "ticket_id", name="uq_snapshot_date_ticket"),
        Index("ix_snapshots_resource_date", "assigned_resource_id", "snapshot_date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    snapshot_date: Mapped[date] = mapped_column(Date, nullable=False)
    ticket_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("tickets.id", ondelete="CASCADE"))
    status_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    queue_id: Mapped[int | None] = mapped_column(BigInteger)
    assigned_resource_id: Mapped[int | None] = mapped_column(BigInteger)
    is_stale: Mapped[bool] = mapped_column(Boolean, default=False)
    stale_biz_days: Mapped[float] = mapped_column(Numeric(6, 2), default=0)
    flags: Mapped[list] = mapped_column(JSONB, default=list)


class SyncState(Base):
    __tablename__ = "sync_state"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    last_synced_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
