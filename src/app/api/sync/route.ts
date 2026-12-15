import { createHash, timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import {
  getSyncStatus,
  runAutotaskSync,
  SyncMode,
  SyncOptions,
} from "@/lib/syncService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function verifyBearerSecret(authHeader: string | null, expectedSecret: string): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const provided = authHeader.slice("Bearer ".length).trim();
  if (!provided) return false;

  const providedHash = createHash("sha256").update(provided, "utf8").digest();
  const expectedHash = createHash("sha256").update(expectedSecret, "utf8").digest();
  return timingSafeEqual(providedHash, expectedHash);
}

export async function GET() {
  try {
    const status = await getSyncStatus();
    return NextResponse.json(status, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    const code = (err as { code?: string })?.code ?? "UNKNOWN";
    console.warn(`[api/sync] Failed to fetch sync status (code=${code})`);
    return NextResponse.json(
      { error: "Unable to read sync status" },
      { status: 503 }
    );
  }
}

export async function POST(request: Request) {
  const configuredSecret = process.env.SYNC_API_SECRET?.trim();
  if (configuredSecret) {
    const authHeader = request.headers.get("authorization");
    if (!verifyBearerSecret(authHeader, configuredSecret)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  let body: Record<string, unknown> = {};
  try {
    const rawText = await request.text();
    if (rawText.trim().length > 0) {
      const parsed: unknown = JSON.parse(rawText);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return NextResponse.json(
          { error: "Request body must be a JSON object" },
          { status: 400 }
        );
      }
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const options: SyncOptions = {};

  if (body.mode !== undefined) {
    if (body.mode !== "incremental" && body.mode !== "full") {
      return NextResponse.json(
        { error: "mode must be 'incremental' or 'full'" },
        { status: 400 }
      );
    }
    options.mode = body.mode as SyncMode;
  }

  if (body.sinceDays !== undefined) {
    if (
      typeof body.sinceDays !== "number" ||
      !Number.isInteger(body.sinceDays) ||
      body.sinceDays < 1 ||
      body.sinceDays > 365
    ) {
      return NextResponse.json(
        { error: "sinceDays must be an integer between 1 and 365" },
        { status: 400 }
      );
    }
    options.sinceDays = body.sinceDays;
  }

  if (body.includeReferences !== undefined) {
    if (typeof body.includeReferences !== "boolean") {
      return NextResponse.json(
        { error: "includeReferences must be a boolean" },
        { status: 400 }
      );
    }
    options.includeReferences = body.includeReferences;
  }

  if (body.runSnapshots !== undefined) {
    if (typeof body.runSnapshots !== "boolean") {
      return NextResponse.json(
        { error: "runSnapshots must be a boolean" },
        { status: 400 }
      );
    }
    options.runSnapshots = body.runSnapshots;
  }

  try {
    const result = await runAutotaskSync(options);
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "UNKNOWN_ERROR";

    if (message === "SYNC_ALREADY_RUNNING") {
      return NextResponse.json(
        { error: "A sync is already in progress" },
        { status: 409 }
      );
    }
    if (message === "AUTOTASK_NOT_CONFIGURED") {
      return NextResponse.json(
        { error: "Autotask API credentials are not configured" },
        { status: 503 }
      );
    }
    if (message === "DATABASE_NOT_CONFIGURED") {
      return NextResponse.json(
        { error: "DATABASE_URL is not configured" },
        { status: 503 }
      );
    }

    const stageMatch = message.match(/^\[stage=([a-z_]+)\]/);
    const stage = stageMatch ? stageMatch[1] : "unknown";
    console.warn(`[api/sync] Autotask sync failed (${message.slice(0, 180)})`);
    return NextResponse.json(
      { error: "Autotask sync failed", stage },
      { status: 502 }
    );
  }
}
