import "server-only";
import * as client from "openid-client";
import { eq } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { institutions } from "@/db/schema";

/** Per-institution OIDC configuration. The client secret is read from the environment
 * variable named in the institution record, never stored in the database. */
export async function oidcConfigFor(slug: string) {
  const [inst] = await systemDb().select().from(institutions).where(eq(institutions.slug, slug));
  if (!inst?.oidcIssuer || !inst.oidcClientId) return null;
  const secret = inst.oidcClientSecretEnv ? process.env[inst.oidcClientSecretEnv] : undefined;
  const config = await client.discovery(new URL(inst.oidcIssuer), inst.oidcClientId, secret);
  return { inst, config };
}

export { client };
