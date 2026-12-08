import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { EncryptJWT, jwtDecrypt } from "jose";
import { and, eq } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { institutions, users } from "@/db/schema";
import { makeCtx, type Ctx } from "./context";

const COOKIE = "cd_session";
const TTL_SECONDS = 8 * 60 * 60;

function key(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET is not configured (32+ characters)");
  return new Uint8Array(createHash("sha256").update(secret).digest());
}

export async function sealValue(payload: Record<string, unknown>, ttl: string | number) {
  return new EncryptJWT(payload).setProtectedHeader({ alg: "dir", enc: "A256GCM" }).setIssuedAt().setExpirationTime(ttl).encrypt(key());
}

export async function openValue<T>(token: string): Promise<T | null> {
  try {
    const { payload } = await jwtDecrypt(token, key());
    return payload as T;
  } catch {
    return null;
  }
}

export async function startSession(user: { id: string; institutionId: string }, method: "demo" | "oidc", amr: string[] = []) {
  const token = await sealValue({ sub: user.id, inst: user.institutionId, method, amr }, `${TTL_SECONDS}s`);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: TTL_SECONDS,
  });
}

export async function endSession() {
  (await cookies()).delete(COOKIE);
}

/** Resolves the signed-in user on every request from the database, so role changes and
 * disabled accounts take effect immediately. */
export async function currentCtx(): Promise<Ctx | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  let s: { sub: string; inst: string; method: string } | null;
  try {
    s = await openValue<{ sub: string; inst: string; method: string }>(token);
  } catch {
    return null;
  }
  if (!s?.sub || !s.inst) return null;
  const [row] = await systemDb().select({ user: users, isDemo: institutions.isDemo }).from(users)
    .innerJoin(institutions, eq(institutions.id, users.institutionId))
    .where(and(eq(users.id, s.sub), eq(users.institutionId, s.inst), eq(users.status, "active")));
  if (!row) return null;
  if (s.method === "demo" && (!row.isDemo || process.env.DEMO_MODE !== "true")) return null;
  return makeCtx(row.user, row.isDemo);
}

export async function requireCtx(): Promise<Ctx> {
  const ctx = await currentCtx();
  if (!ctx) redirect("/login");
  return ctx;
}

export function demoModeEnabled() {
  return process.env.DEMO_MODE === "true";
}
