import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { client, oidcConfigFor } from "@/auth/oidc";
import { sealValue } from "@/auth/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const slug = (url.searchParams.get("institution") ?? "").trim().toLowerCase();
  const fail = (m: string) => NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(m)}`, url.origin));
  if (!/^[a-z0-9-]{2,60}$/.test(slug)) return fail("Enter your institution ID");
  let found;
  try {
    found = await oidcConfigFor(slug);
  } catch {
    return fail("Your identity provider could not be reached");
  }
  if (!found) return fail("Single sign-on is not configured for that institution");
  const verifier = client.randomPKCECodeVerifier();
  const state = client.randomState();
  const nonce = client.randomNonce();
  const redirectUri = `${url.origin}/api/auth/oidc/callback`;
  const authUrl = client.buildAuthorizationUrl(found.config, {
    redirect_uri: redirectUri, scope: "openid email profile", state, nonce,
    code_challenge: await client.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
  });
  (await cookies()).set("cd_oidc", await sealValue({ slug, verifier, state, nonce, redirectUri }, "10m"), {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/api/auth/oidc", maxAge: 600,
  });
  return NextResponse.redirect(authUrl);
}
