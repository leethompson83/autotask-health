from app.autotask_client import AutotaskClient
from app.config import settings
from app.db.session import SessionLocal
from app.services.snapshot_service import take_daily_snapshot
from app.services.sync_service import sync_tickets_incremental


def main() -> None:
    db = SessionLocal()
    client = AutotaskClient(
        settings.autotask_api_integration_code,
        settings.autotask_username,
        settings.autotask_secret,
    )
    try:
        count = sync_tickets_incremental(db, client, lookback_days=90)
        snap_count = take_daily_snapshot(db)
        print(f"Synced {count} tickets (90-day backfill + open tickets).")
        print(f"Captured initial snapshot for {snap_count} open tickets.")
    finally:
        client.close()
        db.close()


if __name__ == "__main__":
    main()
