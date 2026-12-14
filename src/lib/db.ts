import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

declare global {
  // eslint-disable-next-line no-var
  var __autotaskPgPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __autotaskPgDevCooldownUntil: number | undefined;
  // eslint-disable-next-line no-var
  var __autotaskPgDevWarned: boolean | undefined;
}

const DEV_UNREACHABLE_COOLDOWN_MS = 60_000;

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
  params: unknown[] = []
): Promise<QueryResult<T>> {
  const pool = getPool();
  try {
    return await pool.query<T>(text, params);
  } catch (err) {
    if (process.env.NODE_ENV !== "production" && isPostgresConnectionError(err)) {
      markDevPostgresUnreachable();
    } else {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "UNKNOWN";
      console.error(`[pg] Query failed (code=${code})`);
    }
    throw new Error("Database query failed", { cause: err });
  }
}

export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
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
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : "UNKNOWN";
      console.error(`[pg] Transaction failed (code=${code})`);
    }
    throw new Error("Database transaction failed", { cause: err });
  } finally {
    client.release();
  }
}

export async function ensureSchema(): Promise<void> {
  const ddl = `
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
      first_response_biz_minutes INTEGER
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

    CREATE TABLE IF NOT EXISTS sync_state (
      sync_key TEXT PRIMARY KEY,
      last_synced_at TIMESTAMPTZ,
      last_reference_refresh_at TIMESTAMPTZ,
      last_status TEXT,
      last_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;

  await queryPg(ddl);
}

export async function checkPostgresHealth(): Promise<boolean> {
  if (!isPostgresConfigured() || isDevPostgresInCooldown()) return false;
  try {
    await queryPg("SELECT 1 AS ok");
    return true;
  } catch {
    return false;
  }
}
