from app.db.session import SessionLocal
from app.services.metrics_service import get_action_queue, get_department_scorecard
from app.services.snapshot_service import take_daily_snapshot


def main() -> None:
    db = SessionLocal()
    try:
        snapped = take_daily_snapshot(db)
        flagged = get_action_queue(db, only_flagged=True)
        dept = get_department_scorecard(db, days=30)

        print(f"Snapshot updated for {snapped} open tickets.")
        print(
            f"30-Day Dept Summary -> Created: {dept['creation_count']} | "
            f"Avg FR: {dept['first_response']['avg_biz_hrs']} biz hrs | "
            f"Avg Completion: {dept['completion']['avg_biz_hrs']} biz hrs | "
            f"Open Stale Rate: {dept['current_open_health']['stale_rate_pct']}%"
        )
        print(f"\n=== Flagged Open Tickets ({len(flagged)}) ===")
        for r in flagged[:25]:
            print(
                f"\n[{r['ticket_number']}] ({r['status']}) Owner: {r['owner']} | "
                f"{r['company']} | {r['title'][:55]}"
            )
            for f in r["flags"]:
                print(f"  - [{f['severity']}] {f['code']}: {f['message']}")
    finally:
        db.close()


if __name__ == "__main__":
    main()
