import { NextRequest, NextResponse } from "next/server";
import { updateTicketState } from "@/lib/metricsService";
import { STATUS_RULES } from "@/lib/rulesConfig";

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ ticket_id: string }> }
) {
  try {
    const { ticket_id } = await context.params;
    const id = Number(ticket_id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Invalid ticket ID" }, { status: 400 });
    }

    const body = (await req.json().catch(() => null)) as {
      status_id?: unknown;
      assigned_resource_id?: unknown;
    } | null;

    if (!body || typeof body.status_id !== "number" || !Number.isSafeInteger(body.status_id)) {
      return NextResponse.json({ error: "Valid integer status_id is required" }, { status: 400 });
    }
    if (!(body.status_id in STATUS_RULES)) {
      return NextResponse.json({ error: "Unknown status_id" }, { status: 400 });
    }

    let assignedResourceId: number | null = null;
    if (body.assigned_resource_id !== undefined && body.assigned_resource_id !== null) {
      if (
        typeof body.assigned_resource_id !== "number" ||
        !Number.isSafeInteger(body.assigned_resource_id) ||
        body.assigned_resource_id <= 0
      ) {
        return NextResponse.json(
          { error: "assigned_resource_id must be a positive integer or null" },
          { status: 400 }
        );
      }
      assignedResourceId = body.assigned_resource_id;
    }

    const updated = await updateTicketState({
      ticketId: id,
      statusId: body.status_id,
      assignedResourceId,
    });
    if (!updated) {
      return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
    }

    return NextResponse.json(updated);
  } catch {
    return NextResponse.json({ error: "Failed to persist ticket transition" }, { status: 503 });
  }
}
