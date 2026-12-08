import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { and, eq } from "drizzle-orm";
import { client, oidcConfigFor } from "@/auth/oidc";
import { openValue, startSession } from "@/auth/session";
import { systemDb, withTenant } from "@/db/client";
import { users } from "@/db/schema";
import { audit } from "@/services/audit";
import { makeCtx } from "@/auth/context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const fail = (m: string) => NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(m)}`, url.origin));
  const jar = await cookies();
  const raw = jar.get("cd_oidc")?.value;
  jar.delete("cd_oidc");
  const st = raw ? await openValue<{ slug: string; verifier: string; state: string; nonce: string; redirectUri: string }>(raw) : null;
  if (!st) return fail("Sign-in expired. Try again");
  const found = await oidcConfigFor(st.slug).catch(() => null);
  if (!found) return fail("Single sign-on is not configured");
  let claims;
  try {
    const tokens = await client.authorizationCodeGrant(found.config, new URL(req.url), {
      pkceCodeVerifier: st.verifier, expectedState: st.state, expectedNonce: st.nonce,
    });
    claims = tokens.claims();
  } catch {
    return fail("The identity provider did not confirm the sign-in");
  }
  if (!claims?.sub) return fail("No subject in the identity token");
  const amr = Array.isArray(claims.amr) ? (claims.amr as string[]) : [];
  if (found.inst.settings?.mfaRequired && !amr.some((m) => ["mfa", "otp", "hwk", "swk", "sms", "fpt", "face"].includes(m))) {
    return fail("Your institution requires multi-factor authentication. Sign in again with MFA");
  }
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : null;
  const inst = found.inst;
  let [user] = await systemDb().select().from(users).where(and(eq(users.institutionId, inst.id), eq(users.oidcSubject, claims.sub)));
  if (!user && email && claims.email_verified === true) {
    [user] = await systemDb().select().from(users).where(and(eq(users.institutionId, inst.id), eq(users.email, email)));
    if (user && !user.oidcSubject) await systemDb().update(users).set({ oidcSubject: claims.sub }).where(eq(users.id, user.id));
  }
  if (!user || user.status !== "active") return fail("No active account for this sign-in. Ask your administrator");
  await startSession(user, "oidc", amr);
  await withTenant(inst.id, (tx) => audit(tx, makeCtx(user!), { action: "session.signed_in", entityType: "user", entityId: user!.id, metadata: { method: "oidc", mfa: amr.length > 0 } }));
  return NextResponse.redirect(new URL("/", url.origin));
}
