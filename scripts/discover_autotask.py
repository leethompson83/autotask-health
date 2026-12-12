import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.autotask_client import AutotaskClient
from app.config import settings


def print_picklist(fields: list[dict], field_name: str) -> dict[int, str]:
    mapping: dict[int, str] = {}
    for f in fields:
        if f.get("name") == field_name:
            print(f"\n=== Picklist: {field_name} ===")
            for pv in f.get("picklistValues", []):
                val = int(pv["value"])
                label = pv["label"]
                active = pv.get("isActive", True)
                mapping[val] = label
                print(f"  {val:>6} | active={str(active):<5} | {label}")
    return mapping


def main() -> None:
    out_dir = Path("discovery_output")
    out_dir.mkdir(exist_ok=True)

    client = AutotaskClient(
        integration_code=settings.autotask_api_integration_code,
        username=settings.autotask_username,
        secret=settings.autotask_secret,
    )

    try:
        base_url = client.get_base_url()
        print(f"Connected to Autotask Zone URL: {base_url}")

        # 1. Ticket picklists (status, queueID, priority, source)
        ticket_fields = client.get_entity_fields("Tickets")
        status_map = print_picklist(ticket_fields, "status")
        queue_map = print_picklist(ticket_fields, "queueID")
        print_picklist(ticket_fields, "priority")
        print_picklist(ticket_fields, "source")

        # 2. TicketNote picklists (noteType, publish)
        note_fields = client.get_entity_fields("TicketNotes")
        note_type_map = print_picklist(note_fields, "noteType")
        publish_map = print_picklist(note_fields, "publish")

        # 3. ServiceCall picklists (status)
        sc_fields = client.get_entity_fields("ServiceCalls")
        sc_status_map = print_picklist(sc_fields, "status")

        # 4. Resources (including inactive/API accounts)
        resources = client.query("Resources", [{"op": "exist", "field": "id"}])
        resource_map = {
            r["id"]: f"{r.get('firstName', '')} {r.get('lastName', '')}".strip()
            for r in resources
        }
        print(f"\n=== Resources Found: {len(resources)} ===")
        for r in resources:
            if r.get("isActive"):
                print(f"  {r['id']:>6} | {resource_map[r['id']]} ({r.get('email')})")

        # 5. Identify excluded queue IDs
        excluded_ids = [
            qid for qid, qlabel in queue_map.items()
            if qlabel.strip().lower() in settings.excluded_queue_list
        ]
        print(f"\nExcluded Queue IDs matching {settings.excluded_queue_list}: {excluded_ids}")

        # 6. Sample last 14 days of tickets (max 1 page = up to 500, take first 30 for inspection)
        since_iso = (datetime.now(timezone.utc) - timedelta(days=14)).strftime("%Y-%m-%dT%H:%M:%SZ")
        tickets = client.query(
            "Tickets",
            [{"op": "gte", "field": "lastActivityDate", "value": since_iso}],
            max_pages=1,
        )
        filtered_tickets = [t for t in tickets if t.get("queueID") not in excluded_ids][:30]
        print(f"\nPulled {len(tickets)} recent tickets; inspecting {len(filtered_tickets)} after queue filter.")

        ticket_ids = [t["id"] for t in filtered_tickets]
        notes = []
        time_entries = []
        sc_links = []
        service_calls = []

        if ticket_ids:
            notes = client.query("TicketNotes", [{"op": "in", "field": "ticketID", "value": ticket_ids}])
            time_entries = client.query("TimeEntries", [{"op": "in", "field": "ticketID", "value": ticket_ids}])
            sc_links = client.query("ServiceCallTickets", [{"op": "in", "field": "ticketID", "value": ticket_ids}])
            sc_ids = list({link["serviceCallID"] for link in sc_links if link.get("serviceCallID")})
            if sc_ids:
                service_calls = client.query("ServiceCalls", [{"op": "in", "field": "id", "value": sc_ids}])

        # 7. Spot potential automated/workflow notes (notes with no creatorResourceID or suspicious titles)
        print("\n=== Sample Note Creators & Types (for filtering auto-acknowledgments) ===")
        seen_patterns: set[tuple] = set()
        for n in notes:
            cid = n.get("creatorResourceID")
            cname = resource_map.get(cid, "SYSTEM/NONE")
            ntype = note_type_map.get(n.get("noteType"), str(n.get("noteType")))
            pub = publish_map.get(n.get("publish"), str(n.get("publish")))
            key = (cid, cname, ntype, pub)
            if key not in seen_patterns:
                seen_patterns.add(key)
                print(f"  creator={cid} ({cname}) | noteType={ntype} | publish={pub} | sampleTitle={str(n.get('title'))[:60]}")

        print(f"\nSample Totals -> Notes: {len(notes)} | TimeEntries: {len(time_entries)} | ServiceCalls: {len(service_calls)}")

        # Save metadata summary locally (no client note bodies saved unless you inspect them)
        summary = {
            "base_url": base_url,
            "statuses": status_map,
            "queues": queue_map,
            "excluded_queue_ids": excluded_ids,
            "note_types": note_type_map,
            "publish_types": publish_map,
            "service_call_statuses": sc_status_map,
        }
        (out_dir / "picklists_summary.json").write_text(json.dumps(summary, indent=2))
        print(f"\nSaved picklists summary to {out_dir / 'picklists_summary.json'}")

    finally:
        client.close()


if __name__ == "__main__":
    main()
