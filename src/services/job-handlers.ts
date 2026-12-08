import { registerJob } from "./jobs";
import { processDocument } from "./documents";
import { pollFeeds } from "./alerts";
import { withTenant } from "@/db/client";
import { loans } from "@/db/schema";
import { runTestsInTx } from "./testing";

registerJob("document.process", async (job) => {
  await processDocument(job.institutionId, String(job.payload.documentId));
});

registerJob("feeds.poll", async (job) => {
  const r = await pollFeeds(job.institutionId);
  if (r.errors.length && r.created === 0) throw new Error(`Feed errors: ${r.errors.join("; ")}`);
});

registerJob("tests.run", async (job) => {
  await withTenant(job.institutionId, async (tx) => {
    const ls = await tx.select({ id: loans.id }).from(loans);
    for (const l of ls) await runTestsInTx(tx, { system: true, institutionId: job.institutionId }, l.id);
  });
});
