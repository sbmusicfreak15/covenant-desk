import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { withTenant, type Tx } from "@/db/client";
import {
  approvals, covenants, inputMappings, waivers, type ApprovalEntity, type CovenantEdit, type Flag, type MappingSpec,
} from "@/db/schema";
import { assertLoanAccess, assertPerm, type Ctx } from "@/auth/context";
import { AuthzError, NotFoundError, SelfApprovalError, ValidationError } from "@/auth/errors";
import { STANDARD_MAPPINGS, formulaText } from "@/domain/calc";
import { addDays } from "@/domain/periods";
import { audit } from "./audit";
import { refreshReportingObligations } from "./reporting";

const BLOCKING: Flag["type"][] = ["conflicting_terms", "unresolved_cross_reference", "missing_page", "ambiguous_definition", "untrusted_instruction"];

export const EDITABLE_FIELDS = [
  "title", "obligatedEntity", "comparator", "threshold", "frequency", "deadlineDays", "applicability", "exceptions",
  "noticeRequirement", "curePeriodDays", "effectiveFrom", "approachingBand",
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

async function loadCovenant(tx: Tx, ctx: Ctx, id: string) {
  const [c] = await tx.select().from(covenants).where(eq(covenants.id, id));
  if (!c) throw new NotFoundError("Covenant not found");
  await assertLoanAccess(tx, ctx, c.loanId);
  return c;
}

function validateField(field: EditableField, value: unknown): string | number | null {
  if (value === null || value === "") return null;
  const v = String(value).trim();
  switch (field) {
    case "comparator":
      if (v !== ">=" && v !== "<=") throw new ValidationError("Comparator must be >= or <=");
      return v;
    case "threshold":
    case "approachingBand":
      if (!/^\d+(\.\d+)?$/.test(v.replace(/,/g, ""))) throw new ValidationError(`${field} must be a number`);
      return v.replace(/,/g, "");
    case "deadlineDays":
    case "curePeriodDays":
      if (!/^\d+$/.test(v)) throw new ValidationError(`${field} must be a whole number of days`);
      return Number(v);
    case "effectiveFrom":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ValidationError("Use a YYYY-MM-DD date");
      return v;
    default:
      return v.slice(0, 2000);
  }
}

/** Analyst edit of a draft. The original extraction is kept unchanged; every edit is logged. */
export async function editCovenantDraft(ctx: Ctx, id: string, changes: Partial<Record<EditableField, unknown>>, reason: string) {
  assertPerm(ctx, "covenant.propose");
  if (!reason?.trim()) throw new ValidationError("Give a reason for the edit");
  return withTenant(ctx.institutionId, async (tx) => {
    const c = await loadCovenant(tx, ctx, id);
    await assertLoanAccess(tx, ctx, c.loanId, "covenant.propose");
    if (c.status !== "draft") throw new ValidationError("Only drafts can be edited. Return it to draft first.");
    const set: Record<string, unknown> = {};
    const edits: CovenantEdit[] = [...c.edits];
    for (const [field, raw] of Object.entries(changes) as [EditableField, unknown][]) {
      if (!EDITABLE_FIELDS.includes(field)) throw new ValidationError(`Field ${field} cannot be edited`);
      const value = validateField(field, raw);
      const from = (c as Record<string, unknown>)[field] ?? null;
      if (String(from ?? "") === String(value ?? "")) continue;
      set[field] = value;
      edits.push({ field, from, to: value, by: ctx.userId, at: new Date().toISOString(), reason: reason.slice(0, 500) });
    }
    if (!Object.keys(set).length) return c;
    const [row] = await tx.update(covenants).set({ ...set, edits, proposedBy: ctx.userId }).where(eq(covenants.id, id)).returning();
    await audit(tx, ctx, {
      action: "covenant.edited", entityType: "covenant", entityId: id, loanId: c.loanId, reason,
      metadata: { fields: Object.keys(set) },
    });
    return row;
  });
}

export async function resolveFlag(ctx: Ctx, kind: "covenant" | "waiver", id: string, index: number, resolution: string) {
  assertPerm(ctx, kind === "covenant" ? "covenant.propose" : "waiver.record");
  if (!resolution?.trim()) throw new ValidationError("Describe how the flag was resolved");
  return withTenant(ctx.institutionId, async (tx) => {
    const table = kind === "covenant" ? covenants : waivers;
    const [row] = await tx.select().from(table).where(eq(table.id, id));
    if (!row) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, row.loanId);
    if (row.status !== "draft") throw new ValidationError("Flags can be resolved on drafts only");
    const flags = [...row.flags];
    if (!flags[index]) throw new NotFoundError("Flag not found");
    flags[index] = { ...flags[index], resolved: true, resolvedBy: ctx.userId, resolution: resolution.slice(0, 1000) };
    await tx.update(table).set({ flags }).where(eq(table.id, id));
    await audit(tx, ctx, { action: `${kind}.flag_resolved`, entityType: kind, entityId: id, loanId: row.loanId, reason: resolution, metadata: { flag: flags[index].type } });
  });
}

export function openBlockingFlags(flags: Flag[]) {
  return flags.filter((f) => BLOCKING.includes(f.type) && !f.resolved);
}

async function createApproval(tx: Tx, ctx: Ctx, entityType: ApprovalEntity, entityId: string, loanId: string, summary: string, reason?: string) {
  const [existing] = await tx.select().from(approvals).where(and(
    eq(approvals.entityType, entityType), eq(approvals.entityId, entityId), eq(approvals.status, "pending"),
  ));
  if (existing) return existing;
  const [a] = await tx.insert(approvals).values({
    institutionId: ctx.institutionId, loanId, entityType, entityId, summary, requestedBy: ctx.userId, reason: reason ?? null,
  }).returning();
  return a;
}

export async function submitCovenant(ctx: Ctx, id: string, note?: string) {
  assertPerm(ctx, "covenant.propose");
  return withTenant(ctx.institutionId, async (tx) => {
    const c = await loadCovenant(tx, ctx, id);
    await assertLoanAccess(tx, ctx, c.loanId, "covenant.propose");
    if (c.status !== "draft") throw new ValidationError("Only drafts can be submitted");
    const open = openBlockingFlags(c.flags);
    if (open.length) throw new ValidationError(`Resolve ${open.length} review flag(s) before submitting`);
    if (c.category === "financial" && (!c.threshold || !c.comparator)) throw new ValidationError("A financial covenant needs a threshold and comparator");
    await tx.update(covenants).set({ status: "pending_approval", submittedBy: ctx.userId, submittedAt: new Date() }).where(eq(covenants.id, id));
    const summary = c.supersedesId ? `Amend ${c.title} (${c.clauseRef ?? c.key}) to v${c.version}` : `Activate ${c.title} (${c.clauseRef ?? c.key})`;
    const a = await createApproval(tx, ctx, "covenant", id, c.loanId, summary, note);
    await audit(tx, ctx, { action: "covenant.submitted", entityType: "covenant", entityId: id, loanId: c.loanId, reason: note ?? null, metadata: { approval: a.id } });
    return a;
  });
}

const APPROVE_PERM = {
  covenant: "covenant.approve", waiver: "waiver.approve", override: "override.approve", breach: "breach.confirm", mapping: "mapping.approve",
} as const;

/** Independent approval. The decider must hold the approval permission and must not be the
 * requester, nor anyone who edited the record. Enforced here and by database constraints. */
export async function decideApproval(
  ctx: Ctx, approvalId: string, decision: "approved" | "rejected", note: string,
  extra?: { noticeDate?: string | null },
) {
  return withTenant(ctx.institutionId, async (tx) => {
    const [a] = await tx.select().from(approvals).where(eq(approvals.id, approvalId));
    if (!a) throw new NotFoundError("Approval not found");
    assertPerm(ctx, APPROVE_PERM[a.entityType]);
    if (a.loanId) await assertLoanAccess(tx, ctx, a.loanId, APPROVE_PERM[a.entityType]);
    if (a.status !== "pending") throw new ValidationError("This request was already decided");
    if (a.requestedBy === ctx.userId) throw new SelfApprovalError();
    if (decision === "rejected" && !note?.trim()) throw new ValidationError("Give a reason for rejecting");

    const { applyApprovalDecision } = await import("./approval-effects");
    await applyApprovalDecision(tx, ctx, a, decision, extra ?? {});
    await tx.update(approvals).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: note || null })
      .where(eq(approvals.id, approvalId));
    await audit(tx, ctx, {
      action: `approval.${decision}`, entityType: a.entityType, entityId: a.entityId, loanId: a.loanId, reason: note || null,
      metadata: { approval: a.id, requestedBy: a.requestedBy },
    });
    return a;
  });
}

/** Called when a covenant version is approved. */
export async function activateCovenant(tx: Tx, ctx: Ctx, id: string) {
  const [c] = await tx.select().from(covenants).where(eq(covenants.id, id));
  if (!c) throw new NotFoundError();
  if (c.edits.some((e) => e.by === ctx.userId) || c.proposedBy === ctx.userId || c.submittedBy === ctx.userId) {
    throw new SelfApprovalError("You edited or submitted this covenant, so someone else must approve it");
  }
  if (c.supersedesId) {
    if (!c.effectiveFrom) throw new ValidationError("An amended covenant needs an effective date");
    await tx.update(covenants).set({ status: "superseded", effectiveTo: addDays(c.effectiveFrom, -1) }).where(eq(covenants.id, c.supersedesId));
  }
  // A new original version replaces any earlier active version of the same key (e.g. re-extraction).
  if (!c.supersedesId) {
    const others = await tx.select({ id: covenants.id }).from(covenants).where(and(
      eq(covenants.loanId, c.loanId), eq(covenants.key, c.key), eq(covenants.status, "active"), ne(covenants.id, c.id),
    ));
    if (others.length) throw new ValidationError("An active version of this covenant already exists. Record a change as an amendment.");
  }
  await tx.update(covenants).set({ status: "active", approvedBy: ctx.userId, approvedAt: new Date() }).where(eq(covenants.id, id));
  if (c.category === "financial" && c.metric && c.metric in STANDARD_MAPPINGS) {
    await ensureMappingProposal(tx, c.institutionId, c.loanId, c.metric as keyof typeof STANDARD_MAPPINGS, c.definitions.map((d) => d.text).join(" "));
  }
  if (c.category === "reporting") await refreshReportingObligations(tx, c.loanId);
}

async function ensureMappingProposal(tx: Tx, institutionId: string, loanId: string, metric: keyof typeof STANDARD_MAPPINGS, definitionText: string) {
  const [existing] = await tx.select({ id: inputMappings.id }).from(inputMappings)
    .where(and(eq(inputMappings.loanId, loanId), eq(inputMappings.metric, metric), inArray(inputMappings.status, ["draft", "active"])));
  if (existing) return;
  await tx.insert(inputMappings).values({
    institutionId, loanId, metric, version: 1, spec: STANDARD_MAPPINGS[metric], status: "draft", proposedBySystem: true,
    definitionSource: definitionText.slice(0, 2000) || null,
  }).onConflictDoNothing();
}

/** Analyst proposes a different mapping (for agreement-specific definitions). */
export async function proposeMapping(ctx: Ctx, loanId: string, metric: "dscr" | "leverage" | "liquidity", spec: MappingSpec, reason: string) {
  assertPerm(ctx, "covenant.propose");
  validateSpec(spec);
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId, "covenant.propose");
    const [latest] = await tx.select().from(inputMappings).where(and(eq(inputMappings.loanId, loanId), eq(inputMappings.metric, metric)))
      .orderBy(desc(inputMappings.version)).limit(1);
    await tx.update(inputMappings).set({ status: "superseded" })
      .where(and(eq(inputMappings.loanId, loanId), eq(inputMappings.metric, metric), eq(inputMappings.status, "draft")));
    const [m] = await tx.insert(inputMappings).values({
      institutionId: ctx.institutionId, loanId, metric, version: (latest?.version ?? 0) + 1, spec, status: "draft",
      proposedBy: ctx.userId, definitionSource: latest?.definitionSource ?? null,
    }).returning();
    await audit(tx, ctx, { action: "mapping.proposed", entityType: "mapping", entityId: m.id, loanId, reason, metadata: { metric, formula: formulaText(spec) } });
    return m;
  });
}

function validateSpec(spec: MappingSpec) {
  const terms = spec.kind === "ratio" ? [...spec.numerator, ...spec.denominator] : spec.terms;
  if (!terms.length || terms.some((t) => !/^[a-z_]{2,40}$/.test(t.item) || ![1, -1].includes(t.sign))) {
    throw new ValidationError("Mapping terms are invalid");
  }
  if (spec.kind === "ratio" && (!spec.numerator.length || !spec.denominator.length)) throw new ValidationError("A ratio needs a numerator and a denominator");
}

/** Mappings are analyst-approved. A person may not approve a mapping they proposed. */
export async function approveMapping(ctx: Ctx, mappingId: string) {
  assertPerm(ctx, "mapping.approve");
  return withTenant(ctx.institutionId, async (tx) => {
    const [m] = await tx.select().from(inputMappings).where(eq(inputMappings.id, mappingId));
    if (!m) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, m.loanId, "mapping.approve");
    if (m.status !== "draft") throw new ValidationError("Only draft mappings can be approved");
    if (m.proposedBy === ctx.userId) throw new SelfApprovalError();
    await tx.update(inputMappings).set({ status: "superseded" })
      .where(and(eq(inputMappings.loanId, m.loanId), eq(inputMappings.metric, m.metric), eq(inputMappings.status, "active")));
    await tx.update(inputMappings).set({ status: "active", approvedBy: ctx.userId, approvedAt: new Date() }).where(eq(inputMappings.id, mappingId));
    await audit(tx, ctx, { action: "mapping.approved", entityType: "mapping", entityId: mappingId, loanId: m.loanId, metadata: { metric: m.metric, version: m.version } });
  });
}

/** Records a waiver draft for submission (from an uploaded waiver or by hand). */
export async function submitWaiver(ctx: Ctx, waiverId: string, changes: { covenantKey?: string; expiresOn?: string | null }, note?: string) {
  assertPerm(ctx, "waiver.record");
  return withTenant(ctx.institutionId, async (tx) => {
    const [w] = await tx.select().from(waivers).where(eq(waivers.id, waiverId));
    if (!w) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, w.loanId, "waiver.record");
    if (w.status !== "draft") throw new ValidationError("Only drafts can be submitted");
    const open = openBlockingFlags(w.flags);
    if (open.length) throw new ValidationError(`Resolve ${open.length} review flag(s) before submitting`);
    const covenantKey = changes.covenantKey ?? w.covenantKey;
    if (covenantKey === "unknown") throw new ValidationError("Choose the covenant this waiver applies to");
    await tx.update(waivers).set({ covenantKey, expiresOn: changes.expiresOn ?? w.expiresOn, status: "pending_approval", submittedBy: ctx.userId })
      .where(eq(waivers.id, waiverId));
    const a = await createApproval(tx, ctx, "waiver", waiverId, w.loanId, `Record waiver of ${w.clauseRef ?? covenantKey} for ${w.waivedPeriods.join(", ")}`, note);
    await audit(tx, ctx, { action: "waiver.submitted", entityType: "waiver", entityId: waiverId, loanId: w.loanId, metadata: { approval: a.id } });
    return a;
  });
}

export async function listRegister(ctx: Ctx, loanId: string) {
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId);
    const covs = await tx.select().from(covenants).where(eq(covenants.loanId, loanId)).orderBy(covenants.key, covenants.version);
    const maps = await tx.select().from(inputMappings).where(eq(inputMappings.loanId, loanId)).orderBy(inputMappings.metric, inputMappings.version);
    const ws = await tx.select().from(waivers).where(eq(waivers.loanId, loanId)).orderBy(waivers.createdAt);
    const pending = await tx.select().from(approvals).where(and(eq(approvals.loanId, loanId), eq(approvals.status, "pending")));
    return { covenants: covs, mappings: maps, waivers: ws, pendingApprovals: pending };
  });
}

export async function returnToDraft(ctx: Ctx, id: string) {
  assertPerm(ctx, "covenant.propose");
  return withTenant(ctx.institutionId, async (tx) => {
    const c = await loadCovenant(tx, ctx, id);
    if (c.status !== "pending_approval" && c.status !== "rejected") throw new ValidationError("Only submitted or rejected covenants can return to draft");
    if (c.status === "pending_approval" && c.submittedBy !== ctx.userId) throw new AuthzError("Only the submitter can withdraw");
    await tx.update(covenants).set({ status: "draft", submittedBy: null, submittedAt: null }).where(eq(covenants.id, id));
    await tx.update(approvals).set({ status: "rejected", decisionNote: "Withdrawn by submitter" })
      .where(and(eq(approvals.entityId, id), eq(approvals.status, "pending"), isNull(approvals.decidedBy), eq(approvals.requestedBy, ctx.userId)));
    await audit(tx, ctx, { action: "covenant.returned_to_draft", entityType: "covenant", entityId: id, loanId: c.loanId });
  });
}
