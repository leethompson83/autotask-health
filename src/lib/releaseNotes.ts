export type ChangeCategory = "Feature" | "Engine" | "Infrastructure" | "Fix";

export interface ReleaseChange {
  category: ChangeCategory;
  summary: string;
  detail?: string;
}

export interface ReleaseNoteEntry {
  version: string;
  date: string;
  title: string;
  summary: string;
  changes: ReleaseChange[];
}

export const RELEASE_NOTES: ReleaseNoteEntry[] = [
  {
    version: "v1.5.0",
    date: "2026-12-15",
    title: "Clickable KPI Filters, Sync & Schema Reliability, and Bug Reporting",
    summary:
      "Made Action Queue KPI cards interactive filters, added an in-app Report Bug form powered by Microsoft Graph email, and resolved Autotask pagination and production PostgreSQL sync edge cases.",
    changes: [
      {
        category: "Feature",
        summary: "Added interactive KPI filter cards on the Daily Action Queue.",
        detail:
          "Clicking Shown Tickets, Stale Now, Schedule Drift, Keep-Alive Loops, or Waiting Time Entries toggles filtering directly on the queue with active-state indicators.",
      },
      {
        category: "Feature",
        summary: "Added an in-app Report Bug form emailed via Microsoft Graph.",
        detail:
          "Users can submit bug reports from the header or directly from any Ticket Timeline drawer (auto-filling the ticket number), delivered to lthompson@cpointcc.com through the server's Microsoft Graph mail connection.",
      },
      {
        category: "Fix",
        summary: "Fixed Autotask REST API HTTP 405 errors on paginated Companies and Tickets queries.",
        detail:
          "Normalized AUTOTASK_BASE_URL without doubling /atservicesrest or /v1.0 segments, switched POST /query pagination nextPageUrl calls to POST with the JSON filter payload (with automatic 405 verb fallback), and added sanitized method/endpoint/status failure logging.",
      },
      {
        category: "Fix",
        summary: "Ensured live Autotask status changes and 0-hour notes always refresh on the dashboard.",
        detail:
          "Every sync run now re-fetches all locally open tickets from Autotask alongside the incremental window, decouples HTTP fetches from DB transactions, and sets Cache-Control: no-store across dashboard API routes.",
      },
      {
        category: "Fix",
        summary: "Hardened PostgreSQL schema compatibility for existing production tables.",
        detail:
          "Moved sync cursor tracking to a dedicated app_sync_state table, explicitly populated tickets.updated_locally_at and time_entries.is_non_billable on upserts, added idempotent column and default migrations in ensureSchema(), and enhanced query error diagnostics.",
      },
      {
        category: "Fix",
        summary: "Fixed ServiceCallTickets foreign key ordering and deduplicated ticket state history.",
        detail:
          "Parent ServiceCalls now upsert before service_call_tickets with existence checks and orphan cleanup, and identical consecutive status/owner entries are prevented on write and collapsed in timelines and time-in-status calculations.",
      },
    ],
  },
  {
    version: "v1.4.0",
    date: "2026-12-14",
    title: "Rules & Flags Reference and Release Notes",
    summary:
      "Added an interactive documentation view for all ticket health thresholds and flag triggers alongside a searchable release history.",
    changes: [
      {
        category: "Feature",
        summary: "Added Rules & Flags reference tab driven directly by the live rule configuration.",
        detail:
          "Displays exact warn and stale business-day limits per Autotask status, responsibility buckets, severity score weights, and Service Call requirements.",
      },
      {
        category: "Feature",
        summary: "Added one-click queue filtering from any flag rule.",
        detail:
          "Selecting 'Filter queue' on any flag jumps directly to the Daily Action Queue pre-filtered to matching tickets.",
      },
      {
        category: "Feature",
        summary: "Added Release Notes tab with category filtering and search.",
        detail:
          "Tracks dashboard features, rule engine adjustments, infrastructure upgrades, and bug fixes chronologically.",
      },
    ],
  },
  {
    version: "v1.3.0",
    date: "2026-12-13",
    title: "Automated Autotask Sync Worker & Docker Standalone Builds",
    summary:
      "Introduced scheduled Autotask REST API syncing, standalone Next.js 15 container images, and built-in Node healthchecks.",
    changes: [
      {
        category: "Feature",
        summary: "Added /api/sync endpoint and scheduled background worker (scripts/sync-worker.mjs).",
        detail:
          "Pulls Tickets, TicketNotes, TimeEntries, ServiceCalls, ServiceCallTickets, Resources, Companies, and Ticket picklists into PostgreSQL on a configurable business-hours interval and persists weekday closeout snapshots.",
      },
      {
        category: "Infrastructure",
        summary: "Configured multi-stage Node 22 Docker standalone build with built-in /api/health checks.",
        detail:
          "Added worker service to docker-compose.yml running alongside web and updated .dockerignore and .gitignore to exclude legacy root /app/ files while keeping src/app and src/lib tracked.",
      },
      {
        category: "Fix",
        summary: "Prevented legacy root app/ directory from shadowing src/app during Docker builds.",
        detail:
          "Ensured standalone builds emit all App Router pages and API endpoints cleanly on port 3000.",
      },
    ],
  },
  {
    version: "v1.2.0",
    date: "2026-12-12",
    title: "Direct PostgreSQL Persistence Layer",
    summary:
      "Connected the Next.js API routes directly to PostgreSQL via connection pooling while preserving the production schema.",
    changes: [
      {
        category: "Infrastructure",
        summary: "Replaced in-memory-only reads with parameterized pg.Pool queries against DATABASE_URL.",
        detail:
          "Supports existing production PostgreSQL tables (tickets, ticket_notes, time_entries, service_calls, ticket_state_history, daily_ticket_snapshots, company_holidays) with optional SSL.",
      },
      {
        category: "Fix",
        summary: "Added graceful local preview fallback when DATABASE_URL points to an unreachable private host in development.",
        detail:
          "Production mode remains strictly backed by PostgreSQL while /api/health reports live database reachability cleanly.",
      },
    ],
  },
  {
    version: "v1.1.0",
    date: "2026-11-18",
    title: "Keep-Alive Loop Detection, Schedule Drift & Historical Scorecards",
    summary:
      "Expanded the rules engine to catch repetitive 0-hour outreach loops, missed service calls, and status/note mismatches.",
    changes: [
      {
        category: "Engine",
        summary: "Added KEEP_ALIVE_LOOP detection for repetitive 0-hour follow-up notes.",
        detail:
          "Flags tickets with 2+ consecutive non-internal human notes across 0.5+ business days after the last 0.1h+ time entry when outreach phrases match twice or consecutive note similarity reaches 65%.",
      },
      {
        category: "Engine",
        summary: "Added SCHEDULE_DRIFT, WAITING_TIME_ENTRIES, MISMATCH_WAIT_CUST, MISMATCH_SCHEDULED, and REOPENED_AFTER_COMPLETE flags.",
        detail:
          "Introduced weighted severity scoring (HIGH +100, STALE +60, MEDIUM +30, WARNING +10 plus 10 points per stale business day) to sort the Daily Action Queue by urgency.",
      },
      {
        category: "Feature",
        summary: "Launched 30-day and 90-day Department and Technician Scorecards with CSV export.",
        detail:
          "Attributes first-response times, status hold durations, and daily snapshot flags to the historical primary owner at the time of each event.",
      },
    ],
  },
  {
    version: "v1.0.0",
    date: "2026-10-15",
    title: "Initial Release — Daily Action Queue & Business-Hours Engine",
    summary:
      "Launched the core Autotask Ticket Health & Metrics dashboard with America/Chicago business-hours aging.",
    changes: [
      {
        category: "Feature",
        summary: "Launched Daily Action Queue with multi-filter bar and Ticket Timeline slide-over drawer.",
        detail:
          "Supports filtering by engineer, queue, status, flag code, flagged-only toggle, search, and CSV export.",
      },
      {
        category: "Engine",
        summary: "Implemented America/Chicago business-hours calendar (Mon–Fri, 8:00 AM–5:00 PM CT).",
        detail:
          "Counts 9 business hours as 1.0 business day, excludes weekends and company_holidays, and ignores automated workflow/system notes when measuring progress.",
      },
    ],
  },
];
