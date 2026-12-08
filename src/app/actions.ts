"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { and, eq } from "drizzle-orm";
import { requireCtx, startSession, endSession, demoModeEnabled } from "@/auth/session";
import type { Ctx } from "@/auth/context";
import { AuthzError, NotFoundError, ValidationError } from "@/auth/errors";
import { systemDb } from "@/db/client";
import { institutions, users, type DocKind, type MappingSpec } from "@/db/schema";
import { reprocessDocument, uploadDocument } from "@/services/documents";
import {
  approveMapping, decideApproval, editCovenantDraft, proposeMapping, resolveFlag, returnToDraft, submitCovenant, submitWaiver,
  EDITABLE_FIELDS, type EditableField,
} from "@/services/covenants";
import { enterInput, importCsv, requestOverride, validateInput } from "@/services/financials";
import { runPendingJobs, enqueue, safeError } from "@/services/jobs";
import { runTests } from "@/services/testing";
import { determineDefault, proposeBreach, resolveBreach } from "@/services/breaches";
import { reviewAlert } from "@/services/alerts";
import {
  changeRole, createUploadRequest, placeLegalHold, releaseLegalHold, setBorrowerCik, setGrant, setLoanAssignment, setPortfolioAccess,
  updateSettings,
} from "@/services/admin";
import { assertPerm } from "@/auth/context";

function safeBack(v: FormDataEntryValue | null, fallback = "/portfolio") {
  const s = typeof v === "string" ? v : "";
  return s.startsWith("/") && !s.startsWith("//") && !s.includes("\\") ? s : fallback;
}

function withParam(path: string, key: string, value: string) {
  const [p, q = ""] = path.split("?");
  const params = new URLSearchParams(q);
  params.delete("notice");
  params.delete("error");
  params.set(key, value);
  return `${p}?${params.toString()}`;
}

function publicMessage(err: unknown) {
  if (err instanceof ValidationError || err instanceof AuthzError || err instanceof NotFoundError) return err.message;
  console.error(`[action] ${safeError(err)}`);
  return "Something went wrong. The error was logged without document content.";
}

async function run(form: FormData, fn: (ctx: Ctx) => Promise<string | void>) {
  const back = safeBack(form.get("back"));
  const ctx = await requireCtx();
  let target: string;
  try {
    const msg = await fn(ctx);
    target = withParam(back, "notice", msg || "Saved");
  } catch (err) {
    target = withParam(back, "error", publicMessage(err));
  }
  revalidatePath(back.split("?")[0]);
  redirect(target);
}

const str = (f: FormData, k: string) => {
  const v = f.get(k);
  return typeof v === "string" ? v.trim() : "";
};

function kickJobs(institutionId: string) {
  after(async () => {
    try {
      await runPendingJobs(5, { institutionId });
    } catch (err) {
      console.error(`[jobs] ${safeError(err)}`);
    }
  });
}

// ---------- Session ----------
export async function demoLogin(form: FormData) {
  if (!demoModeEnabled()) redirect("/login?error=Demo%20sign-in%20is%20off");
  const userId = str(form, "userId");
  const [row] = await systemDb().select({ user: users, isDemo: institutions.isDemo }).from(users)
    .innerJoin(institutions, eq(institutions.id, users.institutionId))
    .where(and(eq(users.id, userId), eq(users.status, "active")));
  if (!row?.isDemo) redirect("/login?error=Unknown%20demo%20account");
  await startSession(row.user, "demo");
  const { audit } = await import("@/services/audit");
  const { withTenant: wt } = await import("@/db/client");
  const { makeCtx } = await import("@/auth/context");
  await wt(row.user.institutionId, (tx) => audit(tx, makeCtx(row.user, true), { action: "session.signed_in", entityType: "user", entityId: row.user.id, metadata: { method: "demo" } }));
  redirect(row.user.role === "borrower_contributor" ? "/borrower" : row.user.role === "institution_admin" ? "/admin" : "/portfolio");
}

export async function logout() {
  await endSession();
  redirect("/login");
}

// ---------- Documents ----------
export async function uploadAction(form: FormData) {
  await run(form, async (ctx) => {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Choose a file to upload");
    const bytes = Buffer.from(await file.arrayBuffer());
    const r = await uploadDocument(ctx, {
      loanId: str(form, "loanId"), kind: (str(form, "kind") || "other") as DocKind, title: str(form, "title"), filename: file.name, bytes,
      uploadRequestId: str(form, "uploadRequestId") || null,
    });
    if (r.duplicate) return "This exact file is already on the loan; nothing new was created";
    kickJobs(ctx.institutionId);
    return "Uploaded and quarantined for screening. Processing has started";
  });
}

export async function reprocessAction(form: FormData) {
  await run(form, async (ctx) => {
    await reprocessDocument(ctx, str(form, "id"));
    kickJobs(ctx.institutionId);
    return "Queued for processing again";
  });
}

export async function processQueueAction(form: FormData) {
  await run(form, async (ctx) => {
    if (!ctx.perms.has("jobs.run") && !ctx.perms.has("document.upload")) throw new AuthzError();
    const r = await runPendingJobs(10, { institutionId: ctx.institutionId });
    return r.length ? `Ran ${r.length} job(s): ${r.filter((x) => x.ok).length} succeeded` : "No queued jobs";
  });
}

export async function pollFeedsAction(form: FormData) {
  await run(form, async (ctx) => {
    assertPerm(ctx, "alert.manage");
    await enqueue(ctx.institutionId, "feeds.poll", {}, `feeds.poll:${ctx.institutionId}:${new Date().toISOString().slice(0, 13)}`);
    await runPendingJobs(3, { institutionId: ctx.institutionId });
    return "Public sources checked";
  });
}

// ---------- Covenants ----------
export async function editCovenantAction(form: FormData) {
  await run(form, async (ctx) => {
    const changes: Partial<Record<EditableField, unknown>> = {};
    for (const f of EDITABLE_FIELDS) if (form.has(f)) changes[f] = str(form, f);
    await editCovenantDraft(ctx, str(form, "id"), changes, str(form, "reason"));
    return "Draft updated; the original extraction is kept";
  });
}

export async function resolveFlagAction(form: FormData) {
  await run(form, async (ctx) => {
    await resolveFlag(ctx, (str(form, "kind") || "covenant") as "covenant" | "waiver", str(form, "id"), Number(str(form, "index")), str(form, "resolution"));
    return "Flag resolved";
  });
}

export async function submitCovenantAction(form: FormData) {
  await run(form, async (ctx) => {
    await submitCovenant(ctx, str(form, "id"), str(form, "note"));
    return "Submitted for independent approval";
  });
}

export async function returnToDraftAction(form: FormData) {
  await run(form, async (ctx) => {
    await returnToDraft(ctx, str(form, "id"));
    return "Returned to draft";
  });
}

export async function decideAction(form: FormData) {
  await run(form, async (ctx) => {
    const decision = str(form, "decision") === "approved" ? "approved" : "rejected";
    await decideApproval(ctx, str(form, "approvalId"), decision, str(form, "note"), { noticeDate: str(form, "noticeDate") || null });
    return decision === "approved" ? "Approved" : "Rejected";
  });
}

export async function approveMappingAction(form: FormData) {
  await run(form, async (ctx) => {
    await approveMapping(ctx, str(form, "id"));
    await runTests(ctx, str(form, "loanId")).catch(() => undefined);
    return "Mapping approved";
  });
}

export async function proposeMappingAction(form: FormData) {
  await run(form, async (ctx) => {
    const spec = JSON.parse(str(form, "spec")) as MappingSpec;
    await proposeMapping(ctx, str(form, "loanId"), str(form, "metric") as "dscr" | "leverage" | "liquidity", spec, str(form, "reason"));
    return "Mapping proposed; another analyst approves it";
  });
}

export async function submitWaiverAction(form: FormData) {
  await run(form, async (ctx) => {
    await submitWaiver(ctx, str(form, "id"), { covenantKey: str(form, "covenantKey") || undefined, expiresOn: str(form, "expiresOn") || null }, str(form, "note"));
    return "Waiver submitted for approval";
  });
}

// ---------- Financial inputs ----------
export async function enterInputAction(form: FormData) {
  await run(form, async (ctx) => {
    await enterInput(ctx, str(form, "loanId"), {
      periodEnd: str(form, "periodEnd"), lineItem: str(form, "lineItem"), value: str(form, "value"),
      sourceDocumentId: str(form, "sourceDocumentId"), sourcePage: Number(str(form, "sourcePage")),
    });
    return "Figure entered; a second person validates it";
  });
}

export async function importCsvAction(form: FormData) {
  await run(form, async (ctx) => {
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new ValidationError("Choose a CSV file");
    if (file.size > 512 * 1024) throw new ValidationError("CSV files are limited to 512 KB");
    const r = await importCsv(ctx, str(form, "loanId"), await file.text());
    const rej = r.rejected.slice(0, 3).map((x) => `row ${x.row}: ${x.reason}`).join("; ");
    return `Imported ${r.accepted} figure(s)${r.rejected.length ? `; ${r.rejected.length} rejected (${rej})` : ""}`;
  });
}

export async function validateInputAction(form: FormData) {
  await run(form, async (ctx) => {
    await validateInput(ctx, str(form, "id"), str(form, "decision") === "rejected" ? "rejected" : "validated");
    return "Recorded";
  });
}

export async function overrideAction(form: FormData) {
  await run(form, async (ctx) => {
    await requestOverride(ctx, str(form, "id"), {
      value: str(form, "value"), reason: str(form, "reason"), sourceDocumentId: str(form, "sourceDocumentId"), sourcePage: Number(str(form, "sourcePage")),
    });
    return "Override sent to a Credit Approver";
  });
}

// ---------- Tests and breaches ----------
export async function runTestsAction(form: FormData) {
  await run(form, async (ctx) => {
    const r = await runTests(ctx, str(form, "loanId"));
    return `Tests run: ${r.length} result(s)`;
  });
}

export async function proposeBreachAction(form: FormData) {
  await run(form, async (ctx) => {
    await proposeBreach(ctx, str(form, "testId"), str(form, "note"));
    return "Sent to a Credit Approver for confirmation";
  });
}

export async function resolveBreachAction(form: FormData) {
  await run(form, async (ctx) => {
    await resolveBreach(ctx, str(form, "id"), str(form, "outcome") === "cured" ? "cured" : "resolved", str(form, "note"));
    return "Breach record updated";
  });
}

export async function determineDefaultAction(form: FormData) {
  await run(form, async (ctx) => {
    await determineDefault(ctx, str(form, "id"), str(form, "note"));
    return "Event of Default recorded";
  });
}

// ---------- Alerts ----------
export async function alertAction(form: FormData) {
  await run(form, async (ctx) => {
    const action = str(form, "action") as "assign" | "dismiss" | "escalate" | "reopen";
    await reviewAlert(ctx, str(form, "id"), action, str(form, "note"), str(form, "assignee") || undefined);
    return "Alert updated";
  });
}

export async function cikAction(form: FormData) {
  await run(form, async (ctx) => {
    await setBorrowerCik(ctx, str(form, "borrowerId"), {
      cik: str(form, "cik") || null, relationship: (str(form, "relationship") || null) as "issuer" | "subsidiary" | null,
      issuerName: str(form, "issuerName") || null, confirm: str(form, "confirm") === "on",
    });
    return "Public identifier saved";
  });
}

// ---------- Requests ----------
export async function uploadRequestAction(form: FormData) {
  await run(form, async (ctx) => {
    await createUploadRequest(ctx, str(form, "loanId"), str(form, "docKind") as DocKind, str(form, "periodEnd") || null, str(form, "dueDate") || null, str(form, "note") || null);
    return "Request sent to the borrower";
  });
}

// ---------- Administration ----------
export async function roleAction(form: FormData) {
  await run(form, async (ctx) => {
    await changeRole(ctx, str(form, "userId"), str(form, "role") as never, str(form, "reason") || "Role change");
    return "Role updated";
  });
}

export async function grantAction(form: FormData) {
  await run(form, async (ctx) => {
    await setGrant(ctx, str(form, "userId"), str(form, "grant"), str(form, "on") === "1", str(form, "reason") || "Permission change");
    return "Permission updated";
  });
}

export async function portfolioAccessAction(form: FormData) {
  await run(form, async (ctx) => {
    await setPortfolioAccess(ctx, str(form, "userId"), str(form, "portfolioId"), str(form, "on") === "1");
    return "Access updated";
  });
}

export async function assignmentAction(form: FormData) {
  await run(form, async (ctx) => {
    await setLoanAssignment(ctx, str(form, "userId"), str(form, "loanId"), str(form, "on") === "1");
    return "Assignment updated";
  });
}

export async function settingsAction(form: FormData) {
  await run(form, async (ctx) => {
    await updateSettings(ctx, {
      aiProvider: str(form, "aiProvider") === "gateway" ? "gateway" : "none",
      aiModel: str(form, "aiModel") || undefined,
      aiApproved: str(form, "aiApproved") === "on",
      aiMaxCharsPerCall: Number(str(form, "aiMaxCharsPerCall")) || 24000,
      mfaRequired: str(form, "mfaRequired") === "on",
      retentionYears: Number(str(form, "retentionYears")) || 7,
    }, str(form, "reason") || "Settings change");
    return "Settings saved";
  });
}

export async function legalHoldAction(form: FormData) {
  await run(form, async (ctx) => {
    if (str(form, "holdId")) {
      await releaseLegalHold(ctx, str(form, "holdId"), str(form, "reason") || "Released");
      return "Hold released";
    }
    await placeLegalHold(ctx, str(form, "loanId") || null, str(form, "reason"));
    return "Legal hold placed";
  });
}
