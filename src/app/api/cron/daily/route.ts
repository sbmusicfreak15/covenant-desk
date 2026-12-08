import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { enqueue, runPendingJobs } from "@/services/jobs";
import { institutionIds } from "@/services/alerts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  const got = req.headers.get("authorization") ?? "";
  if (!secret) return false;
  const want = `Bearer ${secret}`;
  return got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

/** Daily: poll public sources and re-run tests for every institution, each as its own
 * tenant-scoped job. */
export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const day = new Date().toISOString().slice(0, 10);
  for (const id of await institutionIds()) {
    await enqueue(id, "feeds.poll", {}, `feeds.poll:${id}:${day}`);
    await enqueue(id, "tests.run", {}, `tests.run:${id}:${day}`);
  }
  const results = await runPendingJobs(50);
  return NextResponse.json({ ran: results.length, failed: results.filter((r) => !r.ok).length });
}
