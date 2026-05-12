# gmaps-scraper-portal

Next.js (App Router) UI for the `gmaps-scraper` AWS Lambda. Submits scrape jobs
and lists/downloads the CSVs the Lambda writes to S3.

Targets the existing infra from `last_claudesession.md`:

- Lambda: `gmaps-scraper` (region `ap-south-1`, account `111206816712`)
- Results bucket: `gmaps-scraper-results-111206816712`

## Routes

- `POST /api/jobs` — generates a `job_id`, invokes the Lambda async (`InvocationType: Event`). Output lands at `${job_id}-0.csv` in S3.
- `GET /api/results` — lists `.csv` objects in the bucket.
- `GET /api/results/download?key=...` — 302-redirects to a 5-minute presigned S3 URL.

The browser never sees AWS credentials; everything goes through these server routes.

## Local dev

```
cd portal
cp .env.example .env.local   # fill in keys
npm install
npm run dev
```

The IAM user used here needs:

- `lambda:InvokeFunction` on `gmaps-scraper`
- `s3:ListBucket` on the results bucket
- `s3:GetObject` on objects in the results bucket

## Deploy on Vercel

```
vercel
```

Then in the Vercel project settings set the same env vars as `.env.example`.
`AWS_REGION`, `LAMBDA_FUNCTION_NAME`, `S3_BUCKET` are non-secret; keep
`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` as encrypted.

## Schema

Required columns on `googlemapscrapejobs`:

```sql
ALTER TABLE googlemapscrapejobs
  ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMPTZ;
```

`dispatched_at` is set when the dispatcher invokes the Lambda and is used as
the "stuck job" staleness window (16 min). `created_at` / `queued_at` cannot
be used for this because a job can sit queued for arbitrarily long before
being dispatched.

## Notes / V2 ideas

- Lambda is invoked async, so `/api/jobs` returns immediately. The UI polls
  `/api/results` every 15s to surface new CSVs.
- For real job tracking (pending/running/done, multi-part chunks, owner per
  job) add a Vercel Postgres / DynamoDB table keyed by `job_id`.
- For multi-chunk runs, replicate the chunking logic in
  `runner/lambdaaws/invoker.go` and emit one `InvokeCommand` per part.
