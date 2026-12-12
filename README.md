# Build Specification: Autotask Ticket Health, Stale Detection & Metrics App

Build a self-hosted internal web application and reporting service that pulls data from the Autotask PSA REST API (v1.0), analyzes ticket lifecycle metrics and technician hygiene, and delivers a web dashboard plus automated Microsoft 365 email digests.

---

## 1. Infrastructure, Tech Stack & Constraints
- **Hosting:** Docker Compose running on an internal Linux VM (Ubuntu Server on-prem cluster).
- **Privacy & Cost:** **100% local deterministic processing.** Do NOT send ticket data to any external AI/LLM APIs (no OpenAI/Azure OpenAI). All keep-alive and hygiene detection must run locally via rules, regex, and text similarity.
- **Database:** PostgreSQL 16.
- **Backend & Worker:** Python 3.12 with FastAPI (REST API for dashboard), SQLAlchemy/Alembic, APScheduler (sync & digest jobs), `rapidfuzz` (fuzzy text similarity), and `zoneinfo` (`America/Chicago`).
- **Frontend:** Next.js (React + Tailwind CSS) web dashboard with shareable views, filtering, ticket timeline drill-down, and CSV export.
- **Email Delivery:** Microsoft Graph API (`Mail.Send` app permission via Entra ID App Registration, restricted via Exchange Online Application Access Policy / RBAC to a dedicated sender mailbox).

---

## 2. Autotask Integration & Data Scope
- **Authentication & Discovery:** Use Autotask `zoneInformation` discovery + `ApiIntegrationCode`, `UserName`, and `Secret` headers. Handle 500-record pagination (`pageDetails.nextPageUrl`) and API rate-limit backoff.
- **Included Queues:** Include **all** queues **except** `Internal` and `Sales/Projects` (configure excluded queue names/IDs via config/DB).
- **Entities to Sync:**
  - `Tickets`
  - `TicketNotes`
  - `TimeEntries`
  - `ServiceCalls` & `ServiceCallTickets` (junction entity; ignore any Service Call with `Canceled` status)
  - Reference tables: `Resources`, `Companies`, `Queues`, and `Tickets` field picklists (`status`, `priority`, `noteType`, `queueID`).
- **Sync Schedule:**
  - Incremental sync every **15–30 minutes** during business hours (Mon–Fri, 7:30 AM – 5:30 PM CT) querying `lastActivityDate >= lastSync`.
  - Nightly closeout snapshot job at **5:15 PM CT** Mon–Fri.
  - Daily reference table refresh.

---

## 3. Business Hours & Status Categorization
- **Business Hours Clock:** Monday–Friday, **8:00 AM – 5:00 PM Central Time (`America/Chicago`)**, excluding configurable company holidays.
  - 1 Business Day = **9 business hours**.
  - All First Response, Delay, Completion, and Stale calculations must be measured strictly in **business minutes/hours**.
- **Status Buckets:**
  - **On Us (Active / Internal Bottleneck):**
    - `New`
    - `In Progress`
    - `Scheduled`
    - `Needs to be Rescheduled`
    - `Waiting Sales`
    - `Waiting Internal`
    - `Waiting Time Entries` *(blocks knowing next steps or closing; treat as active internal bottleneck)*
    - `Customer Note Added` *(moves ball back to us; if preceded by `Complete`, marks ticket as Reopened)*
  - **External Wait:**
    - `Waiting Customer`
    - `Waiting Vendor`
  - **Done:**
    - `Complete`

---

## 4. Fair Historical Ownership & Transition Tracking
Autotask only exposes current `assignedResourceID` and `status` on `Tickets`. Never attribute historical delays solely to the current Primary Resource.
- Maintain a **`ticket_state_history`** table: on every sync, compare `(status, assigned_resource_id)` against the prior stored state. On any change, close the prior interval (`ended_at`), compute elapsed business hours, and open a new interval attributed to the **Primary Engineer assigned during that interval**.
- Maintain a **`daily_ticket_snapshots`** table capturing nightly open ticket state, Primary Resource, Secondary Resources, status, and active stale/hygiene flags.
- **Per-Technician Accountability:**
  - Primary Engineer (`assignedResourceID`) owns moving the ticket forward.
  - When escalated/transferred, credit/penalize stale days, First Response, and status delays to whichever engineer was Primary **at the time** those events/intervals occurred.
  - Store Secondary Resources for context/mentoring visibility only.

---

## 5. Lifecycle Metrics (30-Day & 90-Day Windows)
Compute and expose metrics across rolling **30-day** (monthly tracking) and **90-day** (quarterly individual checkups) windows:
1. **Creation:** Ticket `createDate` volume by queue, priority, day/hour, and company.
2. **First Response:** Business hours from `createDate` to the first qualifying outbound customer-facing action (customer-visible Note or outbound Time Entry), **excluding** automated Autotask workflow/acknowledgment notes (filter configurable `creatorResourceID` / `noteType` system IDs). Attributed to the Primary Engineer at response time.
3. **Delay Breakdown:** Business hours spent in each individual status, rolled up into **Internal Delay ("On Us")** vs. **External Delay (`Waiting Customer` / `Waiting Vendor`)**.
4. **Completion:** Business hours from `createDate` to `Complete` (plus tracking total reopened cycles if `Complete` → `Customer Note Added` occurs).

---

## 6. Stale, Keep-Alive & Hygiene Detection Rules

### A. Real Work vs. Notes Rule
- **All actual technical work must live in `TimeEntries` (`hoursWorked > 0`).**
- `TicketNotes` are 0-hour artifacts (supporting logs/screenshots during active work, customer replies, or status/follow-up updates).

### B. Stale Thresholds (Business Days Without Qualifying Progress)
- `New`: **1 business day** (no qualifying First Response / movement)
- `In Progress`: **1 business day** (tech must log time and transition status by end of assignment / end of day)
- `Customer Note Added`: **1 business day** (needs follow-up or reassignment)
- `Waiting Internal`: **1 business day** (needs escalation scheduling / upper-tier assist)
- `Waiting Time Entries`: **1 business day** (missing closing/next-step Time Entry)
- `Waiting Sales`: **3 business days** (spec/quoting window)
- `Waiting Customer` / `Waiting Vendor`: **3 business days (Warning)** / **5 business days (Stale)**
- `Scheduled`: **1 business day past the latest non-canceled Service Call `endDateTime`** (if no future Service Call is scheduled)

### C. Keep-Alive & Process Hygiene Flags
1. **`KEEP_ALIVE_LOOP`:** 2+ consecutive 0-hour Ticket Notes (or trivial <0.1 hr Time Entries) spread across multiple business days with **no substantive `TimeEntries` (`hoursWorked > 0`)** and no meaningful status progression, where notes either:
   - Match follow-up patterns (`left voicemail`, `left message`, `sent email`, `emailed`, `called no answer`, `following up`, `checking in`), **OR**
   - Exceed a fuzzy token-similarity threshold (e.g., `rapidfuzz` token set ratio >= 65%) against the prior note.
2. **`SCHEDULE_DRIFT`:** Status is `Scheduled`, but either no non-canceled Service Call exists or the latest Service Call ended >1 business day ago.
3. **`MISMATCH_WAIT_CUST`:** Recent tech note indicates leaving a message or emailing the customer, yet status remains `In Progress` instead of `Waiting Customer`.
4. **`MISMATCH_SCHEDULED`:** Recent note states work was scheduled (outside a Time Entry), yet status is not `Scheduled` or no future Service Call exists.
5. **`REOPENED_AFTER_COMPLETE`:** Ticket transitioned from `Complete` to `Customer Note Added`.

---

## 7. Web Dashboard & Automated Email Digests

### Web Dashboard Views
1. **Daily Action Queue (Assistant Manager & Coordinator):**
   - Lists all currently open tickets violating stale thresholds or hygiene rules, sorted by severity.
   - Filters: Flag Type, Primary Engineer, Queue, Status, Company.
   - **Ticket Timeline Drawer:** Clicking any ticket opens a merged chronological timeline of Status/Owner changes, Time Entries (with hours), Ticket Notes (with 0-hour badge), and Service Calls.
2. **Department & Technician Scorecards (30-Day & 90-Day):**
   - **Department View:** Creation volume, Avg/Median First Response, Internal vs. External Delay by status, Completion time, Stale Rate %.
   - **Technician View (Performance Reviews):** Per-engineer metrics based on **historical ownership windows**: First Response SLA %, Stale-Ticket Days accumulated while Primary, Keep-Alive count, Schedule Drift count, and `Waiting Time Entries` lag.
   - **CSV Export:** Exportable tables for monthly reports and quarterly individual checkups.

### Automated Email Reports (Microsoft Graph)
- **Daily Action Digest (Mon–Fri, 7:45 AM CT)** → Sent to the **2 Assistant Managers**:
  - Summary of newly stale tickets, `Schedule Drift`, `Waiting Time Entries` >1 day, `Customer Note Added`, and `Keep-Alive` loops grouped by Primary Engineer, with direct links to the dashboard.
- **Weekly & Monthly Scorecard Email** → Sent to the **2 Assistant Managers + Director of IT**:
  - 30-day rolling KPIs (Creation, First Response, Delay Breakdown, Completion), top bottleneck statuses, and per-technician summary table.

---

## 8. Implementation Order
1. **Phase 1 — Discovery & Schema:** Build an Autotask API discovery script to inspect real `Queues`, `Statuses`, `NoteTypes`, and sample `Tickets`/`TicketNotes`/`TimeEntries`/`ServiceCalls` (specifically identifying automated workflow note `creatorResourceID`/`noteType` IDs to exclude from First Response). Initialize PostgreSQL schema + Alembic migrations.
2. **Phase 2 — Sync Worker & Business-Hours Engine:** Implement incremental polling, `ticket_state_history`, `daily_ticket_snapshots`, and the `America/Chicago` 8–5 business-hours calculator. Validate First Response, Delay, and Completion against 10 real Autotask tickets.
3. **Phase 3 — Rules & Scoring Engine:** Implement stale thresholds, Service Call drift detection, `rapidfuzz` keep-alive loop detection, and mismatch flags; expose FastAPI endpoints for action queue and 30/90-day scorecards.
4. **Phase 4 — Frontend & Graph Emailer:** Build the Next.js dashboard (Daily Action Queue, Ticket Timeline Drawer, Department & Technician Scorecards, CSV export) and Microsoft Graph scheduled email digests.
