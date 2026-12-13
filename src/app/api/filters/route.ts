import { NextResponse } from "next/server";
import { getFilterOptions } from "@/lib/metricsService";

export async function GET() {
  try {
    return NextResponse.json(await getFilterOptions());
  } catch {
    return NextResponse.json({ error: "Failed to load filter options" }, { status: 503 });
  }
}
