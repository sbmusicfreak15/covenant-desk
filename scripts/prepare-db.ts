// Runs before `next build` on Vercel: applies migrations, and seeds synthetic demo data when
// DEMO_MODE=true. Skips cleanly when no database is connected yet so the first build passes.
// Migrations use the direct (unpooled) connection: advisory locks need a session.
if (process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

const { closeDb, getPool } = await import("../src/db/client");
const { runMigrations } = await import("../src/db/migrate");

if (!process.env.DATABASE_URL && !process.env.POSTGRES_URL) {
  console.log("[prepare-db] No DATABASE_URL; skipping migrations and seed. Connect Neon to the project.");
  process.exit(0);
}
// Demo-only databases are rebuilt when the synthetic data set changes. This never runs if any
// institution is not flagged as demo, so it cannot touch real data.
if (process.env.DEMO_MODE === "true") {
  const pool = getPool();
  const exists = (await pool.query("select to_regclass('public.institutions') as t")).rows[0].t;
  if (exists) {
    const { SEED_VERSION, DEMO_SLUG } = await import("../src/seed/seed");
    const r = (await pool.query(
      "select count(*) filter (where not is_demo)::int as real, count(*) filter (where slug = $1)::int as demo, max(case when slug = $1 then settings->>'seedVersion' end) as version from institutions",
      [DEMO_SLUG],
    )).rows[0] as { real: number; demo: number; version: string | null };
    if (r.real === 0 && r.demo === 1 && r.version !== SEED_VERSION) {
      console.log(`[prepare-db] demo data version ${r.version ?? "1"} -> ${SEED_VERSION}: rebuilding the demo-only database`);
      await pool.query("drop schema public cascade; create schema public;");
    }
  }
}
const applied = await runMigrations(getPool());
console.log(`[prepare-db] migrations: ${applied.length ? applied.join(", ") : "up to date"}`);

if (process.env.DEMO_MODE === "true") {
  // Seed only when private storage works, so a missing Blob store never leaves half-seeded data.
  const { objectStore } = await import("../src/storage");
  let storageOk = false;
  try {
    const probe = Buffer.from(`probe ${new Date().toISOString()}`);
    const key = `healthcheck/build-${Date.now()}.txt`;
    await objectStore().put(key, probe, "text/plain");
    storageOk = (await objectStore().get(key)).equals(probe);
  } catch (err) {
    console.log(`[prepare-db] private storage not reachable at build time: ${(err as Error).message.slice(0, 160)}`);
  }
  if (!storageOk) {
    console.log("[prepare-db] Skipping demo seed. Connect a PRIVATE Blob store to the project and redeploy.");
  } else {
    const { seedDemo } = await import("../src/seed/seed");
    try {
      const r = await seedDemo({ log: (m) => console.log(`[prepare-db] ${m}`) });
      console.log(`[prepare-db] demo seed: ${r.created ? "created" : "already present"}`);
    } catch (err) {
      console.error(`[prepare-db] demo seed failed: ${(err as Error).message}`);
      process.exit(1);
    }
  }
}
await closeDb();
export {};
