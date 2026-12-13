import { NextRequest, NextResponse } from "next/server";
import { getTechnicianScorecard } from "@/lib/metricsService";

export async function GET(req: NextRequest) {
  const raw = Number(req.nextUrl.searchParams.get("days") ?? "30");
  const days = Number.isFinite(raw) ? Math.min(365, Math.max(1, Math.round(raw))) : 30;
  return NextResponse.json(getTechnicianScorecard(days));
}
