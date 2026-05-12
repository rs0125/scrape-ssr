import { NextResponse } from "next/server";
import { InvokeCommand } from "@aws-sdk/client-lambda";
import { lambdaClient, FUNCTION_NAME } from "@/lib/aws";
import pool, { ensureMigrations } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Arbitrary constant key; serializes all dispatch attempts against each other.
const DISPATCH_LOCK_KEY = 7426183;

// Called after job submission and after results poll marks jobs done.
// Invokes the next queued job if no Lambda is currently running.
export async function POST() {
  await ensureMigrations();
  const client = await pool.connect();
  let claimedJobId: string | null = null;
  try {
    await client.query("BEGIN");

    // Serialize concurrent dispatches. Without this, two callers can each see
    // "no running job" (because SKIP LOCKED hides the other's locked row) and
    // both invoke a Lambda — violating the single-flight invariant.
    await client.query("SELECT pg_advisory_xact_lock($1)", [DISPATCH_LOCK_KEY]);

    // Staleness window uses dispatched_at (when we actually invoked Lambda),
    // not created_at (when the row was queued) — otherwise a job that sat in
    // the queue for >16 min is considered "stuck" the moment it starts.
    const { rows: running } = await client.query(
      `SELECT id FROM googlemapscrapejobs
       WHERE status = 'running'
         AND dispatched_at IS NOT NULL
         AND dispatched_at > NOW() - INTERVAL '16 minutes'
       LIMIT 1`
    );
    if (running.length > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ dispatched: false, reason: "job already running" });
    }

    // Enforce a global cooldown to force Lambda container recycle between runs.
    const { rows: recentDispatch } = await client.query(
      `SELECT id FROM googlemapscrapejobs
       WHERE dispatched_at IS NOT NULL
         AND dispatched_at > NOW() - INTERVAL '2 minutes'
       LIMIT 1`
    );
    if (recentDispatch.length > 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ dispatched: false, reason: "cooldown active" });
    }

    const { rows: queued } = await client.query(
      `SELECT id, payload FROM googlemapscrapejobs
       WHERE status = 'queued' AND (next_dispatch_after IS NULL OR next_dispatch_after <= NOW())
       ORDER BY queued_at ASC LIMIT 1`
    );
    if (queued.length === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json({ dispatched: false, reason: "no queued jobs" });
    }

    const job = queued[0];

    await client.query(
      `UPDATE googlemapscrapejobs
       SET status = 'running',
           dispatched_at = NOW(),
           next_dispatch_after = NULL,
           error = NULL
       WHERE id = $1`,
      [job.id]
    );

    await client.query("COMMIT");
    claimedJobId = job.id;

    try {
      await lambdaClient.send(new InvokeCommand({
        FunctionName: FUNCTION_NAME,
        InvocationType: "Event",
        Payload: Buffer.from(JSON.stringify(job.payload)),
      }));
    } catch (invokeErr) {
      // Invoke failed after COMMIT — revert so the queue doesn't stay blocked
      // for 16 minutes waiting for a Lambda that was never launched.
      await pool.query(
        `UPDATE googlemapscrapejobs
         SET status = 'queued', dispatched_at = NULL,
             next_dispatch_after = NOW() + INTERVAL '1 minute',
             error = $2
         WHERE id = $1 AND status = 'running'`,
        [job.id, `lambda invoke failed: ${invokeErr instanceof Error ? invokeErr.message : String(invokeErr)}`]
      );
      throw invokeErr;
    }

    return NextResponse.json({ dispatched: true, job_id: job.id });
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch {}
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg, job_id: claimedJobId }, { status: 500 });
  } finally {
    client.release();
  }
}
