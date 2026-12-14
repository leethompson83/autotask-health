"use client";

import { useMemo, useState } from "react";
import {
  AUTOMATED_NOTE_TYPE_IDS,
  REOPEN_STATUS_IDS,
  SC_CANCELED_STATUS_IDS,
  STATUS_RULES,
  StatusBucket,
  SYSTEM_RESOURCE_IDS,
} from "@/lib/rulesConfig";

type FlagSeverity = "HIGH" | "STALE" | "MEDIUM" | "WARNING";

interface FlagDefinition {
  code: string;
  severity: FlagSeverity;
  weight: number;
  title: string;
  trigger: string;
  example: string;
  resolution: string;
  marksStale: boolean;
}

const FLAG_DEFINITIONS: FlagDefinition[] = [
  {
    code: "KEEP_ALIVE_LOOP",
    severity: "HIGH",
    weight: 100,
    title: "Repetitive 0-hour follow-up loop",
    trigger:
      "2 or more consecutive non-internal human notes posted after the last substantive time entry (>= 0.1 hrs), spanning at least 0.5 business days, where either 2+ notes match outreach phrasing (voicemail, email, checking in, no answer) OR consecutive note similarity is >= 65%.",
    example:
      "5 consecutive 0-hour follow-up notes across 13.0 business days without logged work (similarity 85%).",
    resolution:
      "Log substantive technical work (>= 0.1 hrs), escalate to the account manager/client contact, or move toward closeout rather than posting another check-in note.",
    marksStale: true,
  },
  {
    code: "STALE_STATUS",
    severity: "STALE",
    weight: 60,
    title: "Exceeded status business-day limit",
    trigger:
      "Business days elapsed since the latest progress anchor (ticket creation, >= 0.1 hr time entry, or human note) exceeds the status stale limit (1.0d–5.0d depending on status).",
    example: "In 'Needs to be Rescheduled' for 3.5 business days (limit: 1.0).",
    resolution:
      "Perform substantive work, post a meaningful human update, or transition the ticket to the accurate next workflow status.",
    marksStale: true,
  },
  {
    code: "SCHEDULE_DRIFT",
    severity: "STALE",
    weight: 60,
    title: "Scheduled status without valid future Service Call",
    trigger:
      "Ticket status is 'Scheduled' (10) or 'Rescheduled' (24) and either has no active (non-canceled) Service Call at all, or the latest Service Call ended more than 1.0 business day ago with no future call booked.",
    example: "Latest Service Call ended 1.5 business days ago; status still 'Rescheduled'.",
    resolution:
      "Book a new future Service Call, log the completed visit's time entry, or move the ticket out of Scheduled/Rescheduled.",
    marksStale: true,
  },
  {
    code: "WAITING_TIME_ENTRIES",
    severity: "STALE",
    weight: 60,
    title: "Stuck waiting on technician time entry",
    trigger:
      "Ticket is in 'Waiting Time Entries' (status ID 26) and business days since last progress exceeds 1.0 business day.",
    example: "In 'Waiting Time Entries' for 2.3 business days (limit: 1.0).",
    resolution:
      "Submit the missing time entry for completed work and move the ticket to Complete or the next active status.",
    marksStale: true,
  },
  {
    code: "REOPENED_AFTER_COMPLETE",
    severity: "MEDIUM",
    weight: 30,
    title: "Ticket reopened after completion",
    trigger:
      "Ticket has previously been completed (reopened_count > 0) and is currently in 'Customer Note Added' (19) or 'Reopened for Modification' (21).",
    example: "Ticket reopened after completion (1x).",
    resolution:
      "Review why the ticket returned after closeout, address the remaining gap, or open a new ticket if it is a separate issue.",
    marksStale: false,
  },
  {
    code: "MISMATCH_WAIT_CUST",
    severity: "MEDIUM",
    weight: 30,
    title: "Outreach logged while still In Progress",
    trigger:
      "Ticket status is 'In Progress' (8) and the latest human note matches customer outreach or voicemail phrasing (e.g., left voicemail, sent email, called no answer, following up).",
    example: "Latest note indicates customer outreach/voicemail, but status is still 'In Progress'.",
    resolution:
      "Switch status to 'Waiting Customer' (7) so delay time is accurately attributed to External Wait instead of On Us.",
    marksStale: false,
  },
  {
    code: "MISMATCH_SCHEDULED",
    severity: "MEDIUM",
    weight: 30,
    title: "Note mentions scheduling without Scheduled status / call",
    trigger:
      "Latest human note contains scheduling phrasing ('scheduled for/with/on', 'booked for/with/on', 'appointment set'), but ticket is not in 'Scheduled'/'Rescheduled' and has no future Service Call.",
    example:
      "Latest note mentions scheduling work, but status is not 'Scheduled' or lacks a future Service Call.",
    resolution:
      "Create the corresponding Autotask Service Call and update ticket status to 'Scheduled' (10) or 'Rescheduled' (24).",
    marksStale: false,
  },
  {
    code: "WARN_AGING",
    severity: "WARNING",
    weight: 10,
    title: "Approaching status stale threshold",
    trigger:
      "Business days since last progress has passed the status warning threshold (1.0d for approval statuses, 3.0d for Waiting Customer/Materials/Vendor) but has not yet breached the stale limit.",
    example: "In 'Waiting Customer' for 4.2 business days (approaching 5.0-day limit).",
    resolution:
      "Follow up proactively before the ticket crosses into stale status on the next business day.",
    marksStale: false,
  },
];

const SEVERITY_STYLE: Record<FlagSeverity, string> = {
  HIGH: "bg-red-100 text-red-800 border-red-200",
  STALE: "bg-red-50 text-red-800 border-red-200",
  MEDIUM: "bg-amber-100 text-amber-800 border-amber-200",
  WARNING: "bg-yellow-50 text-yellow-800 border-yellow-200",
};

const BUCKET_LABEL: Record<StatusBucket, string> = {
  ON_US: "On Us",
  EXTERNAL_WAIT: "External Wait",
  DONE: "Done (Exempt)",
};

const BUCKET_TEXT_COLOR: Record<StatusBucket, string> = {
  ON_US: "text-red-700",
  EXTERNAL_WAIT: "text-amber-700",
  DONE: "text-emerald-700",
};

interface RulesReferenceSectionProps {
  onFilterQueueByFlag: (flagCode: string) => void;
}

export function RulesReferenceSection({ onFilterQueueByFlag }: RulesReferenceSectionProps) {
  const [severityFilter, setSeverityFilter] = useState<"ALL" | FlagSeverity>("ALL");
  const [bucketFilter, setBucketFilter] = useState<"ALL" | StatusBucket>("ALL");
  const [statusSearch, setStatusSearch] = useState("");

  const filteredFlags = useMemo(() => {
    if (severityFilter === "ALL") return FLAG_DEFINITIONS;
    return FLAG_DEFINITIONS.filter((f) => f.severity === severityFilter);
  }, [severityFilter]);

  const sortedStatusRules = useMemo(() => {
    const bucketOrder: Record<StatusBucket, number> = { ON_US: 0, EXTERNAL_WAIT: 1, DONE: 2 };
    const q = statusSearch.trim().toLowerCase();
    return Object.values(STATUS_RULES)
      .filter((r) => (bucketFilter === "ALL" ? true : r.bucket === bucketFilter))
      .filter(
        (r) =>
          !q ||
          r.name.toLowerCase().includes(q) ||
          String(r.statusId).includes(q)
      )
      .sort((a, b) => {
        const bo = bucketOrder[a.bucket] - bucketOrder[b.bucket];
        if (bo !== 0) return bo;
        const sa = a.staleBizDays ?? 999;
        const sb = b.staleBizDays ?? 999;
        if (sa !== sb) return sa - sb;
        return a.name.localeCompare(b.name);
      });
  }, [bucketFilter, statusSearch]);

  function emittedFlagLabel(statusId: number, bucket: StatusBucket, requiresSc: boolean, warn: number | null) {
    if (bucket === "DONE") return "None (Closed)";
    if (requiresSc) return "SCHEDULE_DRIFT";
    if (statusId === 26) return "WAITING_TIME_ENTRIES";
    if (warn !== null) return "WARN_AGING -> STALE_STATUS";
    return "STALE_STATUS";
  }

  return (
    <div className="space-y-8">
      {/* Intro Heading */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Health Rules, Thresholds &amp; Flag Definitions</h2>
          <p className="mt-1 text-sm text-slate-600">
            Exact business-day limits, detection criteria, and priority scoring used by the local rule engine to flag open tickets.
          </p>
        </div>
        <div className="text-xs text-slate-500 tabular-nums">
          {Object.keys(STATUS_RULES).length} configured statuses · {FLAG_DEFINITIONS.length} active flag rules
        </div>
      </div>

      {/* Section 1: Core Engine Mechanics */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Business-Hours Clock</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            All aging thresholds count <strong className="font-semibold text-slate-900">business days</strong> in{" "}
            <span className="font-mono text-xs text-slate-800">America/Chicago</span>: Monday through Friday,{" "}
            <span className="tabular-nums font-medium text-slate-900">8:00 AM – 5:00 PM CT</span>{" "}
            (<span className="tabular-nums">9.0</span> hours = <span className="tabular-nums">1.0</span> business day).
            Weekends and dates in <span className="font-mono text-xs">company_holidays</span> do not accrue aging time.
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">What Resets the Clock</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Progress resets only on a <strong className="font-semibold text-slate-900">substantive time entry</strong>{" "}
            (<span className="tabular-nums font-medium text-slate-900">&ge; 0.1 hrs</span> logged) or a{" "}
            <strong className="font-semibold text-slate-900">human ticket note</strong>. Automated system notifications
            and workflow alerts are filtered out so they cannot mask stale tickets.
          </p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Priority Severity Score</h3>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            The Action Queue sorts highest-risk tickets first by summing active flag weights plus{" "}
            <span className="font-mono text-xs text-slate-800">round(stale_days &times; 10)</span>:
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700 tabular-nums">
            <span>
              <strong className="text-red-700">HIGH</strong> +100
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              <strong className="text-red-600">STALE</strong> +60
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              <strong className="text-amber-700">MEDIUM</strong> +30
            </span>
            <span aria-hidden="true" className="text-slate-300">·</span>
            <span>
              <strong className="text-yellow-700">WARNING</strong> +10
            </span>
          </div>
        </div>
      </div>

      {/* Section 2: Flag Definitions */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">Flags &amp; Trigger Reasons</h3>
            <p className="text-xs text-slate-500">
              Every flag code shown in the Daily Action Queue, what triggers it, and how to resolve it.
            </p>
          </div>
          <div className="inline-flex rounded-md border border-slate-200 bg-white p-1">
            {(["ALL", "HIGH", "STALE", "MEDIUM", "WARNING"] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`whitespace-nowrap rounded px-3 py-1 text-xs font-medium transition ${
                  severityFilter === sev
                    ? "bg-blue-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                {sev === "ALL" ? "All Severities" : sev}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
          <div className="divide-y divide-slate-200">
            {filteredFlags.map((flag) => (
              <div
                key={flag.code}
                className="grid grid-cols-1 gap-4 p-5 lg:grid-cols-12 lg:items-start"
              >
                {/* Left column: Flag code, severity, score */}
                <div className="space-y-2 lg:col-span-3">
                  <div className={`inline-block rounded border px-2.5 py-1 font-mono text-xs font-bold ${SEVERITY_STYLE[flag.severity]}`}>
                    {flag.code}
                  </div>
                  <div className="text-sm font-semibold text-slate-900">{flag.title}</div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                    <span>Severity: {flag.severity}</span>
                    <span aria-hidden="true">·</span>
                    <span>Weight: +{flag.weight}</span>
                    <span aria-hidden="true">·</span>
                    <span>{flag.marksStale ? "Marks ticket stale" : "Advisory flag"}</span>
                  </div>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => onFilterQueueByFlag(flag.code)}
                      className="text-xs font-medium text-blue-700 hover:text-blue-900 hover:underline whitespace-nowrap"
                    >
                      Filter queue for this flag &rarr;
                    </button>
                  </div>
                </div>

                {/* Middle column: Trigger condition & Example */}
                <div className="space-y-2.5 lg:col-span-6">
                  <div>
                    <div className="text-xs font-semibold text-slate-500">Trigger Condition</div>
                    <p className="mt-0.5 text-sm leading-relaxed text-slate-700">{flag.trigger}</p>
                  </div>
                  <div className={`rounded border px-3 py-2 text-xs ${SEVERITY_STYLE[flag.severity]}`}>
                    <span className="font-bold">{flag.code}:</span> {flag.example}
                  </div>
                </div>

                {/* Right column: Resolution guidance */}
                <div className="lg:col-span-3">
                  <div className="text-xs font-semibold text-slate-500">Recommended Action</div>
                  <p className="mt-0.5 text-sm leading-relaxed text-slate-600">{flag.resolution}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Section 3: Status Threshold Matrix */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">Days Until Flagged by Autotask Status</h3>
            <p className="text-xs text-slate-500">
              Thresholds are evaluated in business days since last substantive work or human note (except Service Call statuses, which check Service Call end date).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={statusSearch}
              onChange={(e) => setStatusSearch(e.target.value)}
              placeholder="Filter status name or ID..."
              className="w-52 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900"
            />
            <div className="inline-flex rounded-md border border-slate-200 bg-white p-1">
              {(
                [
                  ["ALL", "All"],
                  ["ON_US", "On Us"],
                  ["EXTERNAL_WAIT", "External Wait"],
                  ["DONE", "Done"],
                ] as const
              ).map(([bucket, label]) => (
                <button
                  key={bucket}
                  type="button"
                  onClick={() => setBucketFilter(bucket)}
                  className={`whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition ${
                    bucketFilter === bucket
                      ? "bg-blue-600 text-white"
                      : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-100 text-left text-xs font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">ID</th>
                <th className="px-4 py-3">Delay Bucket</th>
                <th className="px-4 py-3 text-right">Warn After</th>
                <th className="px-4 py-3 text-right">Stale Limit</th>
                <th className="px-4 py-3">Future Service Call</th>
                <th className="px-4 py-3">Flags Triggered</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sortedStatusRules.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">
                    No statuses match that filter.
                  </td>
                </tr>
              ) : (
                sortedStatusRules.map((r) => (
                  <tr key={r.statusId} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">{r.name}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-500 tabular-nums">
                      {r.statusId}
                    </td>
                    <td className={`px-4 py-3 text-xs font-semibold ${BUCKET_TEXT_COLOR[r.bucket]}`}>
                      {BUCKET_LABEL[r.bucket]}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                      {r.warnBizDays !== null ? `${r.warnBizDays.toFixed(1)} biz days` : "—"}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {r.staleBizDays !== null ? `${r.staleBizDays.toFixed(1)} biz days` : "Exempt"}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-700">
                      {r.requiresFutureServiceCall ? (
                        <span className="font-semibold text-blue-700">Required</span>
                      ) : (
                        <span className="text-slate-400">Not required</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {emittedFlagLabel(r.statusId, r.bucket, r.requiresFutureServiceCall, r.warnBizDays)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 4: Phrase Patterns & Engine Exclusions */}
      <section className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Note Text &amp; Similarity Patterns</h3>
          <dl className="mt-3 space-y-3 text-sm">
            <div>
              <dt className="text-xs font-semibold text-slate-500">Outreach / Keep-Alive Phrases</dt>
              <dd className="mt-1 text-slate-700">
                Matches phrases such as{" "}
                <span className="font-mono text-xs text-slate-800">
                  left voicemail / vm / message, sent email, emailed user/client/customer, called no answer, following up, follow-up, checking in, touching base, any update?, pinged user/client
                </span>
                .
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-slate-500">Scheduling Phrases</dt>
              <dd className="mt-1 text-slate-700">
                Matches{" "}
                <span className="font-mono text-xs text-slate-800">
                  scheduled for/with/on, booked for/with/on, appointment set
                </span>{" "}
                to trigger <span className="font-mono text-xs font-semibold">MISMATCH_SCHEDULED</span> when no future Service Call is linked.
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-slate-500">Internal Team Notes</dt>
              <dd className="mt-1 text-slate-700">
                Notes with Autotask Publish level <span className="font-mono text-xs">Internal Team (2)</span> are excluded from{" "}
                <span className="font-mono text-xs font-semibold">KEEP_ALIVE_LOOP</span> outreach detection so internal handoffs are not penalized.
              </dd>
            </div>
          </dl>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">Exclusions &amp; Automated Noise Filters</h3>
          <dl className="mt-3 space-y-3 text-sm">
            <div>
              <dt className="text-xs font-semibold text-slate-500">Default Excluded Queues</dt>
              <dd className="mt-1 text-slate-700">
                Internal, Sales/Projects, Purchasing, and PurchasingComplete (configurable via{" "}
                <span className="font-mono text-xs">EXCLUDED_QUEUES</span>).
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-slate-500">Ignored Automated Notes</dt>
              <dd className="mt-1 text-slate-700 tabular-nums">
                System resource IDs <span className="font-mono text-xs">{[...SYSTEM_RESOURCE_IDS].join(", ")}</span>,
                automated note type IDs{" "}
                <span className="font-mono text-xs">{[...AUTOMATED_NOTE_TYPE_IDS].join(", ")}</span>, and type-2 notes titled{" "}
                <span className="font-mono text-xs">&quot;Service Desk Notification...&quot;</span>.
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-slate-500">Service Call &amp; Reopen IDs</dt>
              <dd className="mt-1 text-slate-700 tabular-nums">
                Canceled Service Call statuses{" "}
                <span className="font-mono text-xs">{[...SC_CANCELED_STATUS_IDS].join(", ")}</span> are ignored.
                Reopen tracking watches transitions back into status IDs{" "}
                <span className="font-mono text-xs">{[...REOPEN_STATUS_IDS].join(", ")}</span> after completion.
              </dd>
            </div>
          </dl>
        </div>
      </section>
    </div>
  );
}
