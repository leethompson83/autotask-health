import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var __autotaskPgPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __autotaskPgDevCooldownUntil: number | undefined;
  // eslint-disable-next-line no-var
  var __autotaskPgDevWarned: boolean | undefined;
  // eslint-disable-next-line no-var
  var __autotaskSchemaEnsured: boolean | undefined;
  // eslint-disable-next-line no-var
  var __autotaskSchemaPromise: Promise<void> | undefined;
}

const DEV_UNREACHABLE_COOLDOWN_MS = 60_000;

const SAFE_PG_MESSAGE_CODES = new Set([
  "42703", // undefined_column
  "42P01", // undefined_table
  "42P10", // invalid_column_reference (e.g. ON CONFLICT target)
  "42601", // syntax_error
  "42804", // datatype_mismatch
  "42883", // undefined_function
  "22P02", // invalid_text_representation
  "23502", // not_null_violation
  "23503", // foreign_key_violation
  "23505", // unique_violation
]);

export function isPostgresConfigured(): boolean {
  const url = process.env.DATABASE_URL?.trim();
  return Boolean(url && url.length > 0);
}

export function isDevPostgresInCooldown(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  return Boolean(
    globalThis.__autotaskPgDevCooldownUntil &&
      Date.now() < globalThis.__autotaskPgDevCooldownUntil
  );
}

export function markDevPostgresUnreachable(): void {
  if (process.env.NODE_ENV === "production") return;
  globalThis.__autotaskPgDevCooldownUntil = Date.now() + DEV_UNREACHABLE_COOLDOWN_MS;
  if (!globalThis.__autotaskPgDevWarned) {
    globalThis.__autotaskPgDevWarned = true;
    console.warn(
      "[pg] PostgreSQL host in DATABASE_URL is unreachable from this dev environment; using in-memory preview dataset."
    );
  }
}

export function isPostgresConnectionError(err: unknown): boolean {
  const inspect = (e: unknown): boolean => {
    if (!e || typeof e !== "object") return false;
    const rec = e as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown[] };
    const code = typeof rec.code === "string" ? rec.code : "";
    if (
      code === "ECONNREFUSED" ||
      code === "ENOTFOUND" ||
      code === "ETIMEDOUT" ||
      code === "EHOSTUNREACH" ||
      code === "ENETUNREACH" ||
      code === "ECONNRESET" ||
      code === "57P01" ||
      code === "08001" ||
      code === "08006"
    ) {
      return true;
    }
    const msg = typeof rec.message === "string" ? rec.message.toLowerCase() : "";
    if (
      msg.includes("connection terminated") ||
      msg.includes("timeout exceeded when trying to connect") ||
      msg.includes("connect econnrefused") ||
      msg.includes("getaddrinfo enotfound")
    ) {
      return true;
    }
    if (Array.isArray(rec.errors) && rec.errors.some((sub) => inspect(sub))) {
      return true;
    }
    if (rec.cause) return inspect(rec.cause);
    return false;
  };
  return inspect(err);
}

function summarizeSql(sql?: string): string {
  if (!sql) return "unnamed";
  const singleLine = sql.replace(/\s+/g, " ").trim();
  return singleLine.length > 90 ? `${singleLine.slice(0, 90)}...` : singleLine;
}

function formatPgErrorLog(
  kind: "Query" | "Transaction",
  err: unknown,
  label?: string,
  sql?: string
): string {
  const rec =
    typeof err === "object" && err !== null
      ? (err as {
          code?: unknown;
          message?: unknown;
          table?: unknown;
          column?: unknown;
          constraint?: unknown;
        })
      : {};
  const code = typeof rec.code === "string" ? rec.code : "UNKNOWN";
  const contextLabel = label ? label : summarizeSql(sql);

  const parts = [`code=${code}`, `query=${contextLabel}`];
  if (typeof rec.table === "string" && rec.table) {
    parts.push(`table=${rec.table}`);
  }
  if (typeof rec.column === "string" && rec.column) {
    parts.push(`column=${rec.column}`);
  }
  if (typeof rec.constraint === "string" && rec.constraint) {
    parts.push(`constraint=${rec.constraint}`);
  }

  let detail = "";
  if (SAFE_PG_MESSAGE_CODES.has(code) && typeof rec.message === "string" && rec.message.trim()) {
    const cleanMsg = rec.message.replace(/\s+/g, " ").trim().slice(0, 220);
    detail = `: ${cleanMsg}`;
  }

  return `[pg] ${kind} failed (${parts.join(", ")})${detail}`;
}

function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error("DATABASE_URL is not configured");
  }

  const sslMode = process.env.DATABASE_SSL?.trim().toLowerCase();
  const ssl =
    sslMode === "true" || sslMode === "require" || sslMode === "1"
      ? { rejectUnauthorized: false }
      : undefined;

  const pool = new Pool({
    connectionString,
    ssl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000,
  });

  pool.on("error", (err) => {
    if (process.env.NODE_ENV !== "production" && isPostgresConnectionError(err)) {
      markDevPostgresUnreachable();
      return;
    }
    console.error("[pg] Unexpected idle client error:", err.message);
  });

  return pool;
}

export function getPool(): Pool {
  if (!globalThis.__autotaskPgPool) {
    globalThis.__autotaskPgPool = createPool();
  }
  return globalThis.__autotaskPgPool;
}

export async function queryPg<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
  label?: string
): Promise<QueryResult<T>> {
  const pool = getPool();
  try {
    return await pool.query<T>(text, params);
  } catch (err) {
    if (process.env.NODE_ENV !== "production" && isPostgresConnectionError(err)) {
      markDevPostgresUnreachable();
    } else {
      console.error(formatPgErrorLog("Query", err, label, text));
    }
    throw new Error("Database query failed", { cause: err });
  }
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
  label?: string
): Promise<T> {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback error
    }
    if (process.env.NODE_ENV !== "production" && isPostgresConnectionError(err)) {
      markDevPostgresUnreachable();
    } else {
      console.error(formatPgErrorLog("Transaction", err, label));
    }
    throw new Error("Database transaction failed", { cause: err });
  } finally {
    client.release();
  }
}

const BASE_TABLES_DDL = `
  CREATE TABLE IF NOT EXISTS autotask_picklists (
    id SERIAL PRIMARY KEY,
    entity_name TEXT NOT NULL,
    field_name TEXT NOT NULL,
    value_id BIGINT NOT NULL,
    label TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    status_bucket TEXT,
    UNIQUE (entity_name, field_name, value_id)
  );

  CREATE TABLE IF NOT EXISTS companies (
    id BIGINT PRIMARY KEY,
    company_name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
  );

  CREATE TABLE IF NOT EXISTS resources (
    id BIGINT PRIMARY KEY,
    first_name TEXT,
    last_name TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_system_account BOOLEAN NOT NULL DEFAULT FALSE
  );

  CREATE TABLE IF NOT EXISTS tickets (
    id BIGINT PRIMARY KEY,
    ticket_number TEXT NOT NULL,
    title TEXT NOT NULL,
    company_id BIGINT,
    queue_id BIGINT,
    status_id INTEGER NOT NULL,
    assigned_resource_id BIGINT,
    create_date TIMESTAMPTZ NOT NULL,
    completed_date TIMESTAMPTZ,
    reopened_count INTEGER NOT NULL DEFAULT 0,
    first_response_resource_id BIGINT,
    first_response_biz_minutes INTEGER,
    updated_locally_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS ticket_notes (
    id BIGINT PRIMARY KEY,
    ticket_id BIGINT NOT NULL,
    creator_resource_id BIGINT,
    note_type_id INTEGER,
    publish_id INTEGER,
    title TEXT,
    description TEXT,
    create_date_time TIMESTAMPTZ NOT NULL,
    is_automated_system BOOLEAN NOT NULL DEFAULT FALSE
  );

  CREATE TABLE IF NOT EXISTS time_entries (
    id BIGINT PRIMARY KEY,
    ticket_id BIGINT NOT NULL,
    resource_id BIGINT,
    date_worked TIMESTAMPTZ NOT NULL,
    start_date_time TIMESTAMPTZ,
    end_date_time TIMESTAMPTZ,
    hours_worked DOUBLE PRECISION NOT NULL DEFAULT 0,
    is_non_billable BOOLEAN NOT NULL DEFAULT FALSE,
    summary_notes TEXT
  );

  CREATE TABLE IF NOT EXISTS service_calls (
    id BIGINT PRIMARY KEY,
    status_id INTEGER NOT NULL,
    is_canceled BOOLEAN NOT NULL DEFAULT FALSE,
    start_date_time TIMESTAMPTZ NOT NULL,
    end_date_time TIMESTAMPTZ NOT NULL,
    description TEXT
  );

  CREATE TABLE IF NOT EXISTS service_call_tickets (
    service_call_id BIGINT NOT NULL,
    ticket_id BIGINT NOT NULL,
    PRIMARY KEY (service_call_id, ticket_id)
  );

  CREATE TABLE IF NOT EXISTS ticket_state_history (
    id BIGSERIAL PRIMARY KEY,
    ticket_id BIGINT NOT NULL,
    status_id INTEGER NOT NULL,
    assigned_resource_id BIGINT,
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ,
    business_minutes INTEGER
  );

  CREATE TABLE IF NOT EXISTS daily_ticket_snapshots (
    id BIGSERIAL PRIMARY KEY,
    snapshot_date DATE NOT NULL,
    ticket_id BIGINT NOT NULL,
    assigned_resource_id BIGINT,
    status_id INTEGER NOT NULL,
    is_stale BOOLEAN NOT NULL DEFAULT FALSE,
    flags JSONB NOT NULL DEFAULT '[]'::jsonb
  );

  CREATE TABLE IF NOT EXISTS company_holidays (
    holiday_date DATE PRIMARY KEY,
    name TEXT
  );

  CREATE TABLE IF NOT EXISTS app_sync_state (
    sync_key TEXT PRIMARY KEY,
    last_synced_at TIMESTAMPTZ,
    last_reference_refresh_at TIMESTAMPTZ,
    last_status TEXT,
    last_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`;

// Non-destructive, idempotent column migrations so existing production tables
// created by earlier schemas always have every column queried by this app.
const COLUMN_MIGRATIONS_DDL = `
  ALTER TABLE autotask_picklists
    ADD COLUMN IF NOT EXISTS entity_name TEXT,
    ADD COLUMN IF NOT EXISTS field_name TEXT,
    ADD COLUMN IF NOT EXISTS value_id BIGINT,
    ADD COLUMN IF NOT EXISTS label TEXT,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS status_bucket TEXT;

  ALTER TABLE companies
    ADD COLUMN IF NOT EXISTS company_name TEXT,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

  ALTER TABLE resources
    ADD COLUMN IF NOT EXISTS first_name TEXT,
    ADD COLUMN IF NOT EXISTS last_name TEXT,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS is_system_account BOOLEAN NOT NULL DEFAULT FALSE;

  ALTER TABLE tickets
    ADD COLUMN IF NOT EXISTS ticket_number TEXT,
    ADD COLUMN IF NOT EXISTS title TEXT,
    ADD COLUMN IF NOT EXISTS company_id BIGINT,
    ADD COLUMN IF NOT EXISTS queue_id BIGINT,
    ADD COLUMN IF NOT EXISTS status_id INTEGER,
    ADD COLUMN IF NOT EXISTS assigned_resource_id BIGINT,
    ADD COLUMN IF NOT EXISTS create_date TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS completed_date TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reopened_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS first_response_resource_id BIGINT,
    ADD COLUMN IF NOT EXISTS first_response_biz_minutes INTEGER,
    ADD COLUMN IF NOT EXISTS updated_locally_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

  ALTER TABLE ticket_notes
    ADD COLUMN IF NOT EXISTS ticket_id BIGINT,
    ADD COLUMN IF NOT EXISTS creator_resource_id BIGINT,
    ADD COLUMN IF NOT EXISTS note_type_id INTEGER,
    ADD COLUMN IF NOT EXISTS publish_id INTEGER,
    ADD COLUMN IF NOT EXISTS title TEXT,
    ADD COLUMN IF NOT EXISTS description TEXT,
    ADD COLUMN IF NOT EXISTS create_date_time TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS is_automated_system BOOLEAN NOT NULL DEFAULT FALSE;

  ALTER TABLE time_entries
    ADD COLUMN IF NOT EXISTS ticket_id BIGINT,
    ADD COLUMN IF NOT EXISTS resource_id BIGINT,
    ADD COLUMN IF NOT EXISTS date_worked TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS start_date_time TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS end_date_time TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS hours_worked DOUBLE PRECISION NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_non_billable BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS summary_notes TEXT;

  ALTER TABLE service_calls
    ADD COLUMN IF NOT EXISTS status_id INTEGER,
    ADD COLUMN IF NOT EXISTS is_canceled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS start_date_time TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS end_date_time TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS description TEXT;

  ALTER TABLE service_call_tickets
    ADD COLUMN IF NOT EXISTS service_call_id BIGINT,
    ADD COLUMN IF NOT EXISTS ticket_id BIGINT;

  ALTER TABLE ticket_state_history
    ADD COLUMN IF NOT EXISTS ticket_id BIGINT,
    ADD COLUMN IF NOT EXISTS status_id INTEGER,
    ADD COLUMN IF NOT EXISTS assigned_resource_id BIGINT,
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS business_minutes INTEGER;

  ALTER TABLE daily_ticket_snapshots
    ADD COLUMN IF NOT EXISTS snapshot_date DATE,
    ADD COLUMN IF NOT EXISTS ticket_id BIGINT,
    ADD COLUMN IF NOT EXISTS assigned_resource_id BIGINT,
    ADD COLUMN IF NOT EXISTS status_id INTEGER,
    ADD COLUMN IF NOT EXISTS is_stale BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS flags JSONB NOT NULL DEFAULT '[]'::jsonb;

  ALTER TABLE company_holidays
    ADD COLUMN IF NOT EXISTS holiday_date DATE,
    ADD COLUMN IF NOT EXISTS name TEXT;

  ALTER TABLE app_sync_state
    ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_reference_refresh_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_status TEXT,
    ADD COLUMN IF NOT EXISTS last_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
`;

const CONSTRAINT_SAFETY_DDL = `
  ALTER TABLE tickets
    ALTER COLUMN updated_locally_at SET DEFAULT NOW();

  UPDATE tickets
  SET updated_locally_at = NOW()
  WHERE updated_locally_at IS NULL;

  ALTER TABLE time_entries
    ALTER COLUMN is_non_billable SET DEFAULT FALSE;

  UPDATE time_entries
  SET is_non_billable = FALSE
  WHERE is_non_billable IS NULL;

  DELETE FROM service_call_tickets sct
  WHERE NOT EXISTS (
    SELECT 1 FROM service_calls sc WHERE sc.id = sct.service_call_id
  );

  DO $$
  DECLARE
    col RECORD;
    default_expr TEXT;
    has_sct_id BOOLEAN;
    max_sct_id BIGINT;
  BEGIN
    -- If legacy service_call_tickets has an id column without a default/sequence, attach one safely
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'service_call_tickets'
        AND column_name = 'id'
        AND is_nullable = 'NO'
        AND column_default IS NULL
        AND data_type IN ('smallint', 'integer', 'bigint')
    ) INTO has_sct_id;

    IF has_sct_id THEN
      CREATE SEQUENCE IF NOT EXISTS service_call_tickets_id_seq;
      EXECUTE 'SELECT COALESCE(MAX(id), 0) FROM service_call_tickets' INTO max_sct_id;
      PERFORM setval('service_call_tickets_id_seq', max_sct_id + 1, false);
      EXECUTE 'ALTER TABLE service_call_tickets ALTER COLUMN id SET DEFAULT nextval(''service_call_tickets_id_seq'')';
    END IF;

    -- Ensure any legacy non-PK, non-FK NOT NULL column lacking a DB default gets a safe type default
    FOR col IN
      SELECT c.table_schema, c.table_name, c.column_name, c.data_type
      FROM information_schema.columns c
      WHERE c.table_schema = current_schema()
        AND c.table_name IN (
          'tickets',
          'companies',
          'resources',
          'autotask_picklists',
          'ticket_notes',
          'time_entries',
          'service_calls',
          'service_call_tickets',
          'ticket_state_history',
          'daily_ticket_snapshots'
        )
        AND c.is_nullable = 'NO'
        AND c.column_default IS NULL
        AND c.is_identity = 'NO'
        AND NOT EXISTS (
          SELECT 1
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
           AND tc.table_schema = kcu.table_schema
          WHERE tc.table_schema = c.table_schema
            AND tc.table_name = c.table_name
            AND kcu.column_name = c.column_name
            AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')
        )
    LOOP
      default_expr := CASE
        WHEN col.data_type = 'boolean' THEN 'FALSE'
        WHEN col.data_type IN ('timestamp without time zone', 'timestamp with time zone') THEN 'NOW()'
        WHEN col.data_type = 'date' THEN 'CURRENT_DATE'
        WHEN col.data_type IN ('smallint', 'integer', 'bigint', 'numeric', 'real', 'double precision') THEN '0'
        WHEN col.data_type IN ('text', 'character varying', 'character') THEN ''''''
        WHEN col.data_type = 'json' THEN '''{}''::json'
        WHEN col.data_type = 'jsonb' THEN '''{}''::jsonb'
        ELSE NULL
      END;

      IF default_expr IS NOT NULL THEN
        EXECUTE format(
          'ALTER TABLE %I.%I ALTER COLUMN %I SET DEFAULT %s',
          col.table_schema,
          col.table_name,
          col.column_name,
          default_expr
        );
      END IF;
    END LOOP;
  END $$;
`;

export async function ensureSchema(): Promise<void> {
  await queryPg(BASE_TABLES_DDL, [], "ensure_schema_tables");
  await queryPg(COLUMN_MIGRATIONS_DDL, [], "ensure_schema_columns");
  await queryPg(CONSTRAINT_SAFETY_DDL, [], "ensure_schema_defaults");
  globalThis.__autotaskSchemaEnsured = true;
}

export async function ensureSchemaOnce(): Promise<void> {
  if (globalThis.__autotaskSchemaEnsured) return;
  if (!globalThis.__autotaskSchemaPromise) {
    globalThis.__autotaskSchemaPromise = ensureSchema().catch((err) => {
      globalThis.__autotaskSchemaPromise = undefined;
      throw err;
    });
  }
  await globalThis.__autotaskSchemaPromise;
}

export async function checkPostgresHealth(): Promise<boolean> {
  if (!isPostgresConfigured() || isDevPostgresInCooldown()) return false;
  try {
    await queryPg("SELECT 1 AS ok", [], "health_check");
    return true;
  } catch {
    return false;
  }
}
