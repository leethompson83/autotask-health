"use client";

import { useEffect, useMemo, useState } from "react";
import { BugReportModal } from "@/components/BugReportModal";
import { ReleaseNotesSection } from "@/components/ReleaseNotesSection";
import { RulesReferenceSection } from "@/components/RulesReferenceSection";

type Flag = { code: string; severity: string; message: string };

type ActionRow = {
  ticket_id: number;
  ticket_number: string;
  title: string;
  company: string;
  queue_id: number | null;
  queue: string;
  status_id: number;
  status: string;
  assigned_resource_id: number | null;
  owner: string;
  secondary_owners: string[];
  create_date_ct: string;
  biz_days_in_status: number;
  stale_biz_days: number;
  is_stale: boolean;
  is_warning: boolean;
  severity_score: number;
  last_substantive_work_at: string | null;
  latest_service_call_end: string | null;
  has_future_service_call: boolean;
  flags: Flag[];
};

type TimelineEvent = {
  timestamp: string;
  type: string;
  actor: string;
  summary: string;
  detail: string;
  hours: number | null;
};

type TicketTimeline = {
  ticket_id: number;
  ticket_number: string;
  title: string;
  company: string;
  queue: string;
  status: string;
  owner: string;
  first_response_biz_hrs: number | null;
  flags: Flag[];
  events: TimelineEvent[];
};

type FiltersData = {
  resources: { id: number; name: string }[];
  queues: { id: number; name: string }[];
  statuses: { id: number; name: string; bucket: string | null }[];
  flag_codes: string[];
};

type DeptScorecard = {
  window_days: number;
  creation_count: number;
  creation_by_queue: Record<string, number>;
  first_response: {
    measured_count: number;
    avg_biz_hrs: number | null;
    median_biz_hrs: number | null;
    within_1_biz_day_pct: number | null;
  };
  delay_breakdown: {
    on_us_total_biz_hrs: number;
    external_total_biz_hrs: number;
    by_status_biz_hrs: Record<string, number>;
  };
  completion: {
    completed_count: number;
    avg_biz_hrs: number | null;
    median_biz_hrs: number | null;
    reopened_tickets_in_window: number;
  };
  current_open_health: {
    open_count: number;
    stale_count: number;
    stale_rate_pct: number;
    flag_counts: Record<string, number>;
  };
};

type TechScorecard = {
  resource_id: number;
  name: string;
  tickets_touched: number;
  hours_logged: number;
  first_responses_count: number;
  avg_first_response_biz_hrs: number | null;
  first_response_sla_pct: number | null;
  avg_in_progress_hold_biz_hrs: number | null;
  stale_ticket_days: number;
  keep_alive_days: number;
  schedule_drift_days: number;
  waiting_time_entry_days: number;
  current_open_count: number;
  current_stale_count: number;
};

function badgeStyle(severity: string) {
  const s = severity.toUpperCase();
  if (s === "HIGH" || s === "STALE") return "bg-red-100 text-red-800 border-red-200";
  if (s === "MEDIUM") return "bg-amber-100 text-amber-800 border-amber-200";
  return "bg-yellow-50 text-yellow-800 border-yellow-200";
}

function fmtDate(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function DashboardPage() {
  const [tab, setTab] = useState<"queue" | "department" | "technicians" | "rules" | "releases">("queue");
  const [days, setDays] = useState<30 | 90>(30);

  // Filters
  const [filters, setFilters] = useState<FiltersData | null>(null);
  const [resourceId, setResourceId] = useState("");
  const [queueId, setQueueId] = useState("");
  const [statusId, setStatusId] = useState("");
  const [flagCode, setFlagCode] = useState("");
  const [staleOnly, setStaleOnly] = useState(false);
  const [onlyFlagged, setOnlyFlagged] = useState(true);
  const [search, setSearch] = useState("");

  // Data
  const [queueRows, setQueueRows] = useState<ActionRow[]>([]);
  const [dept, setDept] = useState<DeptScorecard | null>(null);
  const [techs, setTechs] = useState<TechScorecard[]>([]);
  const [loading, setLoading] = useState(false);

  // Drawer & Bug Report Modal
  const [selectedTimeline, setSelectedTimeline] = useState<TicketTimeline | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [bugModalOpen, setBugModalOpen] = useState(false);
  const [bugDefaultTicket, setBugDefaultTicket] = useState("");

  function openBugModal(ticketNum = "") {
    setBugDefaultTicket(ticketNum);
    setBugModalOpen(true);
  }

  useEffect(() => {
    fetch("/api/filters", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d === "object") {
          setFilters({
            queues: Array.isArray(d.queues) ? d.queues : [],
            statuses: Array.isArray(d.statuses) ? d.statuses : [],
            resources: Array.isArray(d.resources) ? d.resources : [],
            flag_codes: Array.isArray(d.flag_codes) ? d.flag_codes : [],
          });
        }
      })
      .catch(console.error);
  }, []);

  useEffect(() => {
    if (tab !== "queue") return;
    setLoading(true);
    const params = new URLSearchParams({ only_flagged: String(onlyFlagged) });
    if (resourceId) params.set("resource_id", resourceId);
    if (queueId) params.set("queue_id", queueId);
    if (statusId) params.set("status_id", statusId);

    fetch(`/api/action-queue?${params.toString()}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => setQueueRows(Array.isArray(data) ? data : []))
      .finally(() => setLoading(false));
  }, [tab, resourceId, queueId, statusId, onlyFlagged]);

  useEffect(() => {
    if (tab === "department") {
      setLoading(true);
      fetch(`/api/scorecards/department?days=${days}`, { cache: "no-store" })
        .then((r) => r.json())
        .then(setDept)
        .finally(() => setLoading(false));
    } else if (tab === "technicians") {
      setLoading(true);
      fetch(`/api/scorecards/technicians?days=${days}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((data) => setTechs(Array.isArray(data) ? data : []))
        .finally(() => setLoading(false));
    }
  }, [tab, days]);

  const searchFilteredQueue = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return queueRows;
    return queueRows.filter(
      (r) =>
        r.ticket_number.toLowerCase().includes(q) ||
        r.title.toLowerCase().includes(q) ||
        r.company.toLowerCase().includes(q) ||
        r.owner.toLowerCase().includes(q)
    );
  }, [queueRows, search]);

  const queueCounts = useMemo(() => {
    const stale = searchFilteredQueue.filter((r) => r.is_stale).length;
    const drift = searchFilteredQueue.filter((r) => (r.flags ?? []).some((f) => f.code === "SCHEDULE_DRIFT")).length;
    const keepAlive = searchFilteredQueue.filter((r) => (r.flags ?? []).some((f) => f.code === "KEEP_ALIVE_LOOP")).length;
    const waitTe = searchFilteredQueue.filter((r) => (r.flags ?? []).some((f) => f.code === "WAITING_TIME_ENTRIES")).length;
    return { total: searchFilteredQueue.length, stale, drift, keepAlive, waitTe };
  }, [searchFilteredQueue]);

  const filteredQueue = useMemo(() => {
    return searchFilteredQueue.filter((r) => {
      if (staleOnly && !r.is_stale) return false;
      if (flagCode && !(r.flags ?? []).some((f) => f.code === flagCode)) return false;
      return true;
    });
  }, [searchFilteredQueue, staleOnly, flagCode]);

  function toggleKpiFilter(target: "all" | "stale" | "SCHEDULE_DRIFT" | "KEEP_ALIVE_LOOP" | "WAITING_TIME_ENTRIES") {
    if (target === "all") {
      setStaleOnly(false);
      setFlagCode("");
      return;
    }
    if (target === "stale") {
      const next = !staleOnly;
      setStaleOnly(next);
      setFlagCode("");
      return;
    }
    setStaleOnly(false);
    setFlagCode((prev) => (prev === target ? "" : target));
  }

  async function openTimeline(ticketId: number) {
    setDrawerLoading(true);
    try {
      const resp = await fetch(`/api/tickets/${ticketId}/timeline`, { cache: "no-store" });
      if (resp.ok) setSelectedTimeline(await resp.json());
    } finally {
      setDrawerLoading(false);
    }
  }

  return (
    <div className="min-h-screen">
      {/* Header */}
      <header className="bg-slate-900 text-white shadow">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Autotask Ticket Health &amp; Metrics</h1>
            <p className="text-xs text-slate-300">Business Hours: Mon–Fri 8:00 AM–5:00 PM CT • 100% Local Rule Engine</p>
          </div>
          <nav className="flex flex-wrap gap-2">
            {(
              [
                ["queue", "Daily Action Queue"],
                ["department", "Department Scorecard"],
                ["technicians", "Technician Scorecard"],
                ["rules", "Rules & Flags"],
                ["releases", "Release Notes"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`whitespace-nowrap shrink-0 rounded-md px-3.5 py-2 text-sm font-medium transition ${
                  tab === key ? "bg-blue-600 text-white" : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                }`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => openBugModal("")}
              className="whitespace-nowrap shrink-0 rounded-md border border-slate-600 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:border-slate-400 hover:bg-slate-800 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              Report Bug
            </button>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-6">
        {/* TAB 1: DAILY ACTION QUEUE */}
        {tab === "queue" && (
          <div className="space-y-5">
            {/* Summary Cards (Clickable Filters) */}
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
              <button
                type="button"
                aria-pressed={!staleOnly && !flagCode}
                onClick={() => toggleKpiFilter("all")}
                className={`cursor-pointer rounded-lg border p-4 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 ${
                  !staleOnly && !flagCode
                    ? "border-slate-900 bg-slate-50 ring-1 ring-slate-900"
                    : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
                  <span>Shown Tickets</span>
                  {!staleOnly && !flagCode && <span className="text-[11px] font-semibold text-slate-700">Active</span>}
                </div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">
                  {filteredQueue.length}
                  {(staleOnly || flagCode) && (
                    <span className="ml-1.5 text-sm font-normal text-slate-400">/ {queueCounts.total}</span>
                  )}
                </div>
              </button>

              <button
                type="button"
                aria-pressed={staleOnly}
                onClick={() => toggleKpiFilter("stale")}
                className={`cursor-pointer rounded-lg border p-4 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
                  staleOnly
                    ? "border-red-600 bg-red-50/70 ring-1 ring-red-600"
                    : "border-slate-200 bg-white hover:border-red-300 hover:bg-red-50/30"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-red-600">
                  <span>Stale Now</span>
                  {staleOnly && <span className="text-[11px] font-semibold text-red-700">Filtered</span>}
                </div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-red-700">{queueCounts.stale}</div>
              </button>

              <button
                type="button"
                aria-pressed={flagCode === "SCHEDULE_DRIFT"}
                onClick={() => toggleKpiFilter("SCHEDULE_DRIFT")}
                className={`cursor-pointer rounded-lg border p-4 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  flagCode === "SCHEDULE_DRIFT"
                    ? "border-amber-600 bg-amber-50/70 ring-1 ring-amber-600"
                    : "border-slate-200 bg-white hover:border-amber-300 hover:bg-amber-50/30"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-amber-600">
                  <span>Schedule Drift</span>
                  {flagCode === "SCHEDULE_DRIFT" && (
                    <span className="text-[11px] font-semibold text-amber-700">Filtered</span>
                  )}
                </div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700">{queueCounts.drift}</div>
              </button>

              <button
                type="button"
                aria-pressed={flagCode === "KEEP_ALIVE_LOOP"}
                onClick={() => toggleKpiFilter("KEEP_ALIVE_LOOP")}
                className={`cursor-pointer rounded-lg border p-4 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 ${
                  flagCode === "KEEP_ALIVE_LOOP"
                    ? "border-purple-600 bg-purple-50/70 ring-1 ring-purple-600"
                    : "border-slate-200 bg-white hover:border-purple-300 hover:bg-purple-50/30"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-purple-600">
                  <span>Keep-Alive Loops</span>
                  {flagCode === "KEEP_ALIVE_LOOP" && (
                    <span className="text-[11px] font-semibold text-purple-700">Filtered</span>
                  )}
                </div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-purple-700">{queueCounts.keepAlive}</div>
              </button>

              <button
                type="button"
                aria-pressed={flagCode === "WAITING_TIME_ENTRIES"}
                onClick={() => toggleKpiFilter("WAITING_TIME_ENTRIES")}
                className={`cursor-pointer rounded-lg border p-4 text-left shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  flagCode === "WAITING_TIME_ENTRIES"
                    ? "border-blue-600 bg-blue-50/70 ring-1 ring-blue-600"
                    : "border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50/30"
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-blue-600">
                  <span>Waiting Time Entries</span>
                  {flagCode === "WAITING_TIME_ENTRIES" && (
                    <span className="text-[11px] font-semibold text-blue-700">Filtered</span>
                  )}
                </div>
                <div className="mt-1 text-2xl font-bold tabular-nums text-blue-700">{queueCounts.waitTe}</div>
              </button>
            </div>

            {/* Filter Bar */}
            <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-white p-4 shadow-sm">
              <input
                type="text"
                placeholder="Search ticket #, title, company..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-60 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              />
              <select
                value={resourceId}
                onChange={(e) => setResourceId(e.target.value)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              >
                <option value="">All Engineers</option>
                {(filters?.resources ?? []).map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
              <select
                value={queueId}
                onChange={(e) => setQueueId(e.target.value)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              >
                <option value="">All Queues</option>
                {(filters?.queues ?? []).map((q) => (
                  <option key={q.id} value={q.id}>{q.name}</option>
                ))}
              </select>
              <select
                value={statusId}
                onChange={(e) => setStatusId(e.target.value)}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              >
                <option value="">All Statuses</option>
                {(filters?.statuses ?? []).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
              <select
                value={flagCode}
                onChange={(e) => {
                  setStaleOnly(false);
                  setFlagCode(e.target.value);
                }}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
              >
                <option value="">All Flags</option>
                {(filters?.flag_codes ?? []).map((fc) => (
                  <option key={fc} value={fc}>{fc}</option>
                ))}
              </select>
              <label className="flex items-center gap-1.5 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={onlyFlagged}
                  onChange={(e) => setOnlyFlagged(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Flagged Only
              </label>
              <a
                href={`/api/export/action-queue.csv?only_flagged=${onlyFlagged}`}
                className="ml-auto rounded-md border border-slate-300 bg-slate-100 px-3 py-1.5 text-sm font-medium hover:bg-slate-200"
              >
                Export CSV
              </a>
            </div>

            {/* Table */}
            <div className="overflow-x-auto rounded-lg border bg-white shadow-sm">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-100 text-left text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Ticket</th>
                    <th className="px-4 py-3">Company / Title</th>
                    <th className="px-4 py-3">Owner</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Stale / Age</th>
                    <th className="px-4 py-3">Last SC End</th>
                    <th className="px-4 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <span>Flags &amp; Reasons</span>
                        <button
                          type="button"
                          onClick={() => setTab("rules")}
                          className="font-medium normal-case text-blue-700 hover:underline whitespace-nowrap"
                        >
                          Rule guide
                        </button>
                      </div>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500">Loading action queue...</td></tr>
                  ) : filteredQueue.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500">No tickets match the current filters.</td></tr>
                  ) : (
                    filteredQueue.map((r) => (
                      <tr
                        key={r.ticket_id}
                        onClick={() => openTimeline(r.ticket_id)}
                        className="cursor-pointer transition hover:bg-blue-50/50"
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-semibold text-blue-700">
                          {r.ticket_number}
                          <div className="text-xs font-normal text-slate-500">{r.queue}</div>
                        </td>
                        <td className="max-w-xs px-4 py-3">
                          <div className="font-medium text-slate-900">{r.company}</div>
                          <div className="truncate text-xs text-slate-600">{r.title}</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <div>{r.owner}</div>
                          {(r.secondary_owners ?? []).length > 0 && (
                            <div className="text-xs text-slate-400">2nd: {(r.secondary_owners ?? []).join(", ")}</div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800">
                            {r.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <span className={`font-semibold ${r.is_stale ? "text-red-600" : "text-slate-700"}`}>
                            {r.stale_biz_days}d
                          </span>
                          <div className="text-xs text-slate-400">{r.biz_days_in_status}d in status</div>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">
                          {fmtDate(r.latest_service_call_end)}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-col gap-1">
                            {(r.flags ?? []).map((f, i) => (
                              <div key={i} className={`rounded border px-2 py-1 text-xs ${badgeStyle(f.severity)}`}>
                                <span className="font-bold">{f.code}:</span> {f.message}
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: DEPARTMENT SCORECARD */}
        {tab === "department" && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">Department Scorecard ({days}-Day Window)</h2>
              <div className="inline-flex rounded-md border bg-white p-1 shadow-sm">
                {([30, 90] as const).map((d) => (
                  <button
                    key={d}
                    onClick={() => setDays(d)}
                    className={`rounded px-3 py-1 text-sm font-medium ${days === d ? "bg-blue-600 text-white" : "text-slate-600"}`}
                  >
                    {d} Days {d === 30 ? "(Monthly)" : "(Quarterly)"}
                  </button>
                ))}
              </div>
            </div>

            {dept && (
              <>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
                  <div className="rounded-lg border bg-white p-4 shadow-sm">
                    <div className="text-xs text-slate-500">Tickets Created</div>
                    <div className="mt-1 text-3xl font-bold">{dept.creation_count}</div>
                  </div>
                  <div className="rounded-lg border bg-white p-4 shadow-sm">
                    <div className="text-xs text-slate-500">First Response (Avg / Median)</div>
                    <div className="mt-1 text-2xl font-bold">
                      {dept.first_response.avg_biz_hrs ?? "—"}h / {dept.first_response.median_biz_hrs ?? "—"}h
                    </div>
                    <div className="mt-1 text-xs text-emerald-700">
                      {dept.first_response.within_1_biz_day_pct ?? "—"}% within 1 biz day
                    </div>
                  </div>
                  <div className="rounded-lg border bg-white p-4 shadow-sm">
                    <div className="text-xs text-slate-500">Completion (Avg / Median)</div>
                    <div className="mt-1 text-2xl font-bold">
                      {dept.completion.avg_biz_hrs ?? "—"}h / {dept.completion.median_biz_hrs ?? "—"}h
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      {dept.completion.completed_count} completed ({dept.completion.reopened_tickets_in_window} reopened)
                    </div>
                  </div>
                  <div className="rounded-lg border bg-white p-4 shadow-sm">
                    <div className="text-xs text-slate-500">Current Open Stale Rate</div>
                    <div className="mt-1 text-3xl font-bold text-red-600">{dept.current_open_health.stale_rate_pct}%</div>
                    <div className="mt-1 text-xs text-slate-500">
                      {dept.current_open_health.stale_count} stale of {dept.current_open_health.open_count} open
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  {/* Delay Breakdown */}
                  <div className="rounded-lg border bg-white p-5 shadow-sm">
                    <h3 className="font-semibold">Delay Breakdown (Tracked Business Hours)</h3>
                    <div className="mt-3 flex gap-6 text-sm">
                      <div>
                        <span className="text-slate-500">On Us:</span>{" "}
                        <strong className="text-red-700">{dept.delay_breakdown.on_us_total_biz_hrs} biz hrs</strong>
                      </div>
                      <div>
                        <span className="text-slate-500">External Wait:</span>{" "}
                        <strong className="text-amber-700">{dept.delay_breakdown.external_total_biz_hrs} biz hrs</strong>
                      </div>
                    </div>
                    <div className="mt-4 space-y-2">
                      {Object.entries(dept?.delay_breakdown?.by_status_biz_hrs ?? {}).map(([st, hrs]) => (
                        <div key={st} className="flex items-center justify-between border-b pb-1 text-sm">
                          <span>{st}</span>
                          <span className="font-mono font-medium">{hrs} hrs</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Creation by Queue */}
                  <div className="rounded-lg border bg-white p-5 shadow-sm">
                    <h3 className="font-semibold">Ticket Creation by Queue</h3>
                    <div className="mt-4 space-y-2">
                      {Object.entries(dept?.creation_by_queue ?? {}).map(([q, cnt]) => {
                        const pct = dept.creation_count ? Math.round((100 * cnt) / dept.creation_count) : 0;
                        return (
                          <div key={q} className="space-y-1 text-sm">
                            <div className="flex justify-between">
                              <span>{q}</span>
                              <span className="font-medium">{cnt} ({pct}%)</span>
                            </div>
                            <div className="h-2 w-full rounded bg-slate-100">
                              <div className="h-2 rounded bg-blue-600" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 3: TECHNICIAN SCORECARDS */}
        {tab === "technicians" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold">Technician Performance Scorecard ({days}-Day Historical Ownership)</h2>
                <p className="text-xs text-slate-500">
                  Attributed fairly to whoever was Primary Engineer at the time of each response, transition, or daily snapshot.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="inline-flex rounded-md border bg-white p-1 shadow-sm">
                  {([30, 90] as const).map((d) => (
                    <button
                      key={d}
                      onClick={() => setDays(d)}
                      className={`rounded px-3 py-1 text-sm font-medium ${days === d ? "bg-blue-600 text-white" : "text-slate-600"}`}
                    >
                      {d} Days
                    </button>
                  ))}
                </div>
                <a
                  href={`/api/export/technicians.csv?days=${days}`}
                  className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium shadow-sm hover:bg-slate-50"
                >
                  Export CSV ({days}d)
                </a>
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border bg-white shadow-sm">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-100 text-left text-xs font-semibold uppercase text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Technician</th>
                    <th className="px-3 py-3 text-right">Touched</th>
                    <th className="px-3 py-3 text-right">Hrs Logged</th>
                    <th className="px-3 py-3 text-right">FR Count</th>
                    <th className="px-3 py-3 text-right">Avg FR (h)</th>
                    <th className="px-3 py-3 text-right">FR &le;1d %</th>
                    <th className="px-3 py-3 text-right">Stale Days</th>
                    <th className="px-3 py-3 text-right">Keep-Alive</th>
                    <th className="px-3 py-3 text-right">Drift Days</th>
                    <th className="px-3 py-3 text-right">Wait TE Days</th>
                    <th className="px-3 py-3 text-right">Stale / Open Now</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr><td colSpan={11} className="px-4 py-8 text-center text-slate-500">Loading technician metrics...</td></tr>
                  ) : (
                    techs.map((t) => (
                      <tr key={t.resource_id} className="hover:bg-slate-50">
                        <td className="px-4 py-3 font-semibold">{t.name}</td>
                        <td className="px-3 py-3 text-right">{t.tickets_touched}</td>
                        <td className="px-3 py-3 text-right font-mono">{t.hours_logged}</td>
                        <td className="px-3 py-3 text-right">{t.first_responses_count}</td>
                        <td className="px-3 py-3 text-right">{t.avg_first_response_biz_hrs ?? "—"}</td>
                        <td className="px-3 py-3 text-right">
                          {t.first_response_sla_pct !== null ? `${t.first_response_sla_pct}%` : "—"}
                        </td>
                        <td className="px-3 py-3 text-right font-semibold text-red-600">{t.stale_ticket_days}</td>
                        <td className="px-3 py-3 text-right text-purple-700">{t.keep_alive_days}</td>
                        <td className="px-3 py-3 text-right text-amber-700">{t.schedule_drift_days}</td>
                        <td className="px-3 py-3 text-right text-blue-700">{t.waiting_time_entry_days}</td>
                        <td className="px-3 py-3 text-right font-medium">
                          <span className={t.current_stale_count > 0 ? "text-red-600" : "text-slate-600"}>
                            {t.current_stale_count}
                          </span>{" "}
                          / {t.current_open_count}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 4: RULES & FLAGS REFERENCE */}
        {tab === "rules" && (
          <RulesReferenceSection
            onFilterQueueByFlag={(code) => {
              setStaleOnly(false);
              setFlagCode(code);
              setOnlyFlagged(true);
              setTab("queue");
            }}
          />
        )}

        {/* TAB 5: RELEASE NOTES */}
        {tab === "releases" && <ReleaseNotesSection />}
      </main>

      {/* TICKET TIMELINE SLIDE-OVER DRAWER */}
      {(selectedTimeline || drawerLoading) && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={() => setSelectedTimeline(null)}>
          <div
            className="h-full w-full max-w-2xl overflow-y-auto bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {drawerLoading || !selectedTimeline ? (
              <div className="py-12 text-center text-slate-500">Loading timeline...</div>
            ) : (
              <div className="space-y-5">
                <div className="flex items-start justify-between border-b pb-4">
                  <div>
                    <div className="text-sm font-bold text-blue-700">{selectedTimeline.ticket_number}</div>
                    <h2 className="text-lg font-bold">{selectedTimeline.title}</h2>
                    <p className="mt-1 text-xs text-slate-500">
                      {selectedTimeline.company} • {selectedTimeline.queue} • Status: <strong>{selectedTimeline.status}</strong> • Owner: <strong>{selectedTimeline.owner}</strong>
                    </p>
                    <p className="mt-1 text-xs text-slate-500">
                      First Response: <strong>{selectedTimeline.first_response_biz_hrs !== null ? `${selectedTimeline.first_response_biz_hrs} biz hrs` : "None yet"}</strong>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openBugModal(selectedTimeline.ticket_number)}
                      className="whitespace-nowrap rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Report Bug
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedTimeline(null)}
                      className="rounded border border-slate-300 px-2.5 py-1 text-sm hover:bg-slate-100"
                    >
                      Close
                    </button>
                  </div>
                </div>

                {(selectedTimeline.flags ?? []).length > 0 && (
                  <div className="space-y-1.5">
                    {(selectedTimeline.flags ?? []).map((f, i) => (
                      <div key={i} className={`rounded border px-3 py-2 text-xs ${badgeStyle(f.severity)}`}>
                        <strong>{f.code}:</strong> {f.message}
                      </div>
                    ))}
                  </div>
                )}

                <h3 className="text-sm font-bold uppercase tracking-wide text-slate-500">Chronological Timeline</h3>
                <div className="space-y-3">
                  {(selectedTimeline.events ?? []).map((ev, idx) => (
                    <div
                      key={idx}
                      className={`rounded-md border p-3 text-sm ${
                        ev.type === "SYSTEM_NOTE"
                          ? "border-slate-100 bg-slate-50 text-slate-400"
                          : ev.type === "TIME_ENTRY"
                          ? "border-emerald-200 bg-emerald-50/40"
                          : ev.type === "SERVICE_CALL"
                          ? "border-blue-200 bg-blue-50/40"
                          : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold">
                          [{ev.type}] {ev.actor}
                        </span>
                        <span className="text-slate-500">{fmtDate(ev.timestamp)}</span>
                      </div>
                      <div className="mt-1 font-medium">{ev.summary}</div>
                      {ev.detail && (
                        <div className="mt-1 whitespace-pre-wrap text-xs text-slate-600">{ev.detail}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      <BugReportModal
        open={bugModalOpen}
        onClose={() => setBugModalOpen(false)}
        defaultTicketNumber={bugDefaultTicket}
        pageContext={
          tab === "queue"
            ? "Daily Action Queue"
            : tab === "department"
            ? "Department Scorecard"
            : tab === "technicians"
            ? "Technician Scorecard"
            : tab === "rules"
            ? "Rules & Flags"
            : "Release Notes"
        }
      />
    </div>
  );
}
