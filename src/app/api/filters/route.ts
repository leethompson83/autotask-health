import { NextResponse } from "next/server";
import { getFilterOptions } from "@/lib/metricsService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    return NextResponse.json(await getFilterOptions(), {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  } catch {
    return NextResponse.json({ error: "Failed to load filter options" }, { status: 503 });
  }
}
