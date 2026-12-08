import { and, eq, sql } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { jobs } from "@/db/schema";

export type JobKind = "document.process" | "feeds.poll" | "tests.run" | "retention.sweep";
type Handler = (job: { id: string; institutionId: string; payload: Record<string, unknown> }) => Promise<void>;

const handlers = new Map<JobKind, Handler>();
export function registerJob(kind: JobKind, h: Handler) {
  handlers.set(kind, h);
}

/** Queue a job. A dedupe key makes repeated enqueues of the same work a no-op. */
export async function enqueue(institutionId: string, kind: JobKind, payload: Record<string, unknown>, dedupeKey?: string) {
  const rows = await systemDb().insert(jobs)
    .values({ institutionId, kind, payload, dedupeKey: dedupeKey ?? null })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  return rows[0]?.id ?? null;
}

/** Claims and runs queued jobs. Each job only ever touches its own institution: handlers
 * receive the job's institution id and open tenant-scoped transactions with it. */
export async function runPendingJobs(limit = 10, filter?: { institutionId?: string }) {
  await import("./job-handlers"); // registers handlers
  await sweepDeadJobs();
  const results: { id: string; kind: string; ok: boolean; error?: string }[] = [];
  for (let i = 0; i < limit; i++) {
    const claimed = await systemDb().execute(sql`
      update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
      where id = (
        select id from jobs
        where (status = 'queued' or (status = 'running' and locked_at < now() - interval '10 minutes'))
          and run_after <= now() and attempts < max_attempts
          ${filter?.institutionId ? sql`and institution_id = ${filter.institutionId}` : sql``}
        order by created_at
        for update skip locked
        limit 1
      )
      returning id, institution_id, kind, payload, attempts, max_attempts`);
    const row = claimed.rows[0] as
      | { id: string; institution_id: string; kind: JobKind; payload: Record<string, unknown>; attempts: number; max_attempts: number }
      | undefined;
    if (!row) break;
    const h = handlers.get(row.kind);
    try {
      if (!h) throw new Error(`No handler for ${row.kind}`);
      await h({ id: row.id, institutionId: row.institution_id, payload: row.payload });
      await systemDb().update(jobs).set({ status: "succeeded", finishedAt: new Date(), lastError: null }).where(eq(jobs.id, row.id));
      results.push({ id: row.id, kind: row.kind, ok: true });
    } catch (err) {
      const message = safeError(err);
      const final = row.attempts >= row.max_attempts;
      await systemDb().update(jobs).set({
        status: final ? "failed" : "queued", lastError: message, finishedAt: final ? new Date() : null,
        runAfter: new Date(Date.now() + 30_000 * row.attempts),
      }).where(and(eq(jobs.id, row.id), eq(jobs.institutionId, row.institution_id)));
      results.push({ id: row.id, kind: row.kind, ok: false, error: message });
    }
  }
  return results;
}

/** Jobs whose process died mid-run (for example a crashed function) and that have used up
 * their attempts are marked failed, and their document is marked failed so it can be retried. */
async function sweepDeadJobs() {
  const dead = await systemDb().execute(sql`
    update jobs set status = 'failed', finished_at = now(), last_error = coalesce(last_error, 'Processing stopped unexpectedly')
    where status = 'running' and locked_at < now() - interval '10 minutes' and attempts >= max_attempts
    returning institution_id, kind, payload`);
  for (const row of dead.rows as { institution_id: string; kind: string; payload: { documentId?: string } }[]) {
    if (row.kind === "document.process" && row.payload.documentId) {
      const { withTenant } = await import("@/db/client");
      const { documents } = await import("@/db/schema");
      await withTenant(row.institution_id, (tx) => tx.update(documents)
        .set({ status: "failed", error: "Processing stopped unexpectedly" })
        .where(and(eq(documents.id, row.payload.documentId!), eq(documents.status, "processing"))));
    }
  }
}

/** Error text for job records and logs: type and message only, capped, without document content. */
export function safeError(err: unknown): string {
  const e = err as Error;
  return `${e?.name ?? "Error"}: ${(e?.message ?? String(err)).slice(0, 300)}`;
}
