import { closeDb, getPool } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";
import { seedDemo } from "../src/seed/seed";

if (process.env.DEMO_MODE !== "true") {
  console.error("Refusing to seed: set DEMO_MODE=true. Demo data is synthetic and must not be loaded into an environment with real borrower data.");
  process.exit(1);
}
await runMigrations(getPool());
const r = await seedDemo({ log: (m) => console.log(m) });
console.log(r.created ? "Demo data created" : "Demo data already present");
await closeDb();
