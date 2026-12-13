import { NextRequest, NextResponse } from "next/server";
import { getActionQueue } from "@/lib/metricsService";

function parseOptionalInt(val: string | null): number | null {
  if (!val) return null;
  const n = Number(val);
  return Number.isInteger(n) ? n : null;
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const onlyFlaggedParam = sp.get("only_flagged");
  const onlyFlagged = onlyFlaggedParam === null ? true : onlyFlaggedParam !== "false";

  const rows = getActionQueue({
    flagCode: sp.get("flag_code"),
    resourceId: parseOptionalInt(sp.get("resource_id")),
    queueId: parseOptionalInt(sp.get("queue_id")),
    statusId: parseOptionalInt(sp.get("status_id")),
    companyId: parseOptionalInt(sp.get("company_id")),
    onlyFlagged,
  });

  return NextResponse.json(rows);
}
