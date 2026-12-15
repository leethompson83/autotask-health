import { NextRequest, NextResponse } from "next/server";
import { getTicketTimeline } from "@/lib/metricsService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ ticket_id: string }> }
) {
  try {
    const { ticket_id } = await context.params;
    const id = Number(ticket_id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return NextResponse.json({ detail: "Invalid ticket ID" }, { status: 400 });
    }
    const data = await getTicketTimeline(id);
    if (!data) {
      return NextResponse.json({ detail: "Ticket not found" }, { status: 404 });
    }
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch {
    return NextResponse.json({ error: "Failed to load ticket timeline" }, { status: 503 });
  }
}
