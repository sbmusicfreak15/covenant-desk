import { getPool, closeDb } from "../src/db/client";
import { runMigrations } from "../src/db/migrate";

const applied = await runMigrations(getPool());
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date");
await closeDb();
