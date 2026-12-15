import { PoolClient } from "pg";
import { AutotaskClient, getAutotaskConfigFromEnv } from "./autotaskClient";
import { businessMinutesBetween } from "./businessHours";
import {
  ensureSchema,
  ensureSchemaOnce,
  isDevPostgresInCooldown,
  isPostgresConfigured,
  queryPg,
  withTransaction,
} from "./db";
import { persistDailySnapshotsToPg } from "./pgRepository";
import {
  DONE_STATUS_IDS,
  isAutomatedNote,
  PUBLISH_INTERNAL_TEAM,
  REOPEN_STATUS_IDS,
  SC_CANCELED_STATUS_IDS,
  STATUS_RULES,
  SYSTEM_RESOURCE_IDS,
} from "./rulesConfig";

export type SyncMode = "incremental" | "full";

export interface SyncOptions {
  mode?: SyncMode;
  sinceDays?: number;
  includeReferences?: boolean;
  runSnapshots?: boolean;
}

export interface SyncCounts {
  picklists: number;
  resources: number;
  companies: number;
  tickets: number;
  ticket_notes: number;
  time_entries: number;
  service_calls: number;
  service_call_tickets: number;
  state_transitions: number;
  first_responses_computed: number;
  snapshots_persisted: number;
}

export interface SyncResult {
  status: "ok";
  mode: SyncMode;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  counts: SyncCounts;
}

export interface SyncStatusInfo {
  autotask_configured: boolean;
  postgres_configured: boolean;
  sync_in_progress: boolean;
  last_synced_at: string | null;
  last_reference_refresh_at: string | null;
  last_status: string | null;
  last_summary: Record<string, unknown> | null;
}

const DEFAULT_EXCLUDED_QUEUE_NAMES = new Set([
  "internal",
  "sales/projects",
  "purchasing",
  "purchasingcomplete",
]);
const DEFAULT_EXCLUDED_QUEUE_IDS = new Set([6, 29683482, 29683494, 29683495]);
const SYNC_KEY = "autotask_primary";

declare global {
  // eslint-disable-next-line no-var
  var __autotaskSyncRunning: boolean | undefined;
}

export function isSyncInProgress(): boolean {
  return Boolean(globalThis.__autotaskSyncRunning);
}

function parseExcludedQueuesConfig(): { ids: Set<number>; names: Set<string> } {
  const raw = process.env.EXCLUDED_QUEUES?.trim();
  if (!raw) {
    return {
      ids: new Set(DEFAULT_EXCLUDED_QUEUE_IDS),
      names: new Set(DEFAULT_EXCLUDED_QUEUE_NAMES),
    };
  }
  const ids = new Set<number>();
  const names = new Set<string>();
  for (const part of raw.split(",")) {
    const cleaned = part.trim();
    if (!cleaned) continue;
    const asNum = Number(cleaned);
    if (Number.isSafeInteger(asNum) && asNum > 0) {
      ids.add(asNum);
    } else {
      names.add(cleaned.toLowerCase());
    }
  }
  return { ids, names };
}

function toInt(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function toFloat(val: unknown): number {
  if (val === null || val === undefined || val === "") return 0;
  const n = typeof val === "number" ? val : Number(val);
  return Number.isFinite(n) ? n : 0;
}

function toIsoOrNull(val: unknown): string | null {
  if (val === null || val === undefined || val === "") return null;
  const d = new Date(String(val));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function toOptBool(val: unknown): boolean | null {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return null;
}

function parseIsNonBillable(te: Record<string, unknown>): boolean {
  const isNonBillable = toOptBool(te.isNonBillable);
  if (isNonBillable !== null) return isNonBillable;
  const nonBillable = toOptBool(te.nonBillable);
  if (nonBillable !== null) return nonBillable;
  const billable = toOptBool(te.billable);
  if (billable !== null) return !billable;
  return false;
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

async function fetchSyncStateRow(): Promise<{
  last_synced_at: string | null;
  last_reference_refresh_at: string | null;
  last_status: string | null;
  last_summary: Record<string, unknown> | null;
} | null> {
  if (!isPostgresConfigured() || isDevPostgresInCooldown()) return null;
  try {
    await ensureSchemaOnce();
    const res = await queryPg<{
      last_synced_at: Date | string | null;
      last_reference_refresh_at: Date | string | null;
      last_status: string | null;
      last_summary: Record<string, unknown> | null;
    }>(
      `SELECT last_synced_at, last_reference_refresh_at, last_status, last_summary
       FROM app_sync_state
       WHERE sync_key = $1`,
      [SYNC_KEY],
      "sync_state_read"
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      last_synced_at: toIsoOrNull(row.last_synced_at),
      last_reference_refresh_at: toIsoOrNull(row.last_reference_refresh_at),
      last_status: row.last_status,
      last_summary: row.last_summary,
    };
  } catch {
    return null;
  }
}

export async function getSyncStatus(): Promise<SyncStatusInfo> {
  const state = await fetchSyncStateRow();
  return {
    autotask_configured: getAutotaskConfigFromEnv() !== null,
    postgres_configured: isPostgresConfigured(),
    sync_in_progress: isSyncInProgress(),
    last_synced_at: state?.last_synced_at ?? null,
    last_reference_refresh_at: state?.last_reference_refresh_at ?? null,
    last_status: state?.last_status ?? null,
    last_summary: state?.last_summary ?? null,
  };
}

async function syncPicklists(autotask: AutotaskClient): Promise<{
  count: number;
  excludedQueueIds: Set<number>;
}> {
  const fields = await autotask.getEntityFields("Tickets");
  const excludedCfg = parseExcludedQueuesConfig();
  const excludedQueueIds = new Set<number>(excludedCfg.ids);
  const rowsToWrite: {
    fieldName: string;
    valueId: number;
    label: string;
    isActive: boolean;
    statusBucket: string | null;
  }[] = [];

  for (const field of fields) {
    if (field.name !== "status" && field.name !== "queueID" && field.name !== "priority") {
      continue;
    }
    for (const pv of field.picklistValues ?? []) {
      const valueId = toInt(pv.value);
      if (valueId === null) continue;
      const label = (pv.label ?? String(valueId)).trim();
      const isActive = pv.isActive !== false;
      const statusBucket = field.name === "status" ? (STATUS_RULES[valueId]?.bucket ?? null) : null;

      if (field.name === "queueID" && excludedCfg.names.has(label.toLowerCase())) {
        excludedQueueIds.add(valueId);
      }
      rowsToWrite.push({ fieldName: field.name, valueId, label, isActive, statusBucket });
    }
  }

  let count = 0;
  await withTransaction(async (client) => {
    for (const row of rowsToWrite) {
      const existing = await client.query<{ found: number }>(
        `SELECT 1 AS found FROM autotask_picklists
         WHERE entity_name = $1 AND field_name = $2 AND value_id = $3::bigint
         LIMIT 1`,
        ["Tickets", row.fieldName, row.valueId]
      );
      if (existing.rows.length > 0) {
        await client.query(
          `UPDATE autotask_picklists
           SET label = $1,
               is_active = $2::boolean,
               status_bucket = COALESCE($3, status_bucket)
           WHERE entity_name = $4 AND field_name = $5 AND value_id = $6::bigint`,
          [row.label, row.isActive, row.statusBucket, "Tickets", row.fieldName, row.valueId]
        );
      } else {
        await client.query(
          `INSERT INTO autotask_picklists (entity_name, field_name, value_id, label, is_active, status_bucket)
           VALUES ($1, $2, $3::bigint, $4, $5::boolean, $6)`,
          ["Tickets", row.fieldName, row.valueId, row.label, row.isActive, row.statusBucket]
        );
      }
      count++;
    }
  }, "sync_picklists");

  return { count, excludedQueueIds };
}

async function syncResources(autotask: AutotaskClient): Promise<number> {
  const items = await autotask.queryAll<Record<string, unknown>>("Resources", [
    { op: "gte", field: "id", value: 0 },
  ]);

  let count = 0;
  await withTransaction(async (client) => {
    for (const item of items) {
      const id = toInt(item.id);
      if (id === null) continue;
      const firstName = typeof item.firstName === "string" ? item.firstName.trim() : null;
      const lastName = typeof item.lastName === "string" ? item.lastName.trim() : null;
      const isActive = item.isActive !== false;
      const isSystemAccount =
        SYSTEM_RESOURCE_IDS.has(id) ||
        item.resourceType === "API User" ||
        (firstName ?? "").toLowerCase().includes("autotask");

      await client.query(
        `INSERT INTO resources (id, first_name, last_name, is_active, is_system_account)
         VALUES ($1::bigint, $2, $3, $4::boolean, $5::boolean)
         ON CONFLICT (id)
         DO UPDATE SET
           first_name = EXCLUDED.first_name,
           last_name = EXCLUDED.last_name,
           is_active = EXCLUDED.is_active,
           is_system_account = EXCLUDED.is_system_account`,
        [id, firstName, lastName, isActive, isSystemAccount]
      );
      count++;
    }
  }, "sync_resources");
  return count;
}

async function syncCompanies(autotask: AutotaskClient): Promise<number> {
  const items = await autotask.queryAll<Record<string, unknown>>("Companies", [
    { op: "gte", field: "id", value: 0 },
  ]);

  let count = 0;
  for (const chunk of chunkArray(items, 250)) {
    await withTransaction(async (client) => {
      for (const item of chunk) {
        const id = toInt(item.id);
        if (id === null) continue;
        const name =
          typeof item.companyName === "string" && item.companyName.trim()
            ? item.companyName.trim()
            : `Company ${id}`;
        const isActive = item.isActive !== false;

        await client.query(
          `INSERT INTO companies (id, company_name, is_active)
           VALUES ($1::bigint, $2, $3::boolean)
           ON CONFLICT (id)
           DO UPDATE SET
             company_name = EXCLUDED.company_name,
             is_active = EXCLUDED.is_active`,
          [id, name, isActive]
        );
        count++;
      }
    }, "sync_companies");
  }
  return count;
}

async function fetchHolidaysWithClient(client: PoolClient): Promise<Set<string>> {
  try {
    const res = await client.query<{ d: string }>("SELECT holiday_date::text AS d FROM company_holidays");
    return new Set(res.rows.map((r) => r.d.slice(0, 10)));
  } catch {
    return new Set();
  }
}

async function computeMissingFirstResponses(
  client: PoolClient,
  ticketIds: number[],
  holidays: Set<string>
): Promise<number> {
  if (ticketIds.length === 0) return 0;

  const ticketsRes = await client.query<{
    id: string | number;
    create_date: Date | string;
    assigned_resource_id: string | number | null;
  }>(
    `SELECT id, create_date, assigned_resource_id
     FROM tickets
     WHERE id = ANY($1::bigint[]) AND first_response_biz_minutes IS NULL`,
    [ticketIds]
  );

  if (ticketsRes.rows.length === 0) return 0;

  let computed = 0;
  for (const row of ticketsRes.rows) {
    const tid = Number(row.id);
    const createDate = new Date(row.create_date);

    const [noteRes, teRes] = await Promise.all([
      client.query<{ creator_resource_id: string | number | null; create_date_time: Date | string }>(
        `SELECT creator_resource_id, create_date_time
         FROM ticket_notes
         WHERE ticket_id = $1::bigint
           AND is_automated_system = FALSE
           AND COALESCE(publish_id, 1) <> $2::int
           AND create_date_time >= $3::timestamptz
         ORDER BY create_date_time ASC
         LIMIT 1`,
        [tid, PUBLISH_INTERNAL_TEAM, createDate.toISOString()]
      ),
      client.query<{ resource_id: string | number | null; ts: Date | string }>(
        `SELECT resource_id, COALESCE(start_date_time, date_worked) AS ts
         FROM time_entries
         WHERE ticket_id = $1::bigint
           AND hours_worked > 0
           AND COALESCE(start_date_time, date_worked) >= $2::timestamptz
         ORDER BY COALESCE(start_date_time, date_worked) ASC
         LIMIT 1`,
        [tid, createDate.toISOString()]
      ),
    ]);

    let earliestTs: Date | null = null;
    let responderId: number | null = toInt(row.assigned_resource_id);

    if (noteRes.rows.length > 0) {
      earliestTs = new Date(noteRes.rows[0].create_date_time);
      responderId = toInt(noteRes.rows[0].creator_resource_id) ?? responderId;
    }

    if (teRes.rows.length > 0) {
      const teTs = new Date(teRes.rows[0].ts);
      if (!earliestTs || teTs.getTime() < earliestTs.getTime()) {
        earliestTs = teTs;
        responderId = toInt(teRes.rows[0].resource_id) ?? responderId;
      }
    }

    if (earliestTs) {
      const frMins = businessMinutesBetween(createDate, earliestTs, holidays);
      await client.query(
        `UPDATE tickets
         SET first_response_biz_minutes = $1::int,
             first_response_resource_id = $2::bigint
         WHERE id = $3::bigint`,
        [frMins, responderId, tid]
      );
      computed++;
    }
  }

  return computed;
}

export async function runAutotaskSync(options: SyncOptions = {}): Promise<SyncResult> {
  if (globalThis.__autotaskSyncRunning) {
    throw new Error("SYNC_ALREADY_RUNNING");
  }

  const config = getAutotaskConfigFromEnv();
  if (!config) {
    throw new Error("AUTOTASK_NOT_CONFIGURED");
  }
  if (!isPostgresConfigured()) {
    throw new Error("DATABASE_NOT_CONFIGURED");
  }

  globalThis.__autotaskSyncRunning = true;
  const startedAt = new Date();
  let currentStage = "init";

  try {
    currentStage = "schema";
    await ensureSchema();
    const prevState = await fetchSyncStateRow();

    const mode: SyncMode = options.mode ?? (prevState?.last_synced_at ? "incremental" : "full");
    const sinceDays = Math.min(365, Math.max(1, Math.round(options.sinceDays ?? 90)));
    const needsDailyRef =
      !prevState?.last_reference_refresh_at ||
      startedAt.getTime() - new Date(prevState.last_reference_refresh_at).getTime() >= 20 * 3600_000;
    const includeReferences = options.includeReferences ?? (mode === "full" || needsDailyRef);

    currentStage = "autotask_zone";
    const autotask = new AutotaskClient(config);
    await autotask.resolveBaseUrl();

    const counts: SyncCounts = {
      picklists: 0,
      resources: 0,
      companies: 0,
      tickets: 0,
      ticket_notes: 0,
      time_entries: 0,
      service_calls: 0,
      service_call_tickets: 0,
      state_transitions: 0,
      first_responses_computed: 0,
      snapshots_persisted: 0,
    };

    const excludedCfg = parseExcludedQueuesConfig();
    let excludedQueueIds = new Set<number>(excludedCfg.ids);
    let referenceRefreshSucceeded = false;

    // 1. Reference tables (isolated so a transient reference refresh issue never blocks ticket sync)
    if (includeReferences) {
      let picklistsOk = false;
      let resourcesOk = false;
      let companiesOk = false;

      try {
        currentStage = "picklists";
        const pickRes = await syncPicklists(autotask);
        counts.picklists = pickRes.count;
        excludedQueueIds = pickRes.excludedQueueIds;
        picklistsOk = true;
      } catch (refErr) {
        console.warn(
          `[sync] Picklists refresh skipped: ${refErr instanceof Error ? refErr.message.slice(0, 260) : "unknown"}`
        );
      }

      try {
        currentStage = "resources";
        counts.resources = await syncResources(autotask);
        resourcesOk = true;
      } catch (refErr) {
        console.warn(
          `[sync] Resources refresh skipped: ${refErr instanceof Error ? refErr.message.slice(0, 260) : "unknown"}`
        );
      }

      try {
        currentStage = "companies";
        counts.companies = await syncCompanies(autotask);
        companiesOk = true;
      } catch (refErr) {
        console.warn(
          `[sync] Companies refresh skipped: ${refErr instanceof Error ? refErr.message.slice(0, 260) : "unknown"}`
        );
      }

      referenceRefreshSucceeded = picklistsOk && resourcesOk && companiesOk;
    }

    if (!includeReferences || counts.picklists === 0) {
      try {
        const qRes = await queryPg<{ value_id: string | number; label: string }>(
          `SELECT value_id, label
           FROM autotask_picklists
           WHERE entity_name = 'Tickets' AND field_name = 'queueID'`,
          [],
          "sync_excluded_queues"
        );
        for (const q of qRes.rows) {
          if (excludedCfg.names.has(q.label.trim().toLowerCase())) {
            excludedQueueIds.add(Number(q.value_id));
          }
        }
      } catch {
        // fallback to default excluded queue IDs
      }
    }

    // 2. Fetch Tickets:
    //    (a) Incremental/full window query
    //    (b) All currently-open tickets stored in PostgreSQL so status/note/SC changes on
    //        any dashboard ticket are ALWAYS picked up even if missed by lastActivityDate
    currentStage = "tickets_fetch";
    const lookbackIso =
      mode === "incremental" && prevState?.last_synced_at
        ? new Date(new Date(prevState.last_synced_at).getTime() - 10 * 60_000).toISOString()
        : new Date(startedAt.getTime() - sinceDays * 86400_000).toISOString();

    const rawTicketsMap = new Map<number, Record<string, unknown>>();
    const recentTickets = await autotask.queryAll<Record<string, unknown>>("Tickets", [
      {
        op: "gte",
        field: mode === "incremental" ? "lastActivityDate" : "createDate",
        value: lookbackIso,
      },
    ]);
    for (const t of recentTickets) {
      const id = toInt(t.id);
      if (id !== null) rawTicketsMap.set(id, t);
    }

    // Always pull currently open tickets on full sync so stale open tickets older than sinceDays are included
    if (mode === "full") {
      const openTickets = await autotask.queryAll<Record<string, unknown>>("Tickets", [
        { op: "noteq", field: "status", value: 5 },
      ]);
      for (const t of openTickets) {
        const id = toInt(t.id);
        if (id !== null) rawTicketsMap.set(id, t);
      }
    }

    // Always refresh all currently-open tickets in local PostgreSQL (catches status transitions,
    // closures, or edits made during downtime / outside the incremental cursor)
    const localOpenRes = await queryPg<{ id: string | number }>(
      `SELECT id FROM tickets WHERE NOT (status_id = ANY($1::int[]))`,
      [[...DONE_STATUS_IDS]],
      "sync_local_open_tickets"
    );
    const missingOpenIds = localOpenRes.rows
      .map((r) => Number(r.id))
      .filter((id) => Number.isFinite(id) && !rawTicketsMap.has(id));

    for (const idChunk of chunkArray(missingOpenIds, 50)) {
      const refreshedOpen = await autotask.queryAll<Record<string, unknown>>("Tickets", [
        { op: "in", field: "id", value: idChunk },
      ]);
      for (const t of refreshedOpen) {
        const id = toInt(t.id);
        if (id !== null) rawTicketsMap.set(id, t);
      }
    }

    const filteredTickets = [...rawTicketsMap.values()].filter((t) => {
      const qid = toInt(t.queueID);
      return qid === null || !excludedQueueIds.has(qid);
    });

    const syncedTicketIds: number[] = [];
    currentStage = "tickets_upsert";

    // 3. Upsert Tickets & maintain ticket_state_history
    await withTransaction(async (client) => {
      const holidays = await fetchHolidaysWithClient(client);

      for (const t of filteredTickets) {
        const id = toInt(t.id);
        const statusId = toInt(t.status);
        const createDateIso = toIsoOrNull(t.createDate);
        if (id === null || statusId === null || !createDateIso) continue;

        syncedTicketIds.push(id);
        const ticketNumber =
          typeof t.ticketNumber === "string" && t.ticketNumber.trim()
            ? t.ticketNumber.trim()
            : `T${id}`;
        const title = typeof t.title === "string" ? t.title : "(Untitled)";
        const companyId = toInt(t.companyID);
        const queueId = toInt(t.queueID);
        const assignedResourceId = toInt(t.assignedResourceID);
        const completedDateIso =
          toIsoOrNull(t.completedDate) ?? (DONE_STATUS_IDS.has(statusId) ? startedAt.toISOString() : null);

        const priorRes = await client.query<{
          status_id: number;
          assigned_resource_id: string | number | null;
          reopened_count: number | null;
        }>(
          `SELECT status_id, assigned_resource_id, reopened_count FROM tickets WHERE id = $1::bigint`,
          [id]
        );

        const prior = priorRes.rows[0] ?? null;
        const priorStatus = prior ? prior.status_id : null;
        let reopenedCount = prior?.reopened_count ?? 0;

        if (priorStatus !== null && DONE_STATUS_IDS.has(priorStatus) && REOPEN_STATUS_IDS.has(statusId)) {
          reopenedCount += 1;
        }

        await client.query(
          `INSERT INTO tickets
            (id, ticket_number, title, company_id, queue_id, status_id, assigned_resource_id,
             create_date, completed_date, reopened_count, updated_locally_at)
           VALUES ($1::bigint, $2, $3, $4::bigint, $5::bigint, $6::int, $7::bigint,
                   $8::timestamptz, $9::timestamptz, $10::int, NOW())
           ON CONFLICT (id)
           DO UPDATE SET
             ticket_number = EXCLUDED.ticket_number,
             title = EXCLUDED.title,
             company_id = EXCLUDED.company_id,
             queue_id = EXCLUDED.queue_id,
             status_id = EXCLUDED.status_id,
             assigned_resource_id = EXCLUDED.assigned_resource_id,
             completed_date = EXCLUDED.completed_date,
             reopened_count = GREATEST(tickets.reopened_count, EXCLUDED.reopened_count),
             updated_locally_at = NOW()`,
          [
            id,
            ticketNumber,
            title,
            companyId,
            queueId,
            statusId,
            assignedResourceId,
            createDateIso,
            completedDateIso,
            reopenedCount,
          ]
        );
        counts.tickets++;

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
          [id]
        );

        const latestHist = latestHistRes.rows[0] ?? null;
        const latestHistMatches =
          latestHist !== null &&
          latestHist.status_id === statusId &&
          toInt(latestHist.assigned_resource_id) === assignedResourceId;

        if (latestHistMatches) {
          // State already matches the latest recorded history entry; avoid inserting a duplicate.
          // If the ticket is now in a DONE status and that entry is still open, close it in place.
          if (DONE_STATUS_IDS.has(statusId) && latestHist.ended_at === null) {
            const closeIso = completedDateIso ?? startedAt.toISOString();
            const elapsedMins = businessMinutesBetween(
              new Date(latestHist.started_at),
              new Date(closeIso),
              holidays
            );
            await client.query(
              `UPDATE ticket_state_history
               SET ended_at = $1::timestamptz, business_minutes = $2::int
               WHERE id = $3::bigint`,
              [closeIso, elapsedMins, Number(latestHist.id)]
            );
          }
        } else {
          const openHistRes = await client.query<{ id: string | number; started_at: Date | string }>(
            `SELECT id, started_at
             FROM ticket_state_history
             WHERE ticket_id = $1::bigint AND ended_at IS NULL
             ORDER BY started_at DESC, id DESC`,
            [id]
          );

          for (const openRow of openHistRes.rows) {
            const elapsedMins = businessMinutesBetween(new Date(openRow.started_at), startedAt, holidays);
            await client.query(
              `UPDATE ticket_state_history
               SET ended_at = $1::timestamptz, business_minutes = $2::int
               WHERE id = $3::bigint`,
              [startedAt.toISOString(), elapsedMins, Number(openRow.id)]
            );
          }

          const newStartIso = latestHist === null && prior === null ? createDateIso : startedAt.toISOString();
          const endIso = DONE_STATUS_IDS.has(statusId) ? (completedDateIso ?? startedAt.toISOString()) : null;
          const bizMins = endIso ? businessMinutesBetween(new Date(newStartIso), new Date(endIso), holidays) : null;

          await client.query(
            `INSERT INTO ticket_state_history
              (ticket_id, status_id, assigned_resource_id, started_at, ended_at, business_minutes)
             VALUES ($1::bigint, $2::int, $3::bigint, $4::timestamptz, $5::timestamptz, $6::int)`,
            [id, statusId, assignedResourceId, newStartIso, endIso, bizMins]
          );
          counts.state_transitions++;
        }
      }
    }, "sync_tickets_upsert");

    // 4. Fetch & Upsert TicketNotes and TimeEntries, and collect ServiceCallTickets links
    //    (service_call_tickets are inserted AFTER parent service_calls are upserted so FK never fails)
    currentStage = "ticket_children";
    const ticketIdChunks = chunkArray(syncedTicketIds, 50);
    const serviceCallIds = new Set<number>();
    const pendingServiceCallLinks = new Map<string, { serviceCallId: number; ticketId: number }>();

    for (const idChunk of ticketIdChunks) {
      const [notes, timeEntries, scLinks] = await Promise.all([
        autotask.queryAll<Record<string, unknown>>("TicketNotes", [
          { op: "in", field: "ticketID", value: idChunk },
        ]),
        autotask.queryAll<Record<string, unknown>>("TimeEntries", [
          { op: "in", field: "ticketID", value: idChunk },
        ]),
        autotask.queryAll<Record<string, unknown>>("ServiceCallTickets", [
          { op: "in", field: "ticketID", value: idChunk },
        ]),
      ]);

      await withTransaction(async (client) => {
        for (const n of notes) {
          const id = toInt(n.id);
          const ticketId = toInt(n.ticketID);
          const created = toIsoOrNull(n.createDateTime);
          if (id === null || ticketId === null || !created) continue;

          const creatorResourceId = toInt(n.creatorResourceID);
          const noteTypeId = toInt(n.noteType);
          const publishId = toInt(n.publish);
          const title = typeof n.title === "string" ? n.title : "";
          const description = typeof n.description === "string" ? n.description : "";
          const automated = isAutomatedNote(creatorResourceId, noteTypeId, title);

          await client.query(
            `INSERT INTO ticket_notes
              (id, ticket_id, creator_resource_id, note_type_id, publish_id, title, description, create_date_time, is_automated_system)
             VALUES ($1::bigint, $2::bigint, $3::bigint, $4::int, $5::int, $6, $7, $8::timestamptz, $9::boolean)
             ON CONFLICT (id)
             DO UPDATE SET
               creator_resource_id = EXCLUDED.creator_resource_id,
               note_type_id = EXCLUDED.note_type_id,
               publish_id = EXCLUDED.publish_id,
               title = EXCLUDED.title,
               description = EXCLUDED.description,
               is_automated_system = EXCLUDED.is_automated_system`,
            [id, ticketId, creatorResourceId, noteTypeId, publishId, title, description, created, automated]
          );
          counts.ticket_notes++;
        }

        for (const te of timeEntries) {
          const id = toInt(te.id);
          const ticketId = toInt(te.ticketID);
          const dateWorked = toIsoOrNull(te.dateWorked) ?? toIsoOrNull(te.startDateTime);
          if (id === null || ticketId === null || !dateWorked) continue;

          const resourceId = toInt(te.resourceID);
          const startDt = toIsoOrNull(te.startDateTime);
          const endDt = toIsoOrNull(te.endDateTime);
          const hoursWorked = toFloat(te.hoursWorked);
          const isNonBillable = parseIsNonBillable(te);
          const summaryNotes = typeof te.summaryNotes === "string" ? te.summaryNotes : "";

          await client.query(
            `INSERT INTO time_entries
              (id, ticket_id, resource_id, date_worked, start_date_time, end_date_time, hours_worked, is_non_billable, summary_notes)
             VALUES ($1::bigint, $2::bigint, $3::bigint, $4::timestamptz, $5::timestamptz, $6::timestamptz, $7::double precision, $8::boolean, $9)
             ON CONFLICT (id)
             DO UPDATE SET
               resource_id = EXCLUDED.resource_id,
               date_worked = EXCLUDED.date_worked,
               start_date_time = EXCLUDED.start_date_time,
               end_date_time = EXCLUDED.end_date_time,
               hours_worked = EXCLUDED.hours_worked,
               is_non_billable = EXCLUDED.is_non_billable,
               summary_notes = EXCLUDED.summary_notes`,
            [id, ticketId, resourceId, dateWorked, startDt, endDt, hoursWorked, isNonBillable, summaryNotes]
          );
          counts.time_entries++;
        }

      }, "sync_ticket_children");

      for (const link of scLinks) {
        const scId = toInt(link.serviceCallID);
        const ticketId = toInt(link.ticketID);
        if (scId === null || ticketId === null) continue;
        serviceCallIds.add(scId);
        pendingServiceCallLinks.set(`${scId}:${ticketId}`, { serviceCallId: scId, ticketId });
      }
    }

    // 5. Fetch & Upsert ServiceCalls referenced by synced tickets BEFORE inserting service_call_tickets
    currentStage = "service_calls";
    for (const scChunk of chunkArray([...serviceCallIds], 50)) {
      const scItems = await autotask.queryAll<Record<string, unknown>>("ServiceCalls", [
        { op: "in", field: "id", value: scChunk },
      ]);

      await withTransaction(async (client) => {
        for (const sc of scItems) {
          const id = toInt(sc.id);
          const startDt = toIsoOrNull(sc.startDateTime);
          const endDt = toIsoOrNull(sc.endDateTime);
          if (id === null || !startDt || !endDt) continue;

          const statusId = toInt(sc.status) ?? 1;
          const isCanceled = SC_CANCELED_STATUS_IDS.has(statusId);
          const description = typeof sc.description === "string" ? sc.description : "";

          await client.query(
            `INSERT INTO service_calls (id, status_id, is_canceled, start_date_time, end_date_time, description)
             VALUES ($1::bigint, $2::int, $3::boolean, $4::timestamptz, $5::timestamptz, $6)
             ON CONFLICT (id)
             DO UPDATE SET
               status_id = EXCLUDED.status_id,
               is_canceled = EXCLUDED.is_canceled,
               start_date_time = EXCLUDED.start_date_time,
               end_date_time = EXCLUDED.end_date_time,
               description = EXCLUDED.description`,
            [id, statusId, isCanceled, startDt, endDt, description]
          );
          counts.service_calls++;
        }
      }, "sync_service_calls");
    }

    // 5b. Upsert service_call_tickets only when both parent service_call_id and ticket_id exist
    currentStage = "service_call_tickets";
    let skippedScLinks = 0;
    for (const linkChunk of chunkArray([...pendingServiceCallLinks.values()], 250)) {
      await withTransaction(async (client) => {
        for (const link of linkChunk) {
          const insertRes = await client.query(
            `INSERT INTO service_call_tickets (service_call_id, ticket_id)
             SELECT $1::bigint, $2::bigint
             WHERE EXISTS (SELECT 1 FROM service_calls sc WHERE sc.id = $1::bigint)
               AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = $2::bigint)
               AND NOT EXISTS (
                 SELECT 1 FROM service_call_tickets sct
                 WHERE sct.service_call_id = $1::bigint AND sct.ticket_id = $2::bigint
               )`,
            [link.serviceCallId, link.ticketId]
          );
          if (insertRes.rowCount && insertRes.rowCount > 0) {
            counts.service_call_tickets++;
          } else {
            const existsRes = await client.query<{ ok: boolean }>(
              `SELECT EXISTS (SELECT 1 FROM service_calls sc WHERE sc.id = $1::bigint) AS ok`,
              [link.serviceCallId]
            );
            if (!existsRes.rows[0]?.ok) {
              skippedScLinks++;
            }
          }
        }
      }, "sync_service_call_tickets");
    }
    if (skippedScLinks > 0) {
      console.warn(
        `[sync] Skipped ${skippedScLinks} service_call_tickets link(s) whose parent service_call_id could not be resolved`
      );
    }

    // 6. Compute First Response business minutes for synced tickets missing it
    currentStage = "first_responses";
    await withTransaction(async (client) => {
      const holidays = await fetchHolidaysWithClient(client);
      counts.first_responses_computed = await computeMissingFirstResponses(
        client,
        syncedTicketIds,
        holidays
      );
    }, "sync_first_responses");

    // 7. Optional nightly closeout snapshot persistence
    if (options.runSnapshots) {
      currentStage = "snapshots";
      const snap = await persistDailySnapshotsToPg();
      counts.snapshots_persisted = snap.persisted_count;
    }

    currentStage = "complete";
    const finishedAt = new Date();
    const result: SyncResult = {
      status: "ok",
      mode,
      started_at: startedAt.toISOString(),
      finished_at: finishedAt.toISOString(),
      duration_ms: finishedAt.getTime() - startedAt.getTime(),
      counts,
    };

    // Store startedAt as last_synced_at cursor so edits occurring mid-sync are never skipped
    await queryPg(
      `INSERT INTO app_sync_state (sync_key, last_synced_at, last_reference_refresh_at, last_status, last_summary, updated_at)
       VALUES ($1, $2::timestamptz, $3::timestamptz, $4, $5::jsonb, NOW())
       ON CONFLICT (sync_key)
       DO UPDATE SET
         last_synced_at = EXCLUDED.last_synced_at,
         last_reference_refresh_at = COALESCE(EXCLUDED.last_reference_refresh_at, app_sync_state.last_reference_refresh_at),
         last_status = EXCLUDED.last_status,
         last_summary = EXCLUDED.last_summary,
         updated_at = NOW()`,
      [
        SYNC_KEY,
        startedAt.toISOString(),
        referenceRefreshSucceeded ? finishedAt.toISOString() : null,
        "ok",
        JSON.stringify(result),
      ],
      "sync_state_upsert_ok"
    );

    return result;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Unexpected sync error";
    const causeCode = (err as { cause?: { code?: string }; code?: string })?.cause?.code ??
      (err as { code?: string })?.code;
    const safeError = causeCode ? `${rawMsg.slice(0, 280)} (code=${causeCode})` : rawMsg.slice(0, 320);
    const errorSummary = {
      status: "error",
      stage: currentStage,
      failed_at: new Date().toISOString(),
      error: safeError,
    };
    try {
      await queryPg(
        `INSERT INTO app_sync_state (sync_key, last_status, last_summary, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (sync_key)
         DO UPDATE SET
           last_status = EXCLUDED.last_status,
           last_summary = EXCLUDED.last_summary,
           updated_at = NOW()`,
        [SYNC_KEY, "error", JSON.stringify(errorSummary)],
        "sync_state_upsert_error"
      );
    } catch {
      // ignore state update failure
    }
    const wrapped = new Error(`[stage=${currentStage}] ${safeError}`);
    throw wrapped;
  } finally {
    globalThis.__autotaskSyncRunning = false;
  }
}
