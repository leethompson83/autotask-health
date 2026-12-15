#!/usr/bin/env node
/**
 * Scheduled Autotask REST API sync worker.
 *
 * Triggers POST ${SYNC_TARGET_URL}/api/sync on a fixed schedule (default every
 * 15 minutes during business hours in BUSINESS_TZ) and persists a weekday
 * closeout snapshot after 17:15 local time.
 *
 * CLI flags:
 *   --once        Run one sync immediately and exit
 *   --full        Force a full sync (including picklists, resources, companies)
 *   --snapshots   Also persist daily ticket snapshots after syncing
 */

const args = new Set(process.argv.slice(2));
const RUN_ONCE = args.has("--once");
const FORCE_FULL = args.has("--full");
const FORCE_SNAPSHOTS = args.has("--snapshots");

function parseTargetUrl(raw) {
  const fallback = "http://web:3000";
  const value = (raw || fallback).trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("SYNC_TARGET_URL must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("SYNC_TARGET_URL must use http: or https:");
  }
  return parsed.origin;
}

function parseBoundedInt(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseBool(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  return fallback;
}

const TARGET_ORIGIN = parseTargetUrl(process.env.SYNC_TARGET_URL);
const SYNC_API_SECRET = (process.env.SYNC_API_SECRET || "").trim();
const INTERVAL_MINUTES = parseBoundedInt(process.env.SYNC_INTERVAL_MINUTES, 15, 1, 1440);
const BUSINESS_HOURS_ONLY = parseBool(process.env.SYNC_BUSINESS_HOURS_ONLY, true);
const BUSINESS_TZ = (process.env.BUSINESS_TZ || "America/Chicago").trim();
const SYNC_TIMEOUT_MS = parseBoundedInt(process.env.SYNC_TIMEOUT_MS, 600_000, 10_000, 1_800_000);

let shuttingDown = false;
let timerHandle = null;
let lastSnapshotDate = null;

function getLocalClock(date = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: BUSINESS_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((p) => [p.type, p.value])
  );
  const weekday = parts.weekday || "Mon";
  const isWeekday = weekday !== "Sat" && weekday !== "Sun";
  const hour = Number.parseInt(parts.hour || "0", 10) % 24;
  const minute = Number.parseInt(parts.minute || "0", 10);
  const minuteOfDay = hour * 60 + minute;
  const dateKey = `${parts.year}-${parts.month}-${parts.day}`;

  return { isWeekday, hour, minute, minuteOfDay, dateKey };
}

function isWithinSyncWindow(clock) {
  if (!BUSINESS_HOURS_ONLY) return true;
  // Mon-Fri 07:30 - 17:30 in BUSINESS_TZ
  return clock.isWeekday && clock.minuteOfDay >= 7 * 60 + 30 && clock.minuteOfDay <= 17 * 60 + 30;
}

function shouldRunCloseoutSnapshot(clock) {
  if (!clock.isWeekday) return false;
  if (lastSnapshotDate === clock.dateKey) return false;
  // Trigger once per weekday at/after 17:15 local time
  return clock.minuteOfDay >= 17 * 60 + 15;
}

function sleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === "function") t.unref();
  });
}

async function waitForWebReady(maxAttempts = 24) {
  const healthUrl = `${TARGET_ORIGIN}/api/health`;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (shuttingDown) return false;
    try {
      const res = await fetch(healthUrl, {
        method: "GET",
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        return true;
      }
      console.log(
        `[sync-worker] Waiting for web service (${attempt}/${maxAttempts}, status=${res.status})...`
      );
    } catch {
      console.log(
        `[sync-worker] Waiting for web service (${attempt}/${maxAttempts})...`
      );
    }
    await sleep(5000);
  }
  return false;
}

async function triggerSync(payload) {
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (SYNC_API_SECRET) {
    headers.Authorization = `Bearer ${SYNC_API_SECRET}`;
  }

  const res = await fetch(`${TARGET_ORIGIN}/api/sync`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(SYNC_TIMEOUT_MS),
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const baseErr =
      (json && typeof json.error === "string" && json.error) ||
      `HTTP ${res.status}`;
    const stageSuffix =
      json && typeof json.stage === "string" && json.stage ? ` (stage=${json.stage})` : "";
    return { ok: false, status: res.status, error: `${baseErr}${stageSuffix}` };
  }

  return { ok: true, status: res.status, data: json };
}

async function runScheduledTick(isStartup = false) {
  if (shuttingDown) return;

  const clock = getLocalClock();
  const runSnapshots = FORCE_SNAPSHOTS || shouldRunCloseoutSnapshot(clock);

  if (!RUN_ONCE && !isStartup && !isWithinSyncWindow(clock) && !runSnapshots) {
    return;
  }
  if (!RUN_ONCE && isStartup && !isWithinSyncWindow(clock) && !runSnapshots) {
    console.log(
      `[sync-worker] Outside business hours (${BUSINESS_TZ}); waiting for next active window.`
    );
    return;
  }

  const payload = {};
  if (FORCE_FULL) {
    payload.mode = "full";
    payload.includeReferences = true;
  }
  if (runSnapshots) {
    payload.runSnapshots = true;
  }

  console.log(
    `[sync-worker] Starting Autotask sync (mode=${payload.mode ?? "auto"}, snapshots=${Boolean(
      payload.runSnapshots
    )})...`
  );

  try {
    const result = await triggerSync(payload);
    if (result.ok) {
      if (runSnapshots) {
        lastSnapshotDate = clock.dateKey;
      }
      const counts = result.data?.counts ?? {};
      const durationMs = result.data?.duration_ms ?? 0;
      console.log(
        `[sync-worker] Sync complete in ${durationMs}ms: tickets=${counts.tickets ?? 0}, notes=${
          counts.ticket_notes ?? 0
        }, time_entries=${counts.time_entries ?? 0}, service_calls=${
          counts.service_calls ?? 0
        }, snapshots=${counts.snapshots_persisted ?? 0}`
      );
      return true;
    }

    if (result.status === 409) {
      console.log("[sync-worker] Sync already in progress; skipping this tick.");
      return true;
    }

    console.warn(
      `[sync-worker] Sync returned status=${result.status}: ${result.error}`
    );
    return false;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unexpected error";
    console.warn(`[sync-worker] Sync request failed: ${msg}`);
    return false;
  }
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[sync-worker] Received ${signal}, shutting down cleanly.`);
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

async function main() {
  console.log(
    `[sync-worker] Initialized (target=${TARGET_ORIGIN}, interval=${INTERVAL_MINUTES}m, businessHoursOnly=${BUSINESS_HOURS_ONLY}, tz=${BUSINESS_TZ})`
  );

  const ready = await waitForWebReady(RUN_ONCE ? 6 : 24);
  if (!ready && !RUN_ONCE) {
    console.warn(
      "[sync-worker] Web service did not report healthy during startup wait; continuing on schedule."
    );
  }

  if (RUN_ONCE) {
    const ok = await runScheduledTick(true);
    process.exit(ok ? 0 : 1);
  }

  await runScheduledTick(true);

  if (!shuttingDown) {
    const intervalMs = INTERVAL_MINUTES * 60_000;
    timerHandle = setInterval(() => {
      void runScheduledTick(false);
    }, intervalMs);
  }
}

main().catch((err) => {
  console.error(
    `[sync-worker] Fatal startup error: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
});
