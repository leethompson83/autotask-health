import { businessMinutesBetween } from "./businessHours";
import {
  isDevPostgresInCooldown,
  isPostgresConfigured,
  isPostgresConnectionError,
  markDevPostgresUnreachable,
} from "./db";
import { getDataset, getStatusPicklist } from "./mockStore";
import {
  fetchActionQueueFromPg,
  fetchDepartmentScorecardFromPg,
  fetchFilterOptionsFromPg,
  fetchTechnicianScorecardFromPg,
  fetchTicketTimelineFromPg,
  persistDailySnapshotsToPg,
  persistTicketTransitionToPg,
} from "./pgRepository";
import { DONE_STATUS_IDS, FLAG_CODES, STATUS_RULES } from "./rulesConfig";
import { evaluateTicketHealth } from "./rulesEngine";

async function withPgFallback<T>(pgFn: () => Promise<T>, fallbackFn: () => T): Promise<T> {
  if (!isPostgresConfigured() || isDevPostgresInCooldown()) {
    return fallbackFn();
  }
  try {
    return await pgFn();
  } catch (err) {
    if (process.env.NODE_ENV !== "production" && isPostgresConnectionError(err)) {
      markDevPostgresUnreachable();
      return fallbackFn();
    }
    throw err;
  }
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export async function getFilterOptions() {
  return withPgFallback(fetchFilterOptionsFromPg, () => {
    const ds = getDataset();
    return {
      queues: ds.queues.map((q) => ({ id: q.id, name: q.name })),
      statuses: getStatusPicklist(),
      resources: ds.resources
        .filter((r) => r.isActive && !r.isSystemAccount)
        .map((r) => ({ id: r.id, name: r.name })),
      companies: ds.companies.map((c) => ({ id: c.id, name: c.name })),
      flag_codes: [...FLAG_CODES],
    };
  });
}

export interface ActionQueueQuery {
  flagCode?: string | null;
  resourceId?: number | null;
  queueId?: number | null;
  statusId?: number | null;
  companyId?: number | null;
  onlyFlagged?: boolean;
}

export async function getActionQueue(query: ActionQueueQuery = {}) {
  return withPgFallback(
    () => fetchActionQueueFromPg(query),
    () => {
      const now = new Date();
      const ds = getDataset(now);
      const onlyFlagged = query.onlyFlagged ?? true;

      const resourceMap = new Map(ds.resources.map((r) => [r.id, r.name]));
      const companyMap = new Map(ds.companies.map((c) => [c.id, c.name]));
      const queueMap = new Map(ds.queues.map((q) => [q.id, q.name]));

      const openTickets = ds.tickets.filter((t) => {
        if (DONE_STATUS_IDS.has(t.statusId)) return false;
        if (query.resourceId != null && t.assignedResourceId !== query.resourceId) return false;
        if (query.queueId != null && t.queueId !== query.queueId) return false;
        if (query.statusId != null && t.statusId !== query.statusId) return false;
        if (query.companyId != null && t.companyId !== query.companyId) return false;
        return true;
      });

      const rows = [];

      for (const t of openTickets) {
        const tNotes = ds.notes.filter((n) => n.ticketId === t.id);
        const tTes = ds.timeEntries.filter((te) => te.ticketId === t.id);
        const tScs = ds.serviceCalls.filter((sc) => sc.ticketId === t.id);
        const openHist = ds.stateHistory.find((h) => h.ticketId === t.id && h.endedAt === null);
        const statusEnteredAt = openHist ? new Date(openHist.startedAt) : new Date(t.createDate);

        const health = evaluateTicketHealth(t, tNotes, tTes, tScs, statusEnteredAt, ds.holidays, now);

        if (onlyFlagged && health.flags.length === 0) continue;
        if (query.flagCode && !health.flags.some((f) => f.code === query.flagCode)) continue;

        rows.push({
          ticket_id: t.id,
          ticket_number: t.ticketNumber,
          title: t.title,
          company: companyMap.get(t.companyId) ?? "Unknown",
          queue_id: t.queueId,
          queue: (t.queueId !== null ? queueMap.get(t.queueId) : undefined) ?? "Unassigned",
          status_id: t.statusId,
          status: STATUS_RULES[t.statusId]?.name ?? String(t.statusId),
          assigned_resource_id: t.assignedResourceId,
          owner: (t.assignedResourceId !== null ? resourceMap.get(t.assignedResourceId) : undefined) ?? "Unassigned",
          secondary_owners: t.secondaryResourceIds
            .map((id) => resourceMap.get(id))
            .filter((name): name is string => Boolean(name)),
          create_date_ct: t.createDate,
          biz_days_in_status: health.bizDaysInStatus,
          stale_biz_days: health.staleBizDays,
          days_since_progress: health.daysSinceProgress,
          is_stale: health.isStale,
          is_warning: health.isWarning,
          severity_score: health.severityScore,
          last_substantive_work_at: health.lastSubstantiveWorkAt,
          latest_service_call_end: health.latestServiceCallEnd,
          has_future_service_call: health.hasFutureServiceCall,
          flags: health.flags,
        });
      }

      rows.sort((a, b) => b.severity_score - a.severity_score || b.stale_biz_days - a.stale_biz_days);
      return rows;
    }
  );
}

export async function getTicketTimeline(ticketId: number) {
  return withPgFallback(
    () => fetchTicketTimelineFromPg(ticketId),
    () => {
      const now = new Date();
      const ds = getDataset(now);
      const ticket = ds.tickets.find((t) => t.id === ticketId);
      if (!ticket) return null;

      const resourceMap = new Map(ds.resources.map((r) => [r.id, r.name]));
      const companyMap = new Map(ds.companies.map((c) => [c.id, c.name]));
      const queueMap = new Map(ds.queues.map((q) => [q.id, q.name]));

      const tNotes = ds.notes.filter((n) => n.ticketId === ticket.id);
      const tTes = ds.timeEntries.filter((te) => te.ticketId === ticket.id);
      const tScs = ds.serviceCalls.filter((sc) => sc.ticketId === ticket.id);
      const tHist = ds.stateHistory.filter((h) => h.ticketId === ticket.id);
      const openHist = tHist.find((h) => h.endedAt === null);
      const statusEnteredAt = openHist ? new Date(openHist.startedAt) : new Date(ticket.createDate);

      const health = evaluateTicketHealth(ticket, tNotes, tTes, tScs, statusEnteredAt, ds.holidays, now);

      const events: {
        timestamp: string;
        type: string;
        actor: string;
        summary: string;
        detail: string;
        hours: number | null;
      }[] = [
        {
          timestamp: ticket.createDate,
          type: "CREATED",
          actor: "System",
          summary: "Ticket Created",
          detail: `Queue: ${(ticket.queueId !== null ? queueMap.get(ticket.queueId) : undefined) ?? "Unknown"}`,
          hours: null,
        },
      ];

      for (const h of tHist) {
        const ownerName =
          (h.assignedResourceId !== null ? resourceMap.get(h.assignedResourceId) : undefined) ?? "Unassigned";
        events.push({
          timestamp: h.startedAt,
          type: "STATE_CHANGE",
          actor: ownerName,
          summary: `Status changed to ${STATUS_RULES[h.statusId]?.name ?? String(h.statusId)}`,
          detail: `Primary Owner: ${ownerName}`,
          hours: h.businessMinutes ? round2(h.businessMinutes / 60) : null,
        });
      }

      for (const te of tTes) {
        const actor = (te.resourceId !== null ? resourceMap.get(te.resourceId) : undefined) ?? "Unknown";
        events.push({
          timestamp: te.startDateTime || te.dateWorked,
          type: "TIME_ENTRY",
          actor,
          summary: `Time Entry (${te.hoursWorked.toFixed(2)} hrs)`,
          detail: te.summaryNotes,
          hours: te.hoursWorked,
        });
      }

      for (const n of tNotes) {
        const actor = n.isAutomatedSystem
          ? "Autotask Workflow"
          : (n.creatorResourceId !== null ? resourceMap.get(n.creatorResourceId) : undefined) ?? "System / Customer";
        events.push({
          timestamp: n.createDateTime,
          type: n.isAutomatedSystem ? "SYSTEM_NOTE" : "NOTE",
          actor,
          summary: n.title || "Ticket Note (0 hr)",
          detail: n.description,
          hours: 0,
        });
      }

      for (const sc of tScs) {
        events.push({
          timestamp: sc.startDateTime,
          type: "SERVICE_CALL",
          actor: "Dispatch",
          summary: `Service Call (${sc.isCanceled ? "Canceled" : "Scheduled"})`,
          detail: `${sc.description} (${new Date(sc.startDateTime).toLocaleString()} - ${new Date(sc.endDateTime).toLocaleString()})`,
          hours: null,
        });
      }

      events.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

      return {
        ticket_id: ticket.id,
        ticket_number: ticket.ticketNumber,
        title: ticket.title,
        company: companyMap.get(ticket.companyId) ?? "Unknown",
        queue: (ticket.queueId !== null ? queueMap.get(ticket.queueId) : undefined) ?? "Unassigned",
        status: STATUS_RULES[ticket.statusId]?.name ?? String(ticket.statusId),
        owner: (ticket.assignedResourceId !== null ? resourceMap.get(ticket.assignedResourceId) : undefined) ?? "Unassigned",
        first_response_biz_hrs:
          ticket.firstResponseBizMinutes !== null ? round2(ticket.firstResponseBizMinutes / 60) : null,
        flags: health.flags,
        events,
      };
    }
  );
}

export async function getDepartmentScorecard(days: number = 30) {
  return withPgFallback(
    () => fetchDepartmentScorecardFromPg(days),
    () => {
      const now = new Date();
      const cutoff = new Date(now.getTime() - days * 86400_000);
      const ds = getDataset(now);
      const queueMap = new Map(ds.queues.map((q) => [q.id, q.name]));

      const createdTickets = ds.tickets.filter((t) => new Date(t.createDate).getTime() >= cutoff.getTime());
      const completedTickets = ds.tickets.filter(
        (t) => t.completedDate !== null && new Date(t.completedDate).getTime() >= cutoff.getTime()
      );

      const frMins = createdTickets
        .map((t) => t.firstResponseBizMinutes)
        .filter((m): m is number => m !== null);
      const frWithin1Day = frMins.filter((m) => m <= 540).length;

      const compMins = completedTickets.map((t) =>
        businessMinutesBetween(new Date(t.createDate), new Date(t.completedDate!), ds.holidays)
      );

      const delayByStatusMins = new Map<number, number>();
      let onUsMins = 0;
      let externalMins = 0;

      for (const iv of ds.stateHistory) {
        const ivEndDate = iv.endedAt ? new Date(iv.endedAt) : now;
        if (ivEndDate.getTime() < cutoff.getTime()) continue;
        const rule = STATUS_RULES[iv.statusId];
        if (rule?.bucket === "DONE") continue;

        const mins =
          iv.businessMinutes !== null
            ? iv.businessMinutes
            : businessMinutesBetween(
                new Date(Math.max(new Date(iv.startedAt).getTime(), cutoff.getTime())),
                ivEndDate,
                ds.holidays
              );
        if (mins <= 0) continue;

        delayByStatusMins.set(iv.statusId, (delayByStatusMins.get(iv.statusId) ?? 0) + mins);
        if (rule?.bucket === "EXTERNAL_WAIT") {
          externalMins += mins;
        } else {
          onUsMins += mins;
        }
      }

      const byStatusEntries = [...delayByStatusMins.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([sid, mins]) => [STATUS_RULES[sid]?.name ?? String(sid), round2(mins / 60)] as const);

      const openTickets = ds.tickets.filter((t) => !DONE_STATUS_IDS.has(t.statusId));
      let staleCount = 0;
      const flagCounts: Record<string, number> = {};

      for (const t of openTickets) {
        const tNotes = ds.notes.filter((n) => n.ticketId === t.id);
        const tTes = ds.timeEntries.filter((te) => te.ticketId === t.id);
        const tScs = ds.serviceCalls.filter((sc) => sc.ticketId === t.id);
        const openHist = ds.stateHistory.find((h) => h.ticketId === t.id && h.endedAt === null);
        const health = evaluateTicketHealth(
          t,
          tNotes,
          tTes,
          tScs,
          openHist ? new Date(openHist.startedAt) : new Date(t.createDate),
          ds.holidays,
          now
        );
        if (health.isStale) staleCount++;
        for (const f of health.flags) {
          flagCounts[f.code] = (flagCounts[f.code] ?? 0) + 1;
        }
      }

      const byQueueCounts = new Map<string, number>();
      for (const t of createdTickets) {
        const qName = (t.queueId !== null ? queueMap.get(t.queueId) : undefined) ?? "Unassigned";
        byQueueCounts.set(qName, (byQueueCounts.get(qName) ?? 0) + 1);
      }
      const creationByQueue = Object.fromEntries(
        [...byQueueCounts.entries()].sort((a, b) => b[1] - a[1])
      );

      const avgFrHrs = frMins.length ? round2(frMins.reduce((a, b) => a + b, 0) / frMins.length / 60) : null;
      const medFr = median(frMins);
      const medFrHrs = medFr !== null ? round2(medFr / 60) : null;

      const avgCompHrs = compMins.length
        ? round2(compMins.reduce((a, b) => a + b, 0) / compMins.length / 60)
        : null;
      const medComp = median(compMins);
      const medCompHrs = medComp !== null ? round2(medComp / 60) : null;

      return {
        window_days: days,
        creation_count: createdTickets.length,
        creation_by_queue: creationByQueue,
        first_response: {
          measured_count: frMins.length,
          avg_biz_hrs: avgFrHrs,
          median_biz_hrs: medFrHrs,
          within_1_biz_day_pct: frMins.length ? round1((frWithin1Day / frMins.length) * 100) : null,
        },
        delay_breakdown: {
          on_us_total_biz_hrs: round2(onUsMins / 60),
          external_total_biz_hrs: round2(externalMins / 60),
          by_status_biz_hrs: Object.fromEntries(byStatusEntries),
        },
        completion: {
          completed_count: completedTickets.length,
          avg_biz_hrs: avgCompHrs,
          median_biz_hrs: medCompHrs,
          reopened_tickets_in_window: createdTickets.filter((t) => t.reopenedCount > 0).length,
        },
        current_open_health: {
          open_count: openTickets.length,
          stale_count: staleCount,
          stale_rate_pct: openTickets.length ? round1((staleCount / openTickets.length) * 100) : 0,
          flag_counts: flagCounts,
        },
      };
    }
  );
}

export async function getTechnicianScorecard(days: number = 30) {
  return withPgFallback(
    () => fetchTechnicianScorecardFromPg(days),
    () => {
      const now = new Date();
      const cutoff = new Date(now.getTime() - days * 86400_000);
      const cutoffDateStr = cutoff.toISOString().slice(0, 10);
      const ds = getDataset(now);

      const stats = new Map<
        number,
        {
          resource_id: number;
          name: string;
          touchedTicketIds: Set<number>;
          hoursLogged: number;
          frMins: number[];
          frWithin1Day: number;
          inProgHoldMins: number[];
          staleDays: number;
          keepAliveDays: number;
          driftDays: number;
          waitTeDays: number;
          openCount: number;
          staleCount: number;
        }
      >();

      for (const r of ds.resources) {
        if (!r.isActive || r.isSystemAccount) continue;
        stats.set(r.id, {
          resource_id: r.id,
          name: r.name,
          touchedTicketIds: new Set(),
          hoursLogged: 0,
          frMins: [],
          frWithin1Day: 0,
          inProgHoldMins: [],
          staleDays: 0,
          keepAliveDays: 0,
          driftDays: 0,
          waitTeDays: 0,
          openCount: 0,
          staleCount: 0,
        });
      }

      for (const te of ds.timeEntries) {
        if (new Date(te.dateWorked).getTime() < cutoff.getTime()) continue;
        if (te.resourceId === null) continue;
        const s = stats.get(te.resourceId);
        if (!s) continue;
        s.hoursLogged += te.hoursWorked;
        s.touchedTicketIds.add(te.ticketId);
      }

      for (const t of ds.tickets) {
        if (new Date(t.createDate).getTime() < cutoff.getTime()) continue;
        if (t.firstResponseResourceId === null || t.firstResponseBizMinutes === null) continue;
        const s = stats.get(t.firstResponseResourceId);
        if (!s) continue;
        s.frMins.push(t.firstResponseBizMinutes);
        if (t.firstResponseBizMinutes <= 540) s.frWithin1Day++;
        s.touchedTicketIds.add(t.id);
      }

      for (const iv of ds.stateHistory) {
        if (iv.assignedResourceId === null || iv.statusId !== 8) continue;
        const ivEnd = iv.endedAt ? new Date(iv.endedAt) : now;
        if (ivEnd.getTime() < cutoff.getTime()) continue;
        const s = stats.get(iv.assignedResourceId);
        if (!s) continue;
        const mins =
          iv.businessMinutes ??
          businessMinutesBetween(
            new Date(Math.max(new Date(iv.startedAt).getTime(), cutoff.getTime())),
            ivEnd,
            ds.holidays
          );
        if (mins > 0) s.inProgHoldMins.push(mins);
      }

      for (const snap of ds.dailySnapshots) {
        if (snap.snapshotDate < cutoffDateStr || snap.assignedResourceId === null) continue;
        const s = stats.get(snap.assignedResourceId);
        if (!s) continue;
        if (snap.isStale) s.staleDays++;
        if (snap.flagCodes.includes("KEEP_ALIVE_LOOP")) s.keepAliveDays++;
        if (snap.flagCodes.includes("SCHEDULE_DRIFT")) s.driftDays++;
        if (snap.flagCodes.includes("WAITING_TIME_ENTRIES")) s.waitTeDays++;
      }

      for (const t of ds.tickets) {
        if (DONE_STATUS_IDS.has(t.statusId) || t.assignedResourceId === null) continue;
        const s = stats.get(t.assignedResourceId);
        if (!s) continue;
        s.openCount++;
        s.touchedTicketIds.add(t.id);
        const tNotes = ds.notes.filter((n) => n.ticketId === t.id);
        const tTes = ds.timeEntries.filter((te) => te.ticketId === t.id);
        const tScs = ds.serviceCalls.filter((sc) => sc.ticketId === t.id);
        const openHist = ds.stateHistory.find((h) => h.ticketId === t.id && h.endedAt === null);
        const health = evaluateTicketHealth(
          t,
          tNotes,
          tTes,
          tScs,
          openHist ? new Date(openHist.startedAt) : new Date(t.createDate),
          ds.holidays,
          now
        );
        if (health.isStale) s.staleCount++;
      }

      const output = [];
      for (const s of stats.values()) {
        if (s.touchedTicketIds.size === 0 && s.openCount === 0 && s.frMins.length === 0) continue;
        const frCount = s.frMins.length;
        output.push({
          resource_id: s.resource_id,
          name: s.name,
          tickets_touched: s.touchedTicketIds.size,
          hours_logged: round2(s.hoursLogged),
          first_responses_count: frCount,
          avg_first_response_biz_hrs: frCount
            ? round2(s.frMins.reduce((a, b) => a + b, 0) / frCount / 60)
            : null,
          first_response_sla_pct: frCount ? round1((s.frWithin1Day / frCount) * 100) : null,
          avg_in_progress_hold_biz_hrs: s.inProgHoldMins.length
            ? round2(s.inProgHoldMins.reduce((a, b) => a + b, 0) / s.inProgHoldMins.length / 60)
            : null,
          stale_ticket_days: s.staleDays,
          keep_alive_days: s.keepAliveDays,
          schedule_drift_days: s.driftDays,
          waiting_time_entry_days: s.waitTeDays,
          current_open_count: s.openCount,
          current_stale_count: s.staleCount,
        });
      }

      output.sort(
        (a, b) =>
          b.current_stale_count - a.current_stale_count ||
          b.stale_ticket_days - a.stale_ticket_days ||
          a.name.localeCompare(b.name)
      );
      return output;
    }
  );
}

export async function runDailySnapshots(snapshotDate?: string) {
  return withPgFallback(
    () => persistDailySnapshotsToPg(snapshotDate),
    () => {
      const now = new Date();
      const dateStr = snapshotDate ?? now.toISOString().slice(0, 10);
      const ds = getDataset(now);
      const openTickets = ds.tickets.filter((t) => !DONE_STATUS_IDS.has(t.statusId));
      let staleCount = 0;

      for (let i = ds.dailySnapshots.length - 1; i >= 0; i--) {
        if (ds.dailySnapshots[i].snapshotDate === dateStr) {
          ds.dailySnapshots.splice(i, 1);
        }
      }

      for (const t of openTickets) {
        const tNotes = ds.notes.filter((n) => n.ticketId === t.id);
        const tTes = ds.timeEntries.filter((te) => te.ticketId === t.id);
        const tScs = ds.serviceCalls.filter((sc) => sc.ticketId === t.id);
        const openHist = ds.stateHistory.find((h) => h.ticketId === t.id && h.endedAt === null);
        const health = evaluateTicketHealth(
          t,
          tNotes,
          tTes,
          tScs,
          openHist ? new Date(openHist.startedAt) : new Date(t.createDate),
          ds.holidays,
          now
        );
        if (health.isStale) staleCount++;
        ds.dailySnapshots.push({
          snapshotDate: dateStr,
          ticketId: t.id,
          assignedResourceId: t.assignedResourceId,
          statusId: t.statusId,
          isStale: health.isStale,
          flagCodes: health.flags.map((f) => f.code),
        });
      }

      return {
        snapshot_date: dateStr,
        persisted_count: openTickets.length,
        stale_count: staleCount,
      };
    }
  );
}

export async function updateTicketState(params: {
  ticketId: number;
  statusId: number;
  assignedResourceId: number | null;
}) {
  return withPgFallback(
    () => persistTicketTransitionToPg(params),
    () => {
      const now = new Date();
      const ds = getDataset(now);
      const ticket = ds.tickets.find((t) => t.id === params.ticketId);
      if (!ticket) return null;

      const openHist = ds.stateHistory.find((h) => h.ticketId === ticket.id && h.endedAt === null);
      if (openHist) {
        openHist.endedAt = now.toISOString();
        openHist.businessMinutes = businessMinutesBetween(new Date(openHist.startedAt), now, ds.holidays);
      }
      ds.stateHistory.push({
        id: ds.stateHistory.length + 10000,
        ticketId: ticket.id,
        statusId: params.statusId,
        assignedResourceId: params.assignedResourceId,
        startedAt: now.toISOString(),
        endedAt: null,
        businessMinutes: null,
      });

      ticket.statusId = params.statusId;
      ticket.assignedResourceId = params.assignedResourceId;
      ticket.completedDate = DONE_STATUS_IDS.has(params.statusId) ? ticket.completedDate ?? now.toISOString() : null;

      return {
        ticket_id: ticket.id,
        status_id: ticket.statusId,
        assigned_resource_id: ticket.assignedResourceId,
      };
    }
  );
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const escapeCell = (val: unknown): string => {
    const str = val === null || val === undefined ? "" : String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCell(row[h])).join(","));
  }
  return lines.join("\r\n");
}
