import { Pool } from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import * as schema from "./schema";

type DB = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

const globalForDb = globalThis as unknown as { __cdPool?: Pool; __cdDb?: DB };

function connectionString(): string {
  const url = process.env.DATABASE_URL ?? process.env.POSTGRES_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return url;
}

export function getPool(): Pool {
  if (!globalForDb.__cdPool) {
    globalForDb.__cdPool = new Pool({
      connectionString: connectionString(),
      max: Number(process.env.DB_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
    });
  }
  return globalForDb.__cdPool;
}

/** System connection: not subject to row-level security. Use only for tenancy lookups,
 * the job queue and migrations, and always filter by institution explicitly. */
export function systemDb(): DB {
  if (!globalForDb.__cdDb) globalForDb.__cdDb = drizzle(getPool(), { schema });
  return globalForDb.__cdDb;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Run fn in a transaction bound to one institution. The transaction switches to the
 * covenant_app role, so row-level security hides every other institution's rows. */
export async function withTenant<T>(institutionId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(institutionId)) throw new Error("Invalid institution scope");
  return systemDb().transaction(async (tx) => {
    await tx.execute(sql`set local role covenant_app`);
    await tx.execute(sql`select set_config('app.institution_id', ${institutionId}, true)`);
    return fn(tx);
  });
}

export async function closeDb() {
  if (globalForDb.__cdPool) {
    await globalForDb.__cdPool.end();
    globalForDb.__cdPool = undefined;
    globalForDb.__cdDb = undefined;
  }
}

export { schema };
