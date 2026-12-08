// Runs before `next build` on Vercel: applies migrations, and seeds synthetic demo data when
// DEMO_MODE=true. Skips cleanly when no database is connected yet so the first build passes.
import { closeDb, getPool } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";

if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
  console.log("[prepare-db] No DATABASE_URL; skipping migrations and seed");
  process.exit(0);
}
const applied = await runMigrations(getPool());
console.log(`[prepare-db] migrations: ${applied.length ? applied.join(", ") : "up to date"}`);
if (process.env.DEMO_MODE === "true") {
  const { seedDemo } = await import("../src/seed/seed");
  try {
    const r = await seedDemo({ log: (m) => console.log(`[prepare-db] ${m}`) });
    console.log(`[prepare-db] demo seed: ${r.created ? "created" : "already present"}`);
  } catch (err) {
    console.error(`[prepare-db] demo seed failed: ${(err as Error).message}`);
    process.exit(1);
  }
}
await closeDb();
