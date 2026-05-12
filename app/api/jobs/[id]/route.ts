import { NextRequest, NextResponse } from "next/server";
import pool, { ensureMigrations } from "@/lib/db";

export const runtime = "nodejs";

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  await ensureMigrations();
  const { rowCount } = await pool.query(
    "DELETE FROM googlemapscrapejobs WHERE id = $1 AND status = 'queued'",
    [params.id]
  );
  if (!rowCount) {
    return NextResponse.json({ error: "Job not found or not cancellable" }, { status: 404 });
  }
  return NextResponse.json({ cancelled: true });
}
