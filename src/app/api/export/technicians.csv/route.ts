import { NextRequest, NextResponse } from "next/server";
import { getTechnicianScorecard, toCsv } from "@/lib/metricsService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const raw = Number(req.nextUrl.searchParams.get("days") ?? "30");
    const days = Number.isFinite(raw) ? Math.min(365, Math.max(1, Math.round(raw))) : 30;

    const rows = await getTechnicianScorecard(days);
    const csv = toCsv(rows as unknown as Record<string, unknown>[]);

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename=technician_scorecard_${days}d.csv`,
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch {
    return NextResponse.json({ error: "Failed to export technician scorecard CSV" }, { status: 503 });
  }
}
