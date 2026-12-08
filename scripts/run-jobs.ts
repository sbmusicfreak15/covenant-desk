import { closeDb } from "../src/db/client";
import { runPendingJobs } from "../src/services/jobs";

const r = await runPendingJobs(Number(process.argv[2] ?? 25));
console.log(JSON.stringify(r.map((x) => ({ kind: x.kind, ok: x.ok, error: x.error }))));
await closeDb();
