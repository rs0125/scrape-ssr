import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { s3Client, requireBucket } from "@/lib/aws";
import pool from "@/lib/db";
import Portal from "./portal";

export const dynamic = "force-dynamic";

export default async function Page() {
  let jobs: unknown[] = [];
  let results: unknown[] = [];
  let bucket = "";

  try {
    const b = requireBucket();
    bucket = b;
    const [jobsRes, s3Res] = await Promise.all([
      pool.query("SELECT id, keywords, output_key, status, error, created_at, next_dispatch_after FROM googlemapscrapejobs ORDER BY created_at DESC LIMIT 100"),
      s3Client.send(new ListObjectsV2Command({ Bucket: b, MaxKeys: 1000 })),
    ]);
    jobs = jobsRes.rows;
    results = (s3Res.Contents ?? [])
      .filter((o) => o.Key?.endsWith(".csv"))
      .map((o) => ({ key: o.Key!, size: o.Size ?? 0, last_modified: o.LastModified?.toISOString() ?? null }))
      .sort((a, b) => ((a.last_modified ?? "") < (b.last_modified ?? "") ? 1 : -1));
  } catch {}

  return <Portal initialJobs={jobs} initialResults={results} initialBucket={bucket} />;
}
