import { NextResponse } from "next/server";
import { checkPostgresHealth, isPostgresConfigured } from "@/lib/db";

export async function GET() {
  if (!isPostgresConfigured()) {
    return NextResponse.json({ status: "ok", storage: "memory" });
  }

  const healthy = await checkPostgresHealth();
  if (!healthy) {
    if (process.env.NODE_ENV !== "production") {
      return NextResponse.json({
        status: "ok",
        storage: "memory",
        postgres_configured: true,
        postgres_reachable: false,
      });
    }
    return NextResponse.json(
      { status: "error", storage: "postgres", detail: "Database unreachable" },
      { status: 503 }
    );
  }

  return NextResponse.json({ status: "ok", storage: "postgres", postgres_reachable: true });
}
