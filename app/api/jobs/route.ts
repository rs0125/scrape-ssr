import { NextRequest, NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { FUNCTION_NAME, requireBucket } from "@/lib/aws";
import pool, { ensureMigrations } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  await ensureMigrations();
  const { rows } = await pool.query(
    "SELECT id, keywords, output_key, status, error, created_at, next_dispatch_after FROM googlemapscrapejobs ORDER BY created_at DESC LIMIT 100"
  );
  return NextResponse.json(rows);
}

export async function POST(req: NextRequest) {
  let body: { keywords?: string[] | string; depth?: number; concurrency?: number; language?: string; extra_reviews?: boolean; disable_page_reuse?: boolean };
  try { body = await req.json(); } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  const keywords = (
    Array.isArray(body.keywords) ? body.keywords
    : typeof body.keywords === "string" ? body.keywords.split(/\r?\n/)
    : []
  ).map((k) => k.trim()).filter(Boolean);

  if (!keywords.length)
    return NextResponse.json({ error: "keywords required" }, { status: 400 });

  try {
    await ensureMigrations();

    const bucket = requireBucket();
    const jobId = randomUUID();
    const slug = keywords[0].toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 50);
    const namedJobId = `${slug}-${jobId.slice(0, 8)}`;
    const outputKey = `${namedJobId}-0.csv`;

    const payload = {
      job_id: namedJobId, part: 0, bucket_name: bucket, keywords,
      depth: body.depth ?? 1, concurrency: body.concurrency ?? 1,
      language: body.language ?? "en", function_name: FUNCTION_NAME,
      disable_page_reuse: body.disable_page_reuse ?? false,
      extra_reviews: body.extra_reviews ?? false,
    };

    await pool.query(
      `INSERT INTO googlemapscrapejobs (id, keywords, output_key, status, payload, queued_at)
       VALUES ($1, $2, $3, 'queued', $4, NOW())`,
      [namedJobId, keywords.join(", "), outputKey, JSON.stringify(payload)]
    );

    // Dispatch synchronously — fire-and-forget gets killed after response is sent in serverless
    try {
      await fetch(`${req.nextUrl.origin}/api/dispatch`, { method: "POST" });
    } catch {}

    return NextResponse.json({ job_id: namedJobId, output_key: outputKey });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
