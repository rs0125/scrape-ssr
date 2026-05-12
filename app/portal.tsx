"use client";

import { useCallback, useEffect, useState } from "react";

type ResultObj = { key: string; size: number; last_modified: string | null };
type DbJob = { id: string; keywords: string; output_key: string; status: string; error: string | null; created_at: string; next_dispatch_after: string | null };
type EnrichedJob = DbJob & { size?: number };

export default function Portal({
  initialJobs,
  initialResults,
  initialBucket,
}: {
  initialJobs: unknown[];
  initialResults: unknown[];
  initialBucket: string;
}) {
  const [keywords, setKeywords] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [jobs, setJobs] = useState<DbJob[]>(initialJobs as DbJob[]);
  const [sizeMap, setSizeMap] = useState<Record<string, number>>(() => {
    const m: Record<string, number> = {};
    (initialResults as ResultObj[]).forEach((o) => { m[o.key] = o.size; });
    return m;
  });
  const [, setTick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const fetchJobs = useCallback(async () => {
    try {
      const r = await fetch("/api/jobs", { cache: "no-store" });
      if (r.ok) setJobs(await r.json());
    } catch {}
  }, []);

  const fetchResults = useCallback(async () => {
    try {
      const r = await fetch("/api/results", { cache: "no-store" });
      if (!r.ok) return;
      const data = await r.json();
      const m: Record<string, number> = {};
      (data.objects as ResultObj[]).forEach((o) => { m[o.key] = o.size; });
      setSizeMap(m);
      fetchJobs();
    } catch {}
  }, [fetchJobs]);

  useEffect(() => {
    const t = setInterval(fetchResults, 10_000);
    return () => clearInterval(t);
  }, [fetchResults]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    try {
      const r = await fetch("/api/jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ keywords, depth: 1, concurrency: 1, language: "en", extra_reviews: false }),
      });
      const data = await readJsonResponse(r);
      if (!r.ok) throw new Error(data.error || "failed");
      setKeywords("");
      fetchJobs();
    } catch (err) {
      setSubmitError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function cancel(id: string) {
    try {
      await fetch(`/api/jobs/${id}`, { method: "DELETE" });
      fetchJobs();
    } catch {}
  }

  const enriched: EnrichedJob[] = jobs.map((j) => ({ ...j, size: sizeMap[j.output_key] }));

  return (
    <div className="app">
      <header className="header">
        <span className="header-logo">maps<span>scraper</span></span>
        <div className="header-sep" />
        <span className="header-sub">Google Maps → CSV</span>
      </header>

      <aside className="sidebar">
        <div>
          <p className="sidebar-label">Keywords</p>
          <form onSubmit={submit}>
            <textarea
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              placeholder={"warehouses in Chennai\nwarehouses in Salem"}
              required
            />
            <button type="submit" className="primary" disabled={submitting}>
              {submitting ? "Submitting…" : "Run scrape →"}
            </button>
            {submitError && <div className="error-msg">{submitError}</div>}
          </form>
        </div>
      </aside>

      <main className="main">
        <div className="main-header">
          <h2>Jobs</h2>
          <button className="ghost" onClick={fetchResults}>Refresh</button>
        </div>

        <table>
          <thead>
            <tr>
              <th>Keywords</th>
              <th>Status</th>
              <th className="num">Size</th>
              <th>Submitted</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {enriched.length === 0 && (
              <tr className="empty-row"><td colSpan={5}>No jobs yet. Submit keywords to get started.</td></tr>
            )}
            {enriched.map((j) => (
              <tr key={j.id}>
                <td>{j.keywords}</td>
                <td><StatusBadge job={j} /></td>
                <td className="num muted">
                  {j.size != null ? formatSize(j.size) : "—"}
                </td>
                <td className="muted" suppressHydrationWarning>{elapsed(j.created_at)}</td>
                <td>
                  {j.status === "done" && (j.size ?? 0) > 0 && (
                    <a href={`/api/results/download?key=${encodeURIComponent(j.output_key)}`}>Download</a>
                  )}
                  {j.status === "error" && <span className="empty-tag">failed</span>}
                  {j.status === "queued" && (
                    <button className="cancel-btn" onClick={() => cancel(j.id)}>Cancel</button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </main>
    </div>
  );
}

async function readJsonResponse(res: Response): Promise<{ error?: string }> {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { error: text.slice(0, 300) };
  }
}

function StatusBadge({ job }: { job: EnrichedJob }) {
  const { status, error, next_dispatch_after } = job;
  if (status === "queued" && next_dispatch_after && new Date(next_dispatch_after) > new Date()) {
    const secs = Math.max(0, Math.ceil((new Date(next_dispatch_after).getTime() - Date.now()) / 1000));
    return (
      <>
        <span className="badge queued">cooling down ({secs}s)</span>
        {error && <div className="queue-error" title={error}>{error}</div>}
      </>
    );
  }
  if (status === "queued" && error) {
    return (
      <>
        <span className="badge error">dispatch failed</span>
        <div className="queue-error" title={error}>{error}</div>
      </>
    );
  }
  const map: Record<string, { cls: string; label: string }> = {
    queued:  { cls: "queued",  label: "queued" },
    running: { cls: "running", label: "running" },
    done:    { cls: "done",    label: "done" },
    error:   { cls: "error",   label: error ?? "error" },
  };
  const s = map[status] ?? { cls: "error", label: status };
  return <span className={`badge ${s.cls}`}>{s.label}</span>;
}

function elapsed(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}
