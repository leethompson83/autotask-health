import { NextResponse } from "next/server";
import { getFilterOptions } from "@/lib/metricsService";

export async function GET() {
  return NextResponse.json(getFilterOptions());
}
