import Papa from "papaparse";
import { and, eq, ne } from "drizzle-orm";
import { withTenant } from "@/db/client";
import { approvals, documents, financialInputs } from "@/db/schema";
import { assertLoanAccess, assertPerm, type Ctx } from "@/auth/context";
import { NotFoundError, SelfApprovalError, ValidationError } from "@/auth/errors";
import { LINE_ITEMS } from "@/domain/calc";
import { audit } from "./audit";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALUE_RE = /^-?\d+(\.\d{1,2})?$/;

export type InputEntry = {
  periodEnd: string;
  lineItem: string;
  value: string;
  sourceDocumentId: string;
  sourcePage: number;
  sourceQuote?: string;
};

function checkEntry(e: InputEntry) {
  if (!DATE_RE.test(e.periodEnd)) throw new ValidationError("Period end must be YYYY-MM-DD");
  if (!(e.lineItem in LINE_ITEMS)) throw new ValidationError(`Unknown line item ${e.lineItem}`);
  const v = String(e.value).replace(/[$,\s]/g, "");
  if (!VALUE_RE.test(v)) throw new ValidationError(`Value for ${e.lineItem} is not a number`);
  if (!e.sourceDocumentId || !e.sourcePage || e.sourcePage < 1) throw new ValidationError("Every figure needs a source document and page");
  return v;
}

/** Manual entry. Entries start as pending and need validation by a second person. */
export async function enterInput(ctx: Ctx, loanId: string, e: InputEntry) {
  assertPerm(ctx, "input.enter");
  const value = checkEntry(e);
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId, "input.enter");
    const [doc] = await tx.select({ id: documents.id }).from(documents).where(and(eq(documents.id, e.sourceDocumentId), eq(documents.loanId, loanId)));
    if (!doc) throw new ValidationError("Source document is not on this loan");
    const [row] = await tx.insert(financialInputs).values({
      institutionId: ctx.institutionId, loanId, periodEnd: e.periodEnd, lineItem: e.lineItem, value,
      sourceDocumentId: e.sourceDocumentId, sourcePage: e.sourcePage, sourceQuote: e.sourceQuote?.slice(0, 200) ?? null,
      entryMethod: "manual", status: "pending", enteredBy: ctx.userId,
    }).onConflictDoNothing().returning();
    if (row) await audit(tx, ctx, { action: "input.entered", entityType: "financial_input", entityId: row.id, loanId, metadata: { periodEnd: e.periodEnd, item: e.lineItem } });
    return row ?? null;
  });
}

/** CSV import: period_end,line_item,value,source_document,source_page
 * source_document is the file name or id of a document already on the loan. */
export async function importCsv(ctx: Ctx, loanId: string, csvText: string) {
  assertPerm(ctx, "input.enter");
  const parsed = Papa.parse<Record<string, string>>(csvText.trim(), { header: true, skipEmptyLines: true });
  if (parsed.errors.length) throw new ValidationError(`CSV could not be read: ${parsed.errors[0].message}`);
  const required = ["period_end", "line_item", "value", "source_document", "source_page"];
  const missingCols = required.filter((c) => !parsed.meta.fields?.includes(c));
  if (missingCols.length) throw new ValidationError(`CSV is missing columns: ${missingCols.join(", ")}`);
  if (parsed.data.length > 500) throw new ValidationError("CSV imports are limited to 500 rows");

  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId, "input.enter");
    const docs = await tx.select({ id: documents.id, filename: documents.filename }).from(documents).where(eq(documents.loanId, loanId));
    const accepted: string[] = [];
    const rejected: { row: number; reason: string }[] = [];
    for (const [i, r] of parsed.data.entries()) {
      try {
        const doc = docs.find((d) => d.id === r.source_document?.trim() || d.filename === r.source_document?.trim());
        if (!doc) throw new ValidationError(`Source document "${r.source_document}" is not on this loan`);
        const entry: InputEntry = {
          periodEnd: r.period_end?.trim(), lineItem: r.line_item?.trim(), value: r.value, sourceDocumentId: doc.id,
          sourcePage: Number(r.source_page),
        };
        const value = checkEntry(entry);
        const [row] = await tx.insert(financialInputs).values({
          institutionId: ctx.institutionId, loanId, periodEnd: entry.periodEnd, lineItem: entry.lineItem, value,
          sourceDocumentId: doc.id, sourcePage: entry.sourcePage, entryMethod: "csv", status: "pending", enteredBy: ctx.userId,
        }).onConflictDoNothing().returning({ id: financialInputs.id });
        if (row) accepted.push(row.id);
        else rejected.push({ row: i + 2, reason: "Duplicate of an existing entry" });
      } catch (err) {
        rejected.push({ row: i + 2, reason: (err as Error).message });
      }
    }
    await audit(tx, ctx, { action: "inputs.imported", entityType: "loan", entityId: loanId, loanId, metadata: { accepted: accepted.length, rejected: rejected.length } });
    return { accepted: accepted.length, rejected };
  });
}

/** Second-person validation. Other validated values for the same line item are superseded. */
export async function validateInput(ctx: Ctx, inputId: string, decision: "validated" | "rejected" = "validated") {
  assertPerm(ctx, "input.validate");
  return withTenant(ctx.institutionId, async (tx) => {
    const [inp] = await tx.select().from(financialInputs).where(eq(financialInputs.id, inputId));
    if (!inp) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, inp.loanId, "input.validate");
    if (inp.status !== "pending") throw new ValidationError("Only pending inputs can be validated");
    if (inp.enteredBy === ctx.userId) throw new SelfApprovalError("Someone other than the person who entered this figure must validate it");
    if (decision === "validated") {
      await tx.update(financialInputs).set({ status: "superseded" }).where(and(
        eq(financialInputs.loanId, inp.loanId), eq(financialInputs.periodEnd, inp.periodEnd), eq(financialInputs.lineItem, inp.lineItem),
        eq(financialInputs.status, "validated"), ne(financialInputs.id, inp.id),
      ));
    }
    await tx.update(financialInputs).set({ status: decision, validatedBy: ctx.userId, validatedAt: new Date() }).where(eq(financialInputs.id, inputId));
    await audit(tx, ctx, { action: `input.${decision}`, entityType: "financial_input", entityId: inputId, loanId: inp.loanId, metadata: { periodEnd: inp.periodEnd, item: inp.lineItem } });
  });
}

/** An override replaces a validated figure. It needs a source and a Credit Approver's approval. */
export async function requestOverride(ctx: Ctx, inputId: string, e: { value: string; reason: string; sourceDocumentId: string; sourcePage: number }) {
  assertPerm(ctx, "override.request");
  if (!e.reason?.trim()) throw new ValidationError("Give a reason for the override");
  return withTenant(ctx.institutionId, async (tx) => {
    const [orig] = await tx.select().from(financialInputs).where(eq(financialInputs.id, inputId));
    if (!orig) throw new NotFoundError();
    await assertLoanAccess(tx, ctx, orig.loanId, "override.request");
    const value = checkEntry({ periodEnd: orig.periodEnd, lineItem: orig.lineItem, value: e.value, sourceDocumentId: e.sourceDocumentId, sourcePage: e.sourcePage });
    const [doc] = await tx.select({ id: documents.id }).from(documents).where(and(eq(documents.id, e.sourceDocumentId), eq(documents.loanId, orig.loanId)));
    if (!doc) throw new ValidationError("Source document is not on this loan");
    const [row] = await tx.insert(financialInputs).values({
      institutionId: ctx.institutionId, loanId: orig.loanId, periodEnd: orig.periodEnd, lineItem: orig.lineItem, value,
      sourceDocumentId: e.sourceDocumentId, sourcePage: e.sourcePage, entryMethod: "override", status: "pending_approval",
      overrideOf: orig.id, overrideReason: e.reason.slice(0, 1000), enteredBy: ctx.userId,
    }).returning();
    const [a] = await tx.insert(approvals).values({
      institutionId: ctx.institutionId, loanId: orig.loanId, entityType: "override", entityId: row.id,
      summary: `Override ${LINE_ITEMS[orig.lineItem] ?? orig.lineItem} for ${orig.periodEnd}`, requestedBy: ctx.userId, reason: e.reason,
    }).returning();
    await audit(tx, ctx, { action: "override.requested", entityType: "financial_input", entityId: row.id, loanId: orig.loanId, reason: e.reason, metadata: { approval: a.id, overrideOf: orig.id } });
    return a;
  });
}

export async function listInputs(ctx: Ctx, loanId: string) {
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId);
    return tx.select().from(financialInputs).where(eq(financialInputs.loanId, loanId)).orderBy(financialInputs.periodEnd, financialInputs.lineItem);
  });
}
