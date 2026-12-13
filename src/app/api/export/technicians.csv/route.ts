import { NextRequest, NextResponse } from "next/server";
import { getTechnicianScorecard, toCsv } from "@/lib/metricsService";

export async function GET(req: NextRequest) {
  const raw = Number(req.nextUrl.searchParams.get("days") ?? "30");
  const days = Number.isFinite(raw) ? Math.min(365, Math.max(1, Math.round(raw))) : 30;

  const rows = getTechnicianScorecard(days);
  const csv = toCsv(rows as unknown as Record<string, unknown>[]);

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename=technician_scorecard_${days}d.csv`,
    },
  });
}
