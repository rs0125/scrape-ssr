import { NextRequest, NextResponse } from "next/server";
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { s3Client, requireBucket } from "@/lib/aws";
import pool, { ensureMigrations } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  await ensureMigrations();
  const bucket = requireBucket();

  const res = await s3Client.send(
    new ListObjectsV2Command({ Bucket: bucket, MaxKeys: 1000 })
  );

  const objects = (res.Contents ?? [])
    .filter((o) => o.Key?.endsWith(".csv"))
    .map((o) => ({ key: o.Key!, size: o.Size ?? 0, last_modified: o.LastModified?.toISOString() ?? null }))
    .sort((a, b) => ((a.last_modified ?? "") < (b.last_modified ?? "") ? 1 : -1));

  if (objects.length) {
    const keys = objects.map((o) => o.key);
    const emptyKeys = objects.filter((o) => o.size === 0).map((o) => o.key);

    // Mark done jobs
    const { rowCount } = await pool.query(
      `UPDATE googlemapscrapejobs SET status = 'done'
       WHERE status = 'running' AND output_key = ANY($1)`,
      [keys]
    );

    // Mark 0-byte as error
    if (emptyKeys.length) {
      await pool.query(
        `UPDATE googlemapscrapejobs SET status = 'error', error = 'Lambda produced empty output (possible OOM or scrape failure)'
         WHERE output_key = ANY($1) AND status NOT IN ('error', 'queued')`,
        [emptyKeys]
      );
    }

    // If any job just finished, set a 2-min cooldown on queued jobs (forces Lambda container recycle)
    if ((rowCount ?? 0) > 0) {
      await pool.query(
        `UPDATE googlemapscrapejobs SET next_dispatch_after = NOW() + INTERVAL '2 minutes'
         WHERE status = 'queued'`
      );
    }
  }

  // Wake the dispatcher on every poll, not just on transitions.
  // Reason: once a job finishes, the 2-min cooldown blocks the immediate dispatch.
  // Without this, no other event re-tries after the cooldown expires and the queue stalls.
  // /api/dispatch is idempotent (advisory-lock + state checks), so this is safe to call freely.
  try {
    await fetch(`${req.nextUrl.origin}/api/dispatch`, { method: "POST" });
  } catch {}

  return NextResponse.json({ bucket, objects });
}
