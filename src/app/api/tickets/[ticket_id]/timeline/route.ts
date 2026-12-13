import { NextRequest, NextResponse } from "next/server";
import { getTicketTimeline } from "@/lib/metricsService";

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ ticket_id: string }> }
) {
  const { ticket_id } = await context.params;
  const id = Number(ticket_id);
  if (!Number.isInteger(id)) {
    return NextResponse.json({ detail: "Invalid ticket ID" }, { status: 400 });
  }
  const data = getTicketTimeline(id);
  if (!data) {
    return NextResponse.json({ detail: "Ticket not found" }, { status: 404 });
  }
  return NextResponse.json(data);
}
