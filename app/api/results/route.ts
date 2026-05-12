import { NextRequest, NextResponse } from "next/server";
import { HeadObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { s3Client, requireBucket } from "@/lib/aws";
import pool, { ensureMigrations } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ResultObj = { key: string; size: number; last_modified: string | null };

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

  const objectByKey = new Map(objects.map((o) => [o.key, o]));
  const { rows: runningJobs } = await pool.query(
    `SELECT output_key FROM googlemapscrapejobs WHERE status = 'running'`
  );

  // ListObjectsV2 returns lexicographic pages, not the latest objects. Check
  // running output keys directly so a large bucket cannot hide job completion.
  for (const job of runningJobs as { output_key: string }[]) {
    if (objectByKey.has(job.output_key)) continue;
    try {
      const head = await s3Client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: job.output_key })
      );
      objectByKey.set(job.output_key, {
        key: job.output_key,
        size: head.ContentLength ?? 0,
        last_modified: head.LastModified?.toISOString() ?? null,
      });
    } catch {}
  }

  const completedRunningObjects = (runningJobs as { output_key: string }[])
    .map((job) => objectByKey.get(job.output_key))
    .filter((o): o is ResultObj => Boolean(o));

  if (completedRunningObjects.length) {
    const doneKeys = completedRunningObjects.filter((o) => o.size > 0).map((o) => o.key);
    const emptyKeys = completedRunningObjects.filter((o) => o.size === 0).map((o) => o.key);

    let completedCount = 0;

    if (doneKeys.length) {
      const { rowCount } = await pool.query(
        `UPDATE googlemapscrapejobs SET status = 'done'
         WHERE status = 'running' AND output_key = ANY($1)`,
        [doneKeys]
      );
      completedCount += rowCount ?? 0;
    }

    if (emptyKeys.length) {
      const { rowCount } = await pool.query(
        `UPDATE googlemapscrapejobs SET status = 'error', error = 'Lambda produced empty output (possible OOM or scrape failure)'
         WHERE output_key = ANY($1) AND status = 'running'`,
        [emptyKeys]
      );
      completedCount += rowCount ?? 0;
    }

    // If any job just finished, set a 2-min cooldown on queued jobs (forces Lambda container recycle)
    if (completedCount > 0) {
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
