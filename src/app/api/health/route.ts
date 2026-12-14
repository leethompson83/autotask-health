import { NextResponse } from "next/server";
import { checkPostgresHealth, isPostgresConfigured } from "@/lib/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  if (!isPostgresConfigured()) {
    return NextResponse.json({
      status: "ok",
      storage: "memory",
      postgres_configured: false,
      postgres_reachable: false,
    });
  }

  let reachable = false;
  try {
    reachable = await checkPostgresHealth();
  } catch {
    reachable = false;
  }

  return NextResponse.json({
    status: "ok",
    storage: reachable ? "postgres" : process.env.NODE_ENV === "production" ? "postgres" : "memory",
    postgres_configured: true,
    postgres_reachable: reachable,
  });
}
