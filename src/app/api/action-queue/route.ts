import { NextRequest, NextResponse } from "next/server";
import { getActionQueue } from "@/lib/metricsService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function parseOptionalInt(val: string | null): number | null {
  if (!val) return null;
  const n = Number(val);
  return Number.isSafeInteger(n) ? n : null;
}

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const onlyFlaggedParam = sp.get("only_flagged");
    const onlyFlagged = onlyFlaggedParam === null ? true : onlyFlaggedParam !== "false";

    const rows = await getActionQueue({
      flagCode: sp.get("flag_code"),
      resourceId: parseOptionalInt(sp.get("resource_id")),
      queueId: parseOptionalInt(sp.get("queue_id")),
      statusId: parseOptionalInt(sp.get("status_id")),
      companyId: parseOptionalInt(sp.get("company_id")),
      onlyFlagged,
    });

    return NextResponse.json(rows, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch {
    return NextResponse.json({ error: "Failed to load action queue" }, { status: 503 });
  }
}
