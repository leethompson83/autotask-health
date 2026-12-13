import { NextRequest, NextResponse } from "next/server";
import { runDailySnapshots } from "@/lib/metricsService";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function POST(req: NextRequest) {
  try {
    let snapshotDate: string | undefined;
    const contentType = req.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await req.json().catch(() => null)) as { snapshot_date?: unknown } | null;
      if (body && body.snapshot_date !== undefined) {
        if (
          typeof body.snapshot_date !== "string" ||
          !DATE_RE.test(body.snapshot_date) ||
          Number.isNaN(Date.parse(`${body.snapshot_date}T00:00:00Z`))
        ) {
          return NextResponse.json(
            { error: "snapshot_date must be a valid YYYY-MM-DD date" },
            { status: 400 }
          );
        }
        snapshotDate = body.snapshot_date;
      }
    }

    const result = await runDailySnapshots(snapshotDate);
    return NextResponse.json(result, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Failed to persist daily snapshots" }, { status: 503 });
  }
}
