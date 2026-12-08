import { and, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { loanAssignments, loans, portfolioAccess, type Role } from "@/db/schema";
import { AuthzError, NotFoundError } from "./errors";
import { permissionsFor, type Permission } from "./permissions";

export type Ctx = {
  userId: string;
  institutionId: string;
  role: Role;
  name: string;
  email: string;
  borrowerId: string | null;
  perms: Set<Permission>;
  isDemo: boolean;
};

export function makeCtx(u: {
  id: string; institutionId: string; role: Role; name: string; email: string; borrowerId: string | null; grants: string[];
}, isDemo = false): Ctx {
  return {
    userId: u.id, institutionId: u.institutionId, role: u.role, name: u.name, email: u.email,
    borrowerId: u.borrowerId, perms: permissionsFor(u.role, u.grants), isDemo,
  };
}

export function can(ctx: Ctx, p: Permission): boolean {
  return ctx.perms.has(p);
}

export function assertPerm(ctx: Ctx, p: Permission) {
  if (!ctx.perms.has(p)) throw new AuthzError();
}

/** Loan ids this user may see: explicit assignments plus loans in granted portfolios. */
export async function accessibleLoanIds(tx: Tx, ctx: Ctx): Promise<string[]> {
  if (!ctx.perms.has("loan.read")) return [];
  const assigned = await tx.select({ id: loanAssignments.loanId }).from(loanAssignments)
    .where(and(eq(loanAssignments.userId, ctx.userId), eq(loanAssignments.institutionId, ctx.institutionId)));
  const ports = await tx.select({ id: portfolioAccess.portfolioId }).from(portfolioAccess)
    .where(and(eq(portfolioAccess.userId, ctx.userId), eq(portfolioAccess.institutionId, ctx.institutionId)));
  const ids = new Set(assigned.map((a) => a.id));
  if (ports.length) {
    const inPorts = await tx.select({ id: loans.id }).from(loans)
      .where(and(eq(loans.institutionId, ctx.institutionId), inArray(loans.portfolioId, ports.map((p) => p.id))));
    inPorts.forEach((l) => ids.add(l.id));
  }
  return [...ids];
}

/** Throws NotFound (not Forbidden) so that loan ids from other scopes are not confirmed. */
export async function assertLoanAccess(tx: Tx, ctx: Ctx, loanId: string, perm: Permission = "loan.read") {
  assertPerm(ctx, perm);
  const [loan] = await tx.select({ id: loans.id, portfolioId: loans.portfolioId, institutionId: loans.institutionId })
    .from(loans).where(and(eq(loans.id, loanId), eq(loans.institutionId, ctx.institutionId)));
  if (!loan) throw new NotFoundError("Loan not found");
  const [a] = await tx.select({ id: loanAssignments.loanId }).from(loanAssignments)
    .where(and(eq(loanAssignments.loanId, loanId), eq(loanAssignments.userId, ctx.userId)));
  if (a) return loan;
  const [p] = await tx.select({ id: portfolioAccess.portfolioId }).from(portfolioAccess)
    .where(and(eq(portfolioAccess.portfolioId, loan.portfolioId), eq(portfolioAccess.userId, ctx.userId)));
  if (p) return loan;
  throw new NotFoundError("Loan not found");
}
