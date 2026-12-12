import logging
from zoneinfo import ZoneInfo
from apscheduler.schedulers.blocking import BlockingScheduler
from apscheduler.triggers.cron import CronTrigger

from app.autotask_client import AutotaskClient
from app.config import settings
from app.db.session import SessionLocal
from app.services.email_service import send_daily_digest, send_scorecard_digest
from app.services.snapshot_service import take_daily_snapshot
from app.services.sync_service import sync_tickets_incremental

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
log = logging.getLogger("autotask_worker")
CHICAGO_TZ = ZoneInfo("America/Chicago")


def run_sync_job() -> None:
    db = SessionLocal()
    client = AutotaskClient(
        integration_code=settings.autotask_api_integration_code,
        username=settings.autotask_username,
        secret=settings.autotask_secret,
    )
    try:
        updated = sync_tickets_incremental(db, client)
        log.info("Incremental sync complete: %d tickets processed.", updated)
    except Exception:
        log.exception("Incremental sync failed")
    finally:
        client.close()
        db.close()


def run_snapshot_job() -> None:
    db = SessionLocal()
    try:
        count = take_daily_snapshot(db)
        log.info("Daily closeout snapshot captured for %d open tickets.", count)
    except Exception:
        log.exception("Daily snapshot failed")
    finally:
        db.close()


def run_daily_digest_job() -> None:
    run_sync_job()
    db = SessionLocal()
    try:
        send_daily_digest(db)
        log.info("Daily digest email sent.")
    except Exception:
        log.exception("Daily digest email failed")
    finally:
        db.close()


def run_scorecard_digest_job() -> None:
    db = SessionLocal()
    try:
        send_scorecard_digest(db, days=30)
        log.info("30-day scorecard email sent.")
    except Exception:
        log.exception("Scorecard email failed")
    finally:
        db.close()


if __name__ == "__main__":
    scheduler = BlockingScheduler(timezone=CHICAGO_TZ)

    # Incremental sync every 20 mins during business hours (Mon-Fri 7:30 AM - 5:30 PM CT)
    scheduler.add_job(
        run_sync_job,
        CronTrigger(day_of_week="mon-fri", hour="7-17", minute="*/20", timezone=CHICAGO_TZ),
        id="incremental_sync",
        max_instances=1,
    )

    # Nightly closeout snapshot Mon-Fri at 5:15 PM CT
    scheduler.add_job(
        run_snapshot_job,
        CronTrigger(day_of_week="mon-fri", hour=17, minute=15, timezone=CHICAGO_TZ),
        id="daily_snapshot",
        max_instances=1,
    )

    # Daily Action Digest Mon-Fri at 7:45 AM CT
    scheduler.add_job(
        run_daily_digest_job,
        CronTrigger(day_of_week="mon-fri", hour=7, minute=45, timezone=CHICAGO_TZ),
        id="daily_digest_email",
        max_instances=1,
    )

    # Weekly Scorecard every Monday at 8:00 AM CT
    scheduler.add_job(
        run_scorecard_digest_job,
        CronTrigger(day_of_week="mon", hour=8, minute=0, timezone=CHICAGO_TZ),
        id="weekly_scorecard_email",
        max_instances=1,
    )

    # Monthly Scorecard on the 1st of each month at 8:05 AM CT
    scheduler.add_job(
        run_scorecard_digest_job,
        CronTrigger(day=1, hour=8, minute=5, timezone=CHICAGO_TZ),
        id="monthly_scorecard_email",
        max_instances=1,
    )

    log.info("Starting Autotask Health background worker...")
    scheduler.start()
