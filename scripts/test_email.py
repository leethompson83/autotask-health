import argparse
from pathlib import Path
from app.db.session import SessionLocal
from app.services.email_service import (
    build_daily_digest_html,
    build_scorecard_html,
    send_daily_digest,
    send_scorecard_digest,
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Test Autotask Health email digests")
    parser.add_argument("--type", choices=["daily", "scorecard"], default="daily")
    parser.add_argument("--dry-run", action="store_true", help="Write HTML preview instead of sending")
    args = parser.parse_args()

    db = SessionLocal()
    try:
        if args.dry_run:
            out_dir = Path("discovery_output")
            out_dir.mkdir(exist_ok=True)
            if args.type == "daily":
                subject, html = build_daily_digest_html(db)
                out_path = out_dir / "preview_daily_digest.html"
            else:
                subject, html = build_scorecard_html(db, days=30)
                out_path = out_dir / "preview_scorecard.html"
            out_path.write_text(html, encoding="utf-8")
            print(f"Subject: {subject}")
            print(f"Saved HTML preview to: {out_path}")
        else:
            if args.type == "daily":
                send_daily_digest(db)
                print("Daily digest email sent via Microsoft Graph.")
            else:
                send_scorecard_digest(db, days=30)
                print("30-day scorecard email sent via Microsoft Graph.")
    finally:
        db.close()


if __name__ == "__main__":
    main()
