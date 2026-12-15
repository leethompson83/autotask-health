import { businessMinutesBetween } from "./businessHours";
import { ensureSchema, ensureSchemaOnce, getPool, queryPg, withTransaction } from "./db";
import { DONE_STATUS_IDS, FLAG_CODES, STATUS_RULES } from "./rulesConfig";
import {
  evaluateTicketHealth,
  ServiceCallRecord,
  TicketNoteRecord,
  TicketRecord,
  TimeEntryRecord,
} from "./rulesEngine";

interface PicklistRow {
  entity_name: string;
  field_name: string;
  value_id: string | number;
  label: string;
  is_active: boolean;
  status_bucket: string | null;
}

interface ResourceRow {
  id: string | number;
  first_name: string | null;
  last_name: string | null;
  is_active: boolean;
  is_system_account: boolean;
}

interface CompanyRow {
  id: string | number;
  company_name: string;
  is_active: boolean;
}

interface TicketRow {
  id: string | number;
  ticket_number: string;
  title: string;
  company_id: string | number | null;
  queue_id: string | number | null;
  status_id: number;
  assigned_resource_id: string | number | null;
  create_date: Date | string;
  completed_date: Date | string | null;
  reopened_count: number | null;
  first_response_resource_id: string | number | null;
  first_response_biz_minutes: number | null;
}

interface NoteRow {
  id: string | number;
  ticket_id: string | number;
  creator_resource_id: string | number | null;
  note_type_id: number | null;
  publish_id: number | null;
  title: string | null;
  description: string | null;
  create_date_time: Date | string;
  is_automated_system: boolean | null;
}

interface TimeEntryRow {
  id: string | number;
  ticket_id: string | number;
  resource_id: string | number | null;
  date_worked: Date | string;
  start_date_time: Date | string | null;
  end_date_time: Date | string | null;
  hours_worked: string | number | null;
  summary_notes: string | null;
}

interface ServiceCallRow {
  id: string | number;
  ticket_id: string | number;
  status_id: number;
  is_canceled: boolean | null;
  start_date_time: Date | string;
  end_date_time: Date | string;
  description: string | null;
}

interface StateHistoryRow {
  id: string | number;
  ticket_id: string | number;
  status_id: number;
  assigned_resource_id: string | number | null;
  started_at: Date | string;
  ended_at: Date | string | null;
  business_minutes: number | null;
}

interface SnapshotRow {
  snapshot_date: Date | string;
  ticket_id: string | number;
  assigned_resource_id: string | number | null;
  status_id: number;
  is_stale: boolean | null;
  flags: unknown;
}

function toNum(v: string | number): number {
  return typeof v === "number" ? v : Number(v);
}

function toOptNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toOptIso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return toIso(v);
}

function formatResourceName(r: { id: string | number; first_name: string | null; last_name: string | null }): string {
  const full = `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim();
  return full || `Resource ${r.id}`;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function extractFlagCodes(flags: unknown): string[] {
  if (!Array.isArray(flags)) return [];
  const codes: string[] = [];
  for (const item of flags) {
    if (typeof item === "string") {
      codes.push(item);
    } else if (item && typeof item === "object" && "code" in item && typeof (item as { code?: unknown }).code === "string") {
      codes.push((item as { code: string }).code);
    }
  }
  return codes;
}

function mapTicketRow(r: TicketRow): TicketRecord {
  return {
    id: toNum(r.id),
    ticketNumber: r.ticket_number,
    title: r.title,
    companyId: toOptNum(r.company_id) ?? -1,
    queueId: toOptNum(r.queue_id),
    statusId: r.status_id,
    assignedResourceId: toOptNum(r.assigned_resource_id),
    secondaryResourceIds: [],
    createDate: toIso(r.create_date),
    completedDate: toOptIso(r.completed_date),
    reopenedCount: r.reopened_count ?? 0,
    firstResponseResourceId: toOptNum(r.first_response_resource_id),
    firstResponseBizMinutes: r.first_response_biz_minutes,
  };
}

function mapNoteRow(r: NoteRow): TicketNoteRecord {
  return {
    id: toNum(r.id),
    ticketId: toNum(r.ticket_id),
    creatorResourceId: toOptNum(r.creator_resource_id),
    noteTypeId: r.note_type_id,
    publishId: r.publish_id,
    title: r.title ?? "",
    description: r.description ?? "",
    createDateTime: toIso(r.create_date_time),
    isAutomatedSystem: Boolean(r.is_automated_system),
  };
}

function mapTimeEntryRow(r: TimeEntryRow): TimeEntryRecord {
  return {
    id: toNum(r.id),
    ticketId: toNum(r.ticket_id),
    resourceId: toOptNum(r.resource_id),
    dateWorked: toIso(r.date_worked),
    startDateTime: toOptIso(r.start_date_time),
    endDateTime: toOptIso(r.end_date_time),
    hoursWorked: Number(r.hours_worked ?? 0),
    summaryNotes: r.summary_notes ?? "",
  };
}

function mapServiceCallRow(r: ServiceCallRow): ServiceCallRecord {
  return {
    id: toNum(r.id),
    ticketId: toNum(r.ticket_id),
    statusId: r.status_id,
    isCanceled: Boolean(r.is_canceled),
    startDateTime: toIso(r.start_date_time),
    endDateTime: toIso(r.end_date_time),
    description: r.description ?? "",
  };
}

async function fetchHolidays(): Promise<Set<string>> {
  const pool = getPool();
  for (const sql of [
    "SELECT holiday_date::text AS d FROM company_holidays",
    "SELECT holiday_date::text AS d FROM holidays",
  ]) {
    try {
      const res = await pool.query<{ d: string }>(sql);
      return new Set(res.rows.map((r) => r.d.slice(0, 10)));
    } catch (err) {
      const code = typeof err === "object" && err !== null && "code" in err ? (err as { code?: string }).code : undefined;
      if (code === "42P01" || code === "42703") {
        continue;
      }
      throw new Error("Database query failed", { cause: err });
    }
  }
  return new Set();
}

async function fetchLookupMaps() {
  const [picklistsRes, resourcesRes, companiesRes] = await Promise.all([
    queryPg<PicklistRow>(
      `SELECT entity_name, field_name, value_id, label, is_active, status_bucket
       FROM autotask_picklists
       WHERE entity_name = $1 AND field_name IN ($2, $3)`,
      ["Tickets", "status", "queueID"],
      "lookup_picklists"
    ),
    queryPg<ResourceRow>(
      `SELECT id, first_name, last_name, is_active, is_system_account
       FROM resources`,
      [],
      "lookup_resources"
    ),
    queryPg<CompanyRow>(
      `SELECT id, company_name, is_active
       FROM companies`,
      [],
      "lookup_companies"
    ),
  ]);

  const statuses = new Map<number, string>();
  const queues = new Map<number, string>();
  for (const p of picklistsRes.rows) {
    const vid = toNum(p.value_id);
    if (p.field_name === "status") statuses.set(vid, p.label);
    if (p.field_name === "queueID") queues.set(vid, p.label);
  }
  for (const rule of Object.values(STATUS_RULES)) {
    if (!statuses.has(rule.statusId)) statuses.set(rule.statusId, rule.name);
  }

  const resources = new Map<number, string>();
  for (const r of resourcesRes.rows) {
    resources.set(toNum(r.id), formatResourceName(r));
  }

  const companies = new Map<number, string>();
  for (const c of companiesRes.rows) {
    companies.set(toNum(c.id), c.company_name);
  }

  return { statuses, queues, resources, companies };
}

async function fetchTicketRelations(ticketIds: number[]) {
  if (ticketIds.length === 0) {
    return {
      notesByTicket: new Map<number, TicketNoteRecord[]>(),
      tesByTicket: new Map<number, TimeEntryRecord[]>(),
      scsByTicket: new Map<number, ServiceCallRecord[]>(),
      openStatusStartByTicket: new Map<number, Date>(),
    };
  }

  const [notesRes, tesRes, scsRes, openHistRes] = await Promise.all([
    queryPg<NoteRow>(
      `SELECT id, ticket_id, creator_resource_id, note_type_id, publish_id, title, description, create_date_time, is_automated_system
       FROM ticket_notes
       WHERE ticket_id = ANY($1::bigint[])
       ORDER BY create_date_time ASC`,
      [ticketIds],
      "relations_ticket_notes"
    ),
    queryPg<TimeEntryRow>(
      `SELECT id, ticket_id, resource_id, date_worked, start_date_time, end_date_time, hours_worked, summary_notes
       FROM time_entries
       WHERE ticket_id = ANY($1::bigint[])
       ORDER BY date_worked ASC`,
      [ticketIds],
      "relations_time_entries"
    ),
    queryPg<ServiceCallRow>(
      `SELECT sc.id, sct.ticket_id, sc.status_id, sc.is_canceled, sc.start_date_time, sc.end_date_time, sc.description
       FROM service_calls sc
       INNER JOIN service_call_tickets sct ON sct.service_call_id = sc.id
       WHERE sct.ticket_id = ANY($1::bigint[])
       ORDER BY sc.start_date_time ASC`,
      [ticketIds],
      "relations_service_calls"
    ),
    queryPg<{ ticket_id: string | number; started_at: Date | string }>(
      `WITH ordered AS (
         SELECT
           id,
           ticket_id,
           status_id,
           assigned_resource_id,
           started_at,
           LAG(status_id) OVER (PARTITION BY ticket_id ORDER BY started_at ASC, id ASC) AS prev_status_id,
           LAG(assigned_resource_id) OVER (PARTITION BY ticket_id ORDER BY started_at ASC, id ASC) AS prev_resource_id
         FROM ticket_state_history
         WHERE ticket_id = ANY($1::bigint[])
       ),
       deduped AS (
         SELECT id, ticket_id, started_at
         FROM ordered
         WHERE prev_status_id IS DISTINCT FROM status_id
            OR prev_resource_id IS DISTINCT FROM assigned_resource_id
       )
       SELECT DISTINCT ON (ticket_id) ticket_id, started_at
       FROM deduped
       ORDER BY ticket_id, started_at DESC, id DESC`,
      [ticketIds],
      "relations_open_state_history"
    ),
  ]);

  const notesByTicket = new Map<number, TicketNoteRecord[]>();
  for (const row of notesRes.rows) {
    const n = mapNoteRow(row);
    const list = notesByTicket.get(n.ticketId) ?? [];
    list.push(n);
    notesByTicket.set(n.ticketId, list);
  }

  const tesByTicket = new Map<number, TimeEntryRecord[]>();
  for (const row of tesRes.rows) {
    const te = mapTimeEntryRow(row);
    const list = tesByTicket.get(te.ticketId) ?? [];
    list.push(te);
    tesByTicket.set(te.ticketId, list);
  }

  const scsByTicket = new Map<number, ServiceCallRecord[]>();
  for (const row of scsRes.rows) {
    const sc = mapServiceCallRow(row);
    const list = scsByTicket.get(sc.ticketId) ?? [];
    list.push(sc);
    scsByTicket.set(sc.ticketId, list);
  }

  const openStatusStartByTicket = new Map<number, Date>();
  for (const row of openHistRes.rows) {
    openStatusStartByTicket.set(toNum(row.ticket_id), new Date(row.started_at));
  }

  return { notesByTicket, tesByTicket, scsByTicket, openStatusStartByTicket };
}

export async function fetchFilterOptionsFromPg() {
  await ensureSchemaOnce();
  const [queuesRes, statusesRes, resourcesRes, companiesRes] = await Promise.all([
    queryPg<PicklistRow>(
      `SELECT value_id, label
       FROM autotask_picklists
       WHERE entity_name = $1 AND field_name = $2 AND is_active = TRUE
       ORDER BY label ASC`,
      ["Tickets", "queueID"],
      "filter_options_queues"
    ),
    queryPg<PicklistRow>(
      `SELECT value_id, label, status_bucket
       FROM autotask_picklists
       WHERE entity_name = $1 AND field_name = $2 AND is_active = TRUE
       ORDER BY label ASC`,
      ["Tickets", "status"],
      "filter_options_statuses"
    ),
    queryPg<ResourceRow>(
      `SELECT id, first_name, last_name
       FROM resources
       WHERE is_active = TRUE AND is_system_account = FALSE
       ORDER BY first_name ASC, last_name ASC`,
      [],
      "filter_options_resources"
    ),
    queryPg<CompanyRow>(
      `SELECT id, company_name
       FROM companies
       WHERE is_active = TRUE
       ORDER BY company_name ASC`,
      [],
      "filter_options_companies"
    ),
  ]);

  const statuses =
    statusesRes.rows.length > 0
      ? statusesRes.rows.map((s) => ({
          id: toNum(s.value_id),
          name: s.label,
          bucket: s.status_bucket ?? STATUS_RULES[toNum(s.value_id)]?.bucket ?? null,
        }))
      : Object.values(STATUS_RULES).map((r) => ({
          id: r.statusId,
          name: r.name,
          bucket: r.bucket,
        }));

  return {
    queues: queuesRes.rows.map((q) => ({ id: toNum(q.value_id), name: q.label })),
    statuses,
    resources: resourcesRes.rows.map((r) => ({ id: toNum(r.id), name: formatResourceName(r) })),
    companies: companiesRes.rows.map((c) => ({ id: toNum(c.id), name: c.company_name })),
    flag_codes: [...FLAG_CODES],
  };
}

export interface PgActionQueueQuery {
  flagCode?: string | null;
  resourceId?: number | null;
  queueId?: number | null;
  statusId?: number | null;
  companyId?: number | null;
  onlyFlagged?: boolean;
}

export async function fetchActionQueueFromPg(query: PgActionQueueQuery = {}) {
  await ensureSchemaOnce();
  const now = new Date();
  const onlyFlagged = query.onlyFlagged ?? true;
  const doneIds = [...DONE_STATUS_IDS];

  const conditions: string[] = ["NOT (status_id = ANY($1::int[]))"];
  const params: unknown[] = [doneIds];

  if (query.resourceId != null) {
    params.push(query.resourceId);
    conditions.push(`assigned_resource_id = $${params.length}`);
  }
  if (query.queueId != null) {
    params.push(query.queueId);
    conditions.push(`queue_id = $${params.length}`);
  }
  if (query.statusId != null) {
    params.push(query.statusId);
    conditions.push(`status_id = $${params.length}`);
  }
  if (query.companyId != null) {
    params.push(query.companyId);
    conditions.push(`company_id = $${params.length}`);
  }

  const [ticketsRes, lookups, holidays] = await Promise.all([
    queryPg<TicketRow>(
      `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
              create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
       FROM tickets
       WHERE ${conditions.join(" AND ")}`,
      params,
      "action_queue_tickets"
    ),
    fetchLookupMaps(),
    fetchHolidays(),
  ]);

  const tickets = ticketsRes.rows.map(mapTicketRow);
  const relations = await fetchTicketRelations(tickets.map((t) => t.id));

  const rows = [];
  for (const t of tickets) {
    const tNotes = relations.notesByTicket.get(t.id) ?? [];
    const tTes = relations.tesByTicket.get(t.id) ?? [];
    const tScs = relations.scsByTicket.get(t.id) ?? [];
    const statusEnteredAt = relations.openStatusStartByTicket.get(t.id) ?? new Date(t.createDate);

    const health = evaluateTicketHealth(t, tNotes, tTes, tScs, statusEnteredAt, holidays, now);

    if (onlyFlagged && health.flags.length === 0) continue;
    if (query.flagCode && !health.flags.some((f) => f.code === query.flagCode)) continue;

    rows.push({
      ticket_id: t.id,
      ticket_number: t.ticketNumber,
      title: t.title,
      company: lookups.companies.get(t.companyId) ?? "Unknown",
      queue_id: t.queueId,
      queue: (t.queueId !== null ? lookups.queues.get(t.queueId) : undefined) ?? "Unassigned",
      status_id: t.statusId,
      status: lookups.statuses.get(t.statusId) ?? STATUS_RULES[t.statusId]?.name ?? String(t.statusId),
      assigned_resource_id: t.assignedResourceId,
      owner:
        (t.assignedResourceId !== null ? lookups.resources.get(t.assignedResourceId) : undefined) ??
        "Unassigned",
      secondary_owners: [] as string[],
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

export async function fetchTicketTimelineFromPg(ticketId: number) {
  await ensureSchemaOnce();
  const now = new Date();
  const ticketRes = await queryPg<TicketRow>(
    `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
            create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
     FROM tickets
     WHERE id = $1`,
    [ticketId],
    "timeline_ticket"
  );

  if (ticketRes.rows.length === 0) return null;
  const ticket = mapTicketRow(ticketRes.rows[0]);

  const [lookups, holidays, relations, histRes] = await Promise.all([
    fetchLookupMaps(),
    fetchHolidays(),
    fetchTicketRelations([ticket.id]),
    queryPg<StateHistoryRow>(
      `SELECT id, ticket_id, status_id, assigned_resource_id, started_at, ended_at, business_minutes
       FROM ticket_state_history
       WHERE ticket_id = $1
       ORDER BY started_at ASC, id ASC`,
      [ticket.id],
      "timeline_state_history"
    ),
  ]);

  const tNotes = relations.notesByTicket.get(ticket.id) ?? [];
  const tTes = relations.tesByTicket.get(ticket.id) ?? [];
  const tScs = relations.scsByTicket.get(ticket.id) ?? [];
  const statusEnteredAt = relations.openStatusStartByTicket.get(ticket.id) ?? new Date(ticket.createDate);
  const health = evaluateTicketHealth(ticket, tNotes, tTes, tScs, statusEnteredAt, holidays, now);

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
      detail: `Queue: ${(ticket.queueId !== null ? lookups.queues.get(ticket.queueId) : undefined) ?? "Unknown"}`,
      hours: null,
    },
  ];

  // Collapse identical consecutive (status_id, assigned_resource_id) entries so repeated sync pulls
  // never produce duplicate STATE_CHANGE rows in the timeline.
  const dedupedHistory: {
    status_id: number;
    assigned_resource_id: number | null;
    started_at: Date | string;
    business_minutes: number | null;
  }[] = [];

  for (const h of histRes.rows) {
    const rid = toOptNum(h.assigned_resource_id);
    const prev = dedupedHistory[dedupedHistory.length - 1];
    if (prev && prev.status_id === h.status_id && prev.assigned_resource_id === rid) {
      if (h.business_minutes !== null) {
        prev.business_minutes = (prev.business_minutes ?? 0) + h.business_minutes;
      }
      continue;
    }
    dedupedHistory.push({
      status_id: h.status_id,
      assigned_resource_id: rid,
      started_at: h.started_at,
      business_minutes: h.business_minutes,
    });
  }

  for (const h of dedupedHistory) {
    const ownerName =
      (h.assigned_resource_id !== null ? lookups.resources.get(h.assigned_resource_id) : undefined) ??
      "Unassigned";
    const statusName = lookups.statuses.get(h.status_id) ?? STATUS_RULES[h.status_id]?.name ?? String(h.status_id);
    events.push({
      timestamp: toIso(h.started_at),
      type: "STATE_CHANGE",
      actor: ownerName,
      summary: `Status changed to ${statusName}`,
      detail: `Primary Owner: ${ownerName}`,
      hours: h.business_minutes ? round2(h.business_minutes / 60) : null,
    });
  }

  for (const te of tTes) {
    const actor = (te.resourceId !== null ? lookups.resources.get(te.resourceId) : undefined) ?? "Unknown";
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
      : (n.creatorResourceId !== null ? lookups.resources.get(n.creatorResourceId) : undefined) ??
        "System / Customer";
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
    company: lookups.companies.get(ticket.companyId) ?? "Unknown",
    queue: (ticket.queueId !== null ? lookups.queues.get(ticket.queueId) : undefined) ?? "Unassigned",
    status: lookups.statuses.get(ticket.statusId) ?? STATUS_RULES[ticket.statusId]?.name ?? String(ticket.statusId),
    owner:
      (ticket.assignedResourceId !== null ? lookups.resources.get(ticket.assignedResourceId) : undefined) ??
      "Unassigned",
    first_response_biz_hrs:
      ticket.firstResponseBizMinutes !== null ? round2(ticket.firstResponseBizMinutes / 60) : null,
    flags: health.flags,
    events,
  };
}

export async function fetchDepartmentScorecardFromPg(days: number = 30) {
  await ensureSchemaOnce();
  const now = new Date();
  const cutoff = new Date(now.getTime() - days * 86400_000);
  const doneIds = [...DONE_STATUS_IDS];

  const [createdRes, completedRes, intervalsRes, openRes, lookups, holidays] = await Promise.all([
    queryPg<TicketRow>(
      `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
              create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
       FROM tickets
       WHERE create_date >= $1::timestamptz`,
      [cutoff.toISOString()],
      "dept_scorecard_created"
    ),
    queryPg<TicketRow>(
      `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
              create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
       FROM tickets
       WHERE completed_date IS NOT NULL AND completed_date >= $1::timestamptz`,
      [cutoff.toISOString()],
      "dept_scorecard_completed"
    ),
    queryPg<StateHistoryRow>(
      `SELECT id, ticket_id, status_id, assigned_resource_id, started_at, ended_at, business_minutes
       FROM ticket_state_history
       WHERE ended_at IS NULL OR ended_at >= $1::timestamptz`,
      [cutoff.toISOString()],
      "dept_scorecard_intervals"
    ),
    queryPg<TicketRow>(
      `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
              create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
       FROM tickets
       WHERE NOT (status_id = ANY($1::int[]))`,
      [doneIds],
      "dept_scorecard_open"
    ),
    fetchLookupMaps(),
    fetchHolidays(),
  ]);

  const createdTickets = createdRes.rows.map(mapTicketRow);
  const completedTickets = completedRes.rows.map(mapTicketRow);
  const openTickets = openRes.rows.map(mapTicketRow);
  const relations = await fetchTicketRelations(openTickets.map((t) => t.id));

  const frMins = createdTickets
    .map((t) => t.firstResponseBizMinutes)
    .filter((m): m is number => m !== null);
  const frWithin1Day = frMins.filter((m) => m <= 540).length;

  const compMins = completedTickets
    .filter((t) => t.completedDate !== null)
    .map((t) => businessMinutesBetween(new Date(t.createDate), new Date(t.completedDate!), holidays));

  const delayByStatusMins = new Map<number, number>();
  let onUsMins = 0;
  let externalMins = 0;

  for (const iv of intervalsRes.rows) {
    const rule = STATUS_RULES[iv.status_id];
    if (rule?.bucket === "DONE") continue;
    const ivStart = new Date(Math.max(new Date(iv.started_at).getTime(), cutoff.getTime()));
    const ivEnd = iv.ended_at ? new Date(iv.ended_at) : now;
    const mins = businessMinutesBetween(ivStart, ivEnd, holidays);
    if (mins <= 0) continue;

    delayByStatusMins.set(iv.status_id, (delayByStatusMins.get(iv.status_id) ?? 0) + mins);
    if (rule?.bucket === "EXTERNAL_WAIT") {
      externalMins += mins;
    } else {
      onUsMins += mins;
    }
  }

  let staleCount = 0;
  const flagCounts: Record<string, number> = {};
  for (const t of openTickets) {
    const health = evaluateTicketHealth(
      t,
      relations.notesByTicket.get(t.id) ?? [],
      relations.tesByTicket.get(t.id) ?? [],
      relations.scsByTicket.get(t.id) ?? [],
      relations.openStatusStartByTicket.get(t.id) ?? new Date(t.createDate),
      holidays,
      now
    );
    if (health.isStale) staleCount++;
    for (const f of health.flags) {
      flagCounts[f.code] = (flagCounts[f.code] ?? 0) + 1;
    }
  }

  const byQueueCounts = new Map<string, number>();
  for (const t of createdTickets) {
    const qName = (t.queueId !== null ? lookups.queues.get(t.queueId) : undefined) ?? "Unassigned";
    byQueueCounts.set(qName, (byQueueCounts.get(qName) ?? 0) + 1);
  }

  const avgFrHrs = frMins.length ? round2(frMins.reduce((a, b) => a + b, 0) / frMins.length / 60) : null;
  const medFr = median(frMins);
  const avgCompHrs = compMins.length
    ? round2(compMins.reduce((a, b) => a + b, 0) / compMins.length / 60)
    : null;
  const medComp = median(compMins);

  return {
    window_days: days,
    creation_count: createdTickets.length,
    creation_by_queue: Object.fromEntries([...byQueueCounts.entries()].sort((a, b) => b[1] - a[1])),
    first_response: {
      measured_count: frMins.length,
      avg_biz_hrs: avgFrHrs,
      median_biz_hrs: medFr !== null ? round2(medFr / 60) : null,
      within_1_biz_day_pct: frMins.length ? round1((frWithin1Day / frMins.length) * 100) : null,
    },
    delay_breakdown: {
      on_us_total_biz_hrs: round2(onUsMins / 60),
      external_total_biz_hrs: round2(externalMins / 60),
      by_status_biz_hrs: Object.fromEntries(
        [...delayByStatusMins.entries()]
          .sort((a, b) => b[1] - a[1])
          .map(([sid, mins]) => [lookups.statuses.get(sid) ?? STATUS_RULES[sid]?.name ?? String(sid), round2(mins / 60)])
      ),
    },
    completion: {
      completed_count: completedTickets.length,
      avg_biz_hrs: avgCompHrs,
      median_biz_hrs: medComp !== null ? round2(medComp / 60) : null,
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

export async function fetchTechnicianScorecardFromPg(days: number = 30) {
  await ensureSchemaOnce();
  const now = new Date();
  const cutoff = new Date(now.getTime() - days * 86400_000);
  const cutoffDateStr = cutoff.toISOString().slice(0, 10);
  const doneIds = [...DONE_STATUS_IDS];

  const [techsRes, tesRes, frTicketsRes, intervalsRes, snapsRes, openRes, holidays] = await Promise.all([
    queryPg<ResourceRow>(
      `SELECT id, first_name, last_name, is_active, is_system_account
       FROM resources
       WHERE is_active = TRUE AND is_system_account = FALSE`,
      [],
      "tech_scorecard_resources"
    ),
    queryPg<TimeEntryRow>(
      `SELECT id, ticket_id, resource_id, date_worked, start_date_time, end_date_time, hours_worked, summary_notes
       FROM time_entries
       WHERE date_worked >= $1::timestamptz AND resource_id IS NOT NULL`,
      [cutoff.toISOString()],
      "tech_scorecard_time_entries"
    ),
    queryPg<TicketRow>(
      `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
              create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
       FROM tickets
       WHERE create_date >= $1::timestamptz
         AND first_response_resource_id IS NOT NULL
         AND first_response_biz_minutes IS NOT NULL`,
      [cutoff.toISOString()],
      "tech_scorecard_first_responses"
    ),
    queryPg<StateHistoryRow>(
      `SELECT id, ticket_id, status_id, assigned_resource_id, started_at, ended_at, business_minutes
       FROM ticket_state_history
       WHERE assigned_resource_id IS NOT NULL
         AND status_id = 8
         AND (ended_at IS NULL OR ended_at >= $1::timestamptz)`,
      [cutoff.toISOString()],
      "tech_scorecard_in_progress_intervals"
    ),
    queryPg<SnapshotRow>(
      `SELECT snapshot_date, ticket_id, assigned_resource_id, status_id, is_stale, flags
       FROM daily_ticket_snapshots
       WHERE snapshot_date >= $1::date AND assigned_resource_id IS NOT NULL`,
      [cutoffDateStr],
      "tech_scorecard_snapshots"
    ),
    queryPg<TicketRow>(
      `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
              create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
       FROM tickets
       WHERE NOT (status_id = ANY($1::int[])) AND assigned_resource_id IS NOT NULL`,
      [doneIds],
      "tech_scorecard_open_tickets"
    ),
    fetchHolidays(),
  ]);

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

  for (const r of techsRes.rows) {
    const rid = toNum(r.id);
    stats.set(rid, {
      resource_id: rid,
      name: formatResourceName(r),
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

  for (const row of tesRes.rows) {
    const rid = toOptNum(row.resource_id);
    if (rid === null) continue;
    const s = stats.get(rid);
    if (!s) continue;
    s.hoursLogged += Number(row.hours_worked ?? 0);
    s.touchedTicketIds.add(toNum(row.ticket_id));
  }

  for (const row of frTicketsRes.rows) {
    const rid = toOptNum(row.first_response_resource_id);
    if (rid === null || row.first_response_biz_minutes === null) continue;
    const s = stats.get(rid);
    if (!s) continue;
    s.frMins.push(row.first_response_biz_minutes);
    if (row.first_response_biz_minutes <= 540) s.frWithin1Day++;
    s.touchedTicketIds.add(toNum(row.id));
  }

  for (const iv of intervalsRes.rows) {
    const rid = toOptNum(iv.assigned_resource_id);
    if (rid === null) continue;
    const s = stats.get(rid);
    if (!s) continue;
    const ivStart = new Date(Math.max(new Date(iv.started_at).getTime(), cutoff.getTime()));
    const ivEnd = iv.ended_at ? new Date(iv.ended_at) : now;
    const mins = businessMinutesBetween(ivStart, ivEnd, holidays);
    if (mins > 0) s.inProgHoldMins.push(mins);
  }

  for (const snap of snapsRes.rows) {
    const rid = toOptNum(snap.assigned_resource_id);
    if (rid === null) continue;
    const s = stats.get(rid);
    if (!s) continue;
    if (snap.is_stale) s.staleDays++;
    const codes = extractFlagCodes(snap.flags);
    if (codes.includes("KEEP_ALIVE_LOOP")) s.keepAliveDays++;
    if (codes.includes("SCHEDULE_DRIFT")) s.driftDays++;
    if (codes.includes("WAITING_TIME_ENTRIES") || snap.status_id === 26) s.waitTeDays++;
  }

  const openTickets = openRes.rows.map(mapTicketRow);
  const relations = await fetchTicketRelations(openTickets.map((t) => t.id));

  for (const t of openTickets) {
    if (t.assignedResourceId === null) continue;
    const s = stats.get(t.assignedResourceId);
    if (!s) continue;
    s.openCount++;
    s.touchedTicketIds.add(t.id);
    const health = evaluateTicketHealth(
      t,
      relations.notesByTicket.get(t.id) ?? [],
      relations.tesByTicket.get(t.id) ?? [],
      relations.scsByTicket.get(t.id) ?? [],
      relations.openStatusStartByTicket.get(t.id) ?? new Date(t.createDate),
      holidays,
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

export async function persistDailySnapshotsToPg(snapshotDate?: string): Promise<{
  snapshot_date: string;
  persisted_count: number;
  stale_count: number;
}> {
  await ensureSchema();
  const now = new Date();
  const dateStr = snapshotDate ?? now.toISOString().slice(0, 10);
  const doneIds = [...DONE_STATUS_IDS];

  const [openRes, holidays] = await Promise.all([
    queryPg<TicketRow>(
      `SELECT id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
              create_date, completed_date, reopened_count, first_response_resource_id, first_response_biz_minutes
       FROM tickets
       WHERE NOT (status_id = ANY($1::int[]))`,
      [doneIds],
      "snapshots_open_tickets"
    ),
    fetchHolidays(),
  ]);

  const openTickets = openRes.rows.map(mapTicketRow);
  const relations = await fetchTicketRelations(openTickets.map((t) => t.id));

  let staleCount = 0;
  await withTransaction(async (client) => {
    await client.query(`DELETE FROM daily_ticket_snapshots WHERE snapshot_date = $1::date`, [dateStr]);

    for (const t of openTickets) {
      const health = evaluateTicketHealth(
        t,
        relations.notesByTicket.get(t.id) ?? [],
        relations.tesByTicket.get(t.id) ?? [],
        relations.scsByTicket.get(t.id) ?? [],
        relations.openStatusStartByTicket.get(t.id) ?? new Date(t.createDate),
        holidays,
        now
      );
      if (health.isStale) staleCount++;

      await client.query(
        `INSERT INTO daily_ticket_snapshots
          (snapshot_date, ticket_id, assigned_resource_id, status_id, is_stale, flags)
         VALUES ($1::date, $2::bigint, $3::bigint, $4::int, $5::boolean, $6::jsonb)`,
        [
          dateStr,
          t.id,
          t.assignedResourceId,
          t.statusId,
          health.isStale,
          JSON.stringify(health.flags),
        ]
      );
    }
  }, "persist_daily_snapshots");

  return {
    snapshot_date: dateStr,
    persisted_count: openTickets.length,
    stale_count: staleCount,
  };
}

export async function persistTicketTransitionToPg(params: {
  ticketId: number;
  statusId: number;
  assignedResourceId: number | null;
}): Promise<{ ticket_id: number; status_id: number; assigned_resource_id: number | null } | null> {
  await ensureSchema();
  const now = new Date();
  const holidays = await fetchHolidays();

  return withTransaction(async (client) => {
    const existingRes = await client.query<{ id: string | number; status_id: number; assigned_resource_id: string | number | null }>(
      `SELECT id, status_id, assigned_resource_id FROM tickets WHERE id = $1::bigint FOR UPDATE`,
      [params.ticketId]
    );
    if (existingRes.rows.length === 0) return null;

    const latestHistRes = await client.query<{
      id: string | number;
      status_id: number;
      assigned_resource_id: string | number | null;
      started_at: Date | string;
      ended_at: Date | string | null;
    }>(
      `SELECT id, status_id, assigned_resource_id, started_at, ended_at
       FROM ticket_state_history
       WHERE ticket_id = $1::bigint
       ORDER BY started_at DESC, id DESC
       LIMIT 1`,
      [params.ticketId]
    );

    const latestHist = latestHistRes.rows[0] ?? null;
    const matchesLatest =
      latestHist !== null &&
      latestHist.status_id === params.statusId &&
      toOptNum(latestHist.assigned_resource_id) === params.assignedResourceId;

    if (!matchesLatest) {
      const openHistRes = await client.query<{ id: string | number; started_at: Date | string }>(
        `SELECT id, started_at
         FROM ticket_state_history
         WHERE ticket_id = $1::bigint AND ended_at IS NULL
         ORDER BY started_at DESC, id DESC`,
        [params.ticketId]
      );

      for (const prev of openHistRes.rows) {
        const elapsedMins = businessMinutesBetween(new Date(prev.started_at), now, holidays);
        await client.query(
          `UPDATE ticket_state_history
           SET ended_at = $1::timestamptz, business_minutes = $2::int
           WHERE id = $3::bigint`,
          [now.toISOString(), elapsedMins, toNum(prev.id)]
        );
      }

      const isDoneState = DONE_STATUS_IDS.has(params.statusId);
      await client.query(
        `INSERT INTO ticket_state_history (ticket_id, status_id, assigned_resource_id, started_at, ended_at, business_minutes)
         VALUES ($1::bigint, $2::int, $3::bigint, $4::timestamptz, $5::timestamptz, $6::int)`,
        [
          params.ticketId,
          params.statusId,
          params.assignedResourceId,
          now.toISOString(),
          isDoneState ? now.toISOString() : null,
          isDoneState ? 0 : null,
        ]
      );
    }

    const isDone = DONE_STATUS_IDS.has(params.statusId);
    await client.query(
      `UPDATE tickets
       SET status_id = $1::int,
           assigned_resource_id = $2::bigint,
           completed_date = CASE WHEN $3::boolean THEN COALESCE(completed_date, $4::timestamptz) ELSE NULL END,
           updated_locally_at = NOW()
       WHERE id = $5::bigint`,
      [params.statusId, params.assignedResourceId, isDone, now.toISOString(), params.ticketId]
    );

    return {
      ticket_id: params.ticketId,
      status_id: params.statusId,
      assigned_resource_id: params.assignedResourceId,
    };
  }, "persist_ticket_transition");
}
