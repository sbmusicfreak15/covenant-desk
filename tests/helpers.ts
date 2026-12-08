import { and, eq } from "drizzle-orm";
import { systemDb, withTenant } from "@/db/client";
import { borrowers, institutions, loans, users } from "@/db/schema";
import { makeCtx } from "@/auth/context";
import { DEMO_SLUG, OTHER_SLUG } from "@/seed/seed";

export const hasDb = Boolean(process.env.DATABASE_URL);

export async function inst(slug = DEMO_SLUG) {
  const [i] = await systemDb().select().from(institutions).where(eq(institutions.slug, slug));
  return i;
}

export async function as(email: string, slug = email.includes("ridgeline") ? OTHER_SLUG : DEMO_SLUG) {
  const i = await inst(slug);
  const [u] = await systemDb().select().from(users).where(and(eq(users.institutionId, i.id), eq(users.email, email)));
  if (!u) throw new Error(`No user ${email}`);
  return makeCtx(u, true);
}

export const PRIYA = "priya.raman@harborpine.example";
export const MARCUS = "marcus.webb@harborpine.example";
export const DANA = "dana.okafor@harborpine.example";
export const LENA = "lena.fischer@harborpine.example";
export const TOM = "tom.alvarez@harborpine.example";
export const GRACE = "grace.lin@coastalfreight.example";
export const SAM = "sam.ortiz@ridgeline.example";

export async function loanByRef(ref: string, slug = ref.startsWith("RC") ? OTHER_SLUG : DEMO_SLUG) {
  const i = await inst(slug);
  return withTenant(i.id, async (tx) => {
    const [l] = await tx.select({ loan: loans, borrower: borrowers }).from(loans).innerJoin(borrowers, eq(borrowers.id, loans.borrowerId))
      .where(eq(loans.reference, ref));
    return l;
  });
}

export const ALDER = "HP-2024-0117";
export const COASTAL = "HP-2023-0342";
export const MERIDIAN = "HP-2025-0058";
export const KESTREL = "RC-2025-0009";
