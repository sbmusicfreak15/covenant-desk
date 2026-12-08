import type { Role } from "@/db/schema";

/** Every server-side action is checked against one of these permissions. */
export const PERMISSIONS = [
  "loan.read",
  "document.read",
  "document.upload",
  "covenant.propose",
  "covenant.approve",
  "mapping.approve",
  "input.enter",
  "input.validate",
  "override.request",
  "override.approve",
  "waiver.record",
  "waiver.approve",
  "breach.propose",
  "breach.confirm",
  "default.determine",
  "test.run",
  "alert.manage",
  "upload_request.manage",
  "borrower.upload",
  "audit.read",
  "audit.export",
  "users.manage",
  "settings.manage",
  "legal_hold.manage",
  "jobs.run",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Default role definitions. Loan data is additionally limited by portfolio access or
 * loan assignment; administrators get loan data only through an explicit grant. */
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  institution_admin: ["users.manage", "settings.manage", "legal_hold.manage", "jobs.run", "audit.read"],
  credit_analyst: [
    "loan.read", "document.read", "document.upload", "covenant.propose", "mapping.approve", "input.enter",
    "input.validate", "override.request", "waiver.record", "breach.propose", "test.run", "alert.manage",
    "upload_request.manage",
  ],
  credit_approver: [
    "loan.read", "document.read", "covenant.approve", "mapping.approve", "override.approve", "waiver.approve",
    "breach.confirm", "test.run", "alert.manage",
  ],
  auditor: ["loan.read", "document.read", "audit.read"],
  borrower_contributor: ["borrower.upload"],
};

/** Permissions that are never part of a default role and must be granted per user. */
export const GRANTABLE: Permission[] = ["audit.export", "default.determine"];

export const ROLE_LABELS: Record<Role, string> = {
  institution_admin: "Institution administrator",
  credit_analyst: "Credit analyst",
  credit_approver: "Credit approver",
  auditor: "Auditor",
  borrower_contributor: "Borrower contributor",
};

export function permissionsFor(role: Role, grants: string[] = []): Set<Permission> {
  const set = new Set<Permission>(ROLE_PERMISSIONS[role]);
  for (const g of grants) if ((GRANTABLE as string[]).includes(g)) set.add(g as Permission);
  return set;
}
