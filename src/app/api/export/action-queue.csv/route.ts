import { NextRequest, NextResponse } from "next/server";
import { getActionQueue, toCsv } from "@/lib/metricsService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const onlyFlaggedParam = req.nextUrl.searchParams.get("only_flagged");
    const onlyFlagged = onlyFlaggedParam === null ? true : onlyFlaggedParam !== "false";

    const rows = await getActionQueue({ onlyFlagged });
    const flatRows = rows.map((r) => ({
      ticket_number: r.ticket_number,
      title: r.title,
      company: r.company,
      queue: r.queue,
      status: r.status,
      owner: r.owner,
      is_stale: r.is_stale,
      stale_biz_days: r.stale_biz_days,
      days_since_progress: r.days_since_progress,
      flags: r.flags.map((f) => `${f.code}: ${f.message}`).join("; "),
    }));

    const csv = toCsv(flatRows);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": "attachment; filename=daily_action_queue.csv",
        "Cache-Control": "no-store, max-age=0",
      },
    });
  } catch {
    return NextResponse.json({ error: "Failed to export action queue CSV" }, { status: 503 });
  }
}
