from collections import defaultdict
from datetime import datetime
from zoneinfo import ZoneInfo
import httpx
from sqlalchemy.orm import Session

from app.config import settings
from app.services.metrics_service import (
    get_action_queue,
    get_department_scorecard,
    get_technician_scorecard,
)

CHICAGO_TZ = ZoneInfo("America/Chicago")


def _get_graph_token() -> str:
    if not (settings.graph_tenant_id and settings.graph_client_id and settings.graph_client_secret):
        raise RuntimeError("Microsoft Graph credentials are not configured in .env")

    token_url = f"https://login.microsoftonline.com/{settings.graph_tenant_id}/oauth2/v2.0/token"
    resp = httpx.post(
        token_url,
        data={
            "client_id": settings.graph_client_id,
            "client_secret": settings.graph_client_secret,
            "scope": "https://graph.microsoft.com/.default",
            "grant_type": "client_credentials",
        },
        timeout=20.0,
    )
    resp.raise_for_status()
    return resp.json()["access_token"]


def send_graph_email(subject: str, html_body: str, recipients: list[str]) -> None:
    if not recipients:
        return
    if not settings.graph_sender_email:
        raise RuntimeError("GRAPH_SENDER_EMAIL is not configured in .env")

    token = _get_graph_token()
    url = f"https://graph.microsoft.com/v1.0/users/{settings.graph_sender_email}/sendMail"
    payload = {
        "message": {
            "subject": subject,
            "body": {"contentType": "HTML", "content": html_body},
            "toRecipients": [{"emailAddress": {"address": addr}} for addr in recipients],
        },
        "saveToSentItems": "false",
    }
    resp = httpx.post(
        url,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json=payload,
        timeout=20.0,
    )
    resp.raise_for_status()


def build_daily_digest_html(db: Session) -> tuple[str, str]:
    now_ct = datetime.now(CHICAGO_TZ)
    flagged = get_action_queue(db, only_flagged=True)
    dept = get_department_scorecard(db, days=30)

    by_owner: dict[str, list[dict]] = defaultdict(list)
    for item in flagged:
        by_owner[item["owner"]].append(item)

    stale_total = sum(1 for x in flagged if x["is_stale"])
    subject = f"Autotask Daily Action Digest ({now_ct.strftime('%b %d')}): {stale_total} Stale / {len(flagged)} Flagged"

    sections: list[str] = []
    for owner, items in sorted(by_owner.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        rows_html = "".join(
            f"""
            <tr>
              <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-weight:600;">
                <a href="{settings.dashboard_base_url}/?ticket={it['ticket_id']}" style="color:#2563eb;text-decoration:none;">
                  {it['ticket_number']}
                </a>
              </td>
              <td style="padding:8px;border-bottom:1px solid #e2e8f0;">{it['company']}</td>
              <td style="padding:8px;border-bottom:11px solid #e2e8f0;">{it['title'][:55]}</td>
              <td style="padding:8px;border-bottom:11px solid #e2e8f0;">{it['status']}</td>
              <td style="padding:8px;border-bottom:1px solid #e2e8f0;">
                {''.join(f'<span style="display:inline-block;background:#fee2e2;color:#991b1b;padding:2px 6px;border-radius:4px;font-size:11px;margin-right:4px;">{f["code"]}</span>' for f in it['flags'])}
                <div style="font-size:12px;color:#475569;margin-top:3px;">{it['flags'][0]['Message'] if 'Message' in it['flags'][0] else it['flags'][0]['message']}</div>
              </td>
            </tr>
            """
            for it in items
        )
        sections.append(
            f"""
            <h3 style="margin:20px 0 8px;color:#0f172a;font-size:15px;">{owner} ({len(items)})</h3>
            <table style="width:100%;border-collapse:collapse;font-size:13px;">
              <thead>
                <tr style="background:#f8fafc;text-align:left;color:#475569;">
                  <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Ticket</th>
                  <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Company</th>
                  <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Summary</th>
                  <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Status</th>
                  <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Action Needed</th>
                </tr>
              </thead>
              <tbody>{rows_html}</tbody>
            </table>
            """
        )

    html = f"""
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:900px;margin:0 auto;color:#1e293b;">
      <h2 style="margin-bottom:4px;color:#0f172a;">Autotask Daily Action Digest</h2>
      <p style="margin-top:0;color:#64748b;font-size:13px;">
        {now_ct.strftime('%A, %B %d, %Y %I:%M %p CT') } &bull;
        Open Tickets: <strong>{dept['current_open_health']['Open_count'] if 'Open_count' in dept['current_open_health'] else dept['current_open_health']['open_count']}</strong> &bull;
        Stale Rate: <strong>{dept['current_open_health']['stale_rate_pct']}%</strong> &bull;
        <a href="{settings.dashboard_base_url}" style="color:#2563eb;">Open Full Dashboard</a>
      </p>
      {''.join(sections) if sections else '<p style="padding:16px;background:#f0fdf4;color:#166534;border-radius:6px;">No open tickets are currently violating stale or hygiene thresholds.</p>' }
    </div>
    """
    return subject, html


def build_scorecard_html(db: Session, days: int = 30) -> tuple[str, str]:
    now_ct = datetime.now(CHICAGO_TZ)
    dept = get_department_scorecard(db, days=days)
    techs = get_technician_scorecard(db, days=days)

    subject = f"Autotask {days}-Day Service Health & Technician Scorecard ({now_ct.strftime('%b %d, %Y')})"

    tech_rows = "".join(
        f"""
        <tr>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-weight:600;">{t['technician']}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">{t['fr_count']}</td>
          <td style="padding:8px;border-bottom:11px solid #e2e8f0;">{t['avg_fr_biz_hrs'] if t['avg_fr_biz_hrs'] is not None else '-'} hrs</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">{t['fr_sla_1day_pct'] if t['fr_sla_1day_pct'] is not None else '-'}%</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">{t['on_us_delay_biz_hrs']} hrs</td>
          <td style="padding:8px;border-bottom:11px solid #e2e8f0;">{t['waiting_time_entries_biz_hrs']} hrs</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">{t['stale_ticket_days']}</td>
          <td style="padding:8px;border-bottom:11px solid #e2e8f0;">{t['keep_alive_count']}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">{t['schedule_drift_count']}</td>
          <td style="padding:8px;border-bottom:1px solid #e2e8f0;">{t['current_stale_tickets']} / {t['current_open_tickets']}</td>
        </tr>
        """
        for t in techs
    )

    top_statuses = "".join(
        f"<li style='margin-bottom:4px;'><strong>{st}:</strong> {hrs} biz hrs</li>"
        for st, hrs in list(dept["delay_breakdown"]["by_status_biz_hrs"].items())[:6]
   )

    html = f"""
    <div style="font-family:Segoe UI,Arial,sans-serif;max-width:960px;margin:0 auto;color:#1e293b;">
      <h2 style="margin-bottom:4px;color:#0f172a;">Autotask {days}-Day Service Health Scorecard</h2>
      <p style="margin-top:0;color:#64748b;font-size:13px;">
        Generated {now_ct.strftime('%B %d, %Y')}  &bull;
        <a href="{settings.dashboard_base_url}" style="color:#2563eb;">Open Interactive Dashboard</a>
      </p>

      <table style="width:100%;border-collapse:collapse;margin:16px 0;text-align:center;">
        <tr>
          <td style="padding:12px;background:#f8fafc;border:1px solid #e2e8f0;">
            <div style="font-size:12px;color:#64748b;">Tickets Created</div>
            <div style="font-size:20px;font-weight:700;">{dept['creation_count']}</div>
          </td>
          <td style="padding:12px;background:#f8fafc;border:1px solid #e2e8f0;">
            <div style="font-size:12px;color:#64748b;">Avg / Med First Response</div>
            <div style="font-size:20px;font-weight:700;">{dept['first_response']['avg_biz_hrs']}h / {dept['first_response']['median_biz_hrs']}h</div>
          </td>
          <td style="padding:12px;background:#f8fafc;border:1px solid #e2e8f0;">
            <div style="font-size:12px;color:#64748b;">Avg / Med Completion</div>
            <div style="font-size:20px;font-weight:700;">{dept['completion']['avg_biz_hrs']}h / {dept['completion']['median_biz_hrs']}h</div>
          </td>
          <td style="padding:12px;background:#f8fafc;border:1px solid #e2e8f0;">
            <div style="font-size:12px;color:#64748b;">Current Open Stale Rate</div>
            <div style="font-size:20px;font-weight:700;">{dept['current_open_health']['stale_rate_pct']}%</div>
          </td>
        </tr>
      </table>

      <h3 style="font-size:15px;margin-bottom:6px;">Delay Breakdown (On Us: {dept['delay_breakdown']['on_us_biz_hrs']}h vs. External Wait: {dept['delay_breakdown']['external_wait_biz_hrs']}h)</x3>
      <ul style="font-size:13px;color:#334155;">{top_statuses}</ul>

      <h3 style="font-size:15px;margin:20px 0 8px;">Technician Accountability (Historical Ownership Windows)</x3>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f8fafc;text-align:left;color:#475569;">
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Technician</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">FR #</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Avg FR</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">FR &le;1d</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">On-Us Delay</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Wait TE</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Stale Days</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Keep-Alive</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Sched Drift</th>
            <th style="padding:8px;border-bottom:2px solid #cbd5e1;">Open Stale</th>
          </tr>
        </thead>
        <tbody>{tech_rows}</tbody>
      </table>
    </div>
    """
    return subject, html


def send_daily_digest(db: Session) -> None:
    subject, html = build_daily_digest_html(db)
    send_graph_email(subject, html, settings.daily_recipient_list)


def send_scorecard_digest(db: Session, days: int = 30) -> None:
    subject, html = build_scorecard_html(db, days=days)
    send_graph_email(subject, html, settings.scorecard_recipient_list)
