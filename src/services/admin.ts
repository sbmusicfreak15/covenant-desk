import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { systemDb, withTenant } from "@/db/client";
import {
  auditEvents, borrowers, institutions, jobs, legalHolds, loanAssignments, loans, portfolioAccess, portfolios, uploadRequests, users,
  type DocKind, type InstitutionSettings, type Role,
} from "@/db/schema";
import { accessibleLoanIds, assertLoanAccess, assertPerm, type Ctx } from "@/auth/context";
import { NotFoundError, ValidationError } from "@/auth/errors";
import { GRANTABLE, ROLE_PERMISSIONS } from "@/auth/permissions";
import { audit, verifyAuditChain } from "./audit";

const ROLES = Object.keys(ROLE_PERMISSIONS) as Role[];

export async function adminOverview(ctx: Ctx) {
  assertPerm(ctx, "users.manage");
  return withTenant(ctx.institutionId, async (tx) => {
    const [inst] = await tx.select().from(institutions).where(eq(institutions.id, ctx.institutionId));
    const people = await tx.select().from(users).orderBy(users.role, users.name);
    const ports = await tx.select().from(portfolios);
    const access = await tx.select().from(portfolioAccess);
    const ls = await tx.select({ id: loans.id, reference: loans.reference, borrower: borrowers.name, portfolioId: loans.portfolioId })
      .from(loans).innerJoin(borrowers, eq(borrowers.id, loans.borrowerId));
    const assigns = await tx.select().from(loanAssignments);
    const holds = await tx.select().from(legalHolds).orderBy(desc(legalHolds.createdAt));
    const jobRows = await tx.select().from(jobs).orderBy(desc(jobs.createdAt)).limit(25);
    const chain = await verifyAuditChain(tx, ctx.institutionId);
    const bs = await tx.select().from(borrowers);
    return { institution: inst, users: people, portfolios: ports, access, loans: ls, assignments: assigns, holds, jobs: jobRows, chain, borrowers: bs };
  });
}

export async function changeRole(ctx: Ctx, userId: string, role: Role, reason: string) {
  assertPerm(ctx, "users.manage");
  if (!ROLES.includes(role)) throw new ValidationError("Unknown role");
  if (userId === ctx.userId) throw new ValidationError("You cannot change your own role");
  return withTenant(ctx.institutionId, async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId));
    if (!u) throw new NotFoundError();
    await tx.update(users).set({ role }).where(eq(users.id, userId));
    await audit(tx, ctx, { action: "user.role_changed", entityType: "user", entityId: userId, reason, metadata: { from: u.role, to: role } });
  });
}

export async function setGrant(ctx: Ctx, userId: string, grant: string, on: boolean, reason: string) {
  assertPerm(ctx, "users.manage");
  if (!(GRANTABLE as string[]).includes(grant)) throw new ValidationError("Unknown permission");
  if (userId === ctx.userId) throw new ValidationError("You cannot change your own permissions");
  return withTenant(ctx.institutionId, async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId));
    if (!u) throw new NotFoundError();
    const grants = on ? [...new Set([...u.grants, grant])] : u.grants.filter((g) => g !== grant);
    await tx.update(users).set({ grants }).where(eq(users.id, userId));
    await audit(tx, ctx, { action: on ? "user.grant_added" : "user.grant_removed", entityType: "user", entityId: userId, reason, metadata: { grant } });
  });
}

export async function setPortfolioAccess(ctx: Ctx, userId: string, portfolioId: string, on: boolean) {
  assertPerm(ctx, "users.manage");
  return withTenant(ctx.institutionId, async (tx) => {
    if (on) {
      await tx.insert(portfolioAccess).values({ institutionId: ctx.institutionId, portfolioId, userId, grantedBy: ctx.userId }).onConflictDoNothing();
    } else {
      await tx.delete(portfolioAccess).where(and(eq(portfolioAccess.portfolioId, portfolioId), eq(portfolioAccess.userId, userId)));
    }
    await audit(tx, ctx, { action: on ? "access.portfolio_granted" : "access.portfolio_revoked", entityType: "user", entityId: userId, metadata: { portfolio: portfolioId } });
  });
}

export async function setLoanAssignment(ctx: Ctx, userId: string, loanId: string, on: boolean) {
  assertPerm(ctx, "users.manage");
  return withTenant(ctx.institutionId, async (tx) => {
    if (on) await tx.insert(loanAssignments).values({ institutionId: ctx.institutionId, loanId, userId }).onConflictDoNothing();
    else await tx.delete(loanAssignments).where(and(eq(loanAssignments.loanId, loanId), eq(loanAssignments.userId, userId)));
    await audit(tx, ctx, { action: on ? "access.loan_assigned" : "access.loan_unassigned", entityType: "user", entityId: userId, loanId });
  });
}

// Models an institution may approve. Set AI_APPROVED_MODELS (comma separated, AI Gateway ids)
// to the list your model-risk process has reviewed.
const APPROVED_MODELS = (process.env.AI_APPROVED_MODELS ?? "anthropic/claude-sonnet-4.5").split(",").map((s) => s.trim()).filter(Boolean);

export async function updateSettings(ctx: Ctx, patch: InstitutionSettings, reason: string) {
  assertPerm(ctx, "settings.manage");
  if (patch.aiModel && !APPROVED_MODELS.includes(patch.aiModel)) throw new ValidationError("Model is not on the approved list");
  if (patch.retentionYears !== undefined && (patch.retentionYears < 1 || patch.retentionYears > 30)) throw new ValidationError("Retention must be 1 to 30 years");
  if (patch.aiMaxCharsPerCall !== undefined && (patch.aiMaxCharsPerCall < 2000 || patch.aiMaxCharsPerCall > 60000)) throw new ValidationError("Character limit must be 2,000 to 60,000");
  // institutions is managed through the system connection, always scoped to the caller's institution.
  const [inst] = await systemDb().select().from(institutions).where(eq(institutions.id, ctx.institutionId));
  const settings = { ...inst.settings, ...patch };
  await systemDb().update(institutions).set({ settings }).where(eq(institutions.id, ctx.institutionId));
  await withTenant(ctx.institutionId, (tx) => audit(tx, ctx, {
    action: "settings.updated", entityType: "institution", entityId: ctx.institutionId, reason,
    metadata: { keys: Object.keys(patch), aiProvider: settings.aiProvider ?? "none", aiApproved: settings.aiApproved ?? false },
  }));
  return settings;
}

export const MODELS = APPROVED_MODELS;

export async function placeLegalHold(ctx: Ctx, loanId: string | null, reason: string) {
  assertPerm(ctx, "legal_hold.manage");
  if (!reason.trim()) throw new ValidationError("Give the matter or reason for the hold");
  return withTenant(ctx.institutionId, async (tx) => {
    const [h] = await tx.insert(legalHolds).values({ institutionId: ctx.institutionId, loanId, reason: reason.slice(0, 500), createdBy: ctx.userId }).returning();
    await audit(tx, ctx, { action: "legal_hold.placed", entityType: "legal_hold", entityId: h.id, loanId, reason });
    return h;
  });
}

export async function releaseLegalHold(ctx: Ctx, holdId: string, reason: string) {
  assertPerm(ctx, "legal_hold.manage");
  return withTenant(ctx.institutionId, async (tx) => {
    const [h] = await tx.select().from(legalHolds).where(and(eq(legalHolds.id, holdId), isNull(legalHolds.releasedAt)));
    if (!h) throw new NotFoundError();
    await tx.update(legalHolds).set({ releasedAt: new Date(), releasedBy: ctx.userId }).where(eq(legalHolds.id, holdId));
    await audit(tx, ctx, { action: "legal_hold.released", entityType: "legal_hold", entityId: holdId, loanId: h.loanId, reason });
  });
}

export async function setBorrowerCik(ctx: Ctx, borrowerId: string, input: { cik: string | null; relationship: "issuer" | "subsidiary" | null; issuerName: string | null; confirm: boolean }) {
  assertPerm(ctx, "alert.manage");
  if (input.cik && !/^\d{1,10}$/.test(input.cik)) throw new ValidationError("A CIK is up to 10 digits");
  return withTenant(ctx.institutionId, async (tx) => {
    const [b] = await tx.select().from(borrowers).where(eq(borrowers.id, borrowerId));
    if (!b) throw new NotFoundError();
    const ls = await tx.select({ id: loans.id }).from(loans).where(eq(loans.borrowerId, borrowerId));
    const ok = await accessibleLoanIds(tx, ctx);
    if (!ls.some((l) => ok.includes(l.id))) throw new NotFoundError();
    await tx.update(borrowers).set({
      cik: input.cik ? input.cik.padStart(10, "0") : null, cikStatus: input.cik ? (input.confirm ? "confirmed" : "unconfirmed") : "none",
      publicRelationship: input.cik ? input.relationship : null, publicIssuerName: input.issuerName,
      publicFeed: input.cik ? (b.publicFeed === "sample" ? "sample" : "edgar") : b.publicFeed === "sample" ? "sample" : "none",
    }).where(eq(borrowers.id, borrowerId));
    await audit(tx, ctx, { action: "borrower.cik_updated", entityType: "borrower", entityId: borrowerId, metadata: { confirmed: input.confirm, relationship: input.relationship } });
  });
}

export async function createUploadRequest(ctx: Ctx, loanId: string, docKind: DocKind, periodEnd: string | null, dueDate: string | null, note: string | null) {
  assertPerm(ctx, "upload_request.manage");
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId, "upload_request.manage");
    const [loan] = await tx.select().from(loans).where(eq(loans.id, loanId));
    const [r] = await tx.insert(uploadRequests).values({
      institutionId: ctx.institutionId, loanId, borrowerId: loan.borrowerId, docKind, periodEnd, dueDate, note, createdBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, { action: "upload_request.created", entityType: "upload_request", entityId: r.id, loanId, metadata: { kind: docKind } });
    return r;
  });
}

/** Audit events this user may export: institution-level events plus events on loans they can see. */
export async function exportAudit(ctx: Ctx, loanId?: string) {
  assertPerm(ctx, "audit.export");
  return withTenant(ctx.institutionId, async (tx) => {
    const ids = await accessibleLoanIds(tx, ctx);
    if (loanId && !ids.includes(loanId)) throw new NotFoundError();
    const rows = await tx.select().from(auditEvents).where(
      loanId ? eq(auditEvents.loanId, loanId) : ids.length ? or(isNull(auditEvents.loanId), inArray(auditEvents.loanId, ids)) : isNull(auditEvents.loanId),
    ).orderBy(auditEvents.id);
    await audit(tx, ctx, { action: "audit.exported", entityType: loanId ? "loan" : "institution", entityId: loanId ?? ctx.institutionId, loanId: loanId ?? null, metadata: { rows: rows.length } });
    return rows;
  });
}

export function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  const esc = (v: unknown) => {
    let s = v instanceof Date ? v.toISOString() : typeof v === "object" && v !== null ? JSON.stringify(v) : String(v ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(","), ...rows.map((r) => columns.map((c) => esc(r[c])).join(","))].join("\n") + "\n";
}

export async function borrowerList(institutionId: string) {
  return withTenant(institutionId, (tx) => tx.select().from(borrowers));
}

export async function usersByIds(institutionId: string, ids: string[]) {
  if (!ids.length) return [];
  return withTenant(institutionId, (tx) => tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)));
}
