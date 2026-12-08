import { rm } from "node:fs/promises";

export default async function setup() {
  process.env.STORAGE_DRIVER ??= "local";
  process.env.LOCAL_STORAGE_DIR ??= "/tmp/covenant-desk-test-storage";
  process.env.APP_AS_OF ??= "2026-12-07";
  if (!process.env.DATABASE_URL) {
    console.warn("DATABASE_URL not set: database tests will be skipped");
    return;
  }
  await rm(process.env.LOCAL_STORAGE_DIR, { recursive: true, force: true });
  const { getPool, closeDb } = await import("../src/db/client");
  const { runMigrations } = await import("../src/db/migrate");
  const pool = getPool();
  await pool.query("drop schema if exists public cascade; create schema public;");
  await runMigrations(pool);
  const { seedDemo } = await import("../src/seed/seed");
  const t = Date.now();
  await seedDemo({ log: (m) => console.log(`[seed] ${m}`) });
  console.log(`[seed] done in ${Date.now() - t} ms`);
  await closeDb();
}
