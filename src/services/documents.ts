import { and, eq, inArray, sql } from "drizzle-orm";
import { withTenant } from "@/db/client";
import {
  documentPages, documents, extractionRuns, institutions, loans, uploadRequests, type DocKind,
} from "@/db/schema";
import { assertLoanAccess, assertPerm, type Ctx } from "@/auth/context";
import { NotFoundError, ValidationError, AuthzError } from "@/auth/errors";
import { objectStore } from "@/storage";
import { audit, type Actor } from "./audit";
import { enqueue } from "./jobs";
import { MAX_UPLOAD_BYTES, detectType, scanUpload, sha256 } from "./scan";
import { extractPdfPages } from "./pdf";
import { extractorFor } from "./extraction";
import { applyExtraction } from "./apply-extraction";
import { refreshReportingObligations } from "./reporting";
import { systemDb } from "@/db/client";

export const DOC_KINDS: DocKind[] = [
  "agreement", "amendment", "waiver", "reporting_package", "financial_statements", "compliance_certificate", "other",
];

export const DOC_KIND_LABELS: Record<DocKind, string> = {
  agreement: "Credit agreement",
  amendment: "Amendment",
  waiver: "Waiver",
  reporting_package: "Reporting package",
  financial_statements: "Financial statements",
  compliance_certificate: "Compliance certificate",
  filing: "Public filing",
  other: "Other",
};

export type UploadInput = {
  loanId: string;
  kind: DocKind;
  title?: string;
  filename: string;
  bytes: Buffer;
  uploadRequestId?: string | null;
};

/** Stores an upload in private storage, quarantined until screening clears it. */
export async function uploadDocument(ctx: Ctx, input: UploadInput) {
  if (!DOC_KINDS.includes(input.kind)) throw new ValidationError("Unknown document type");
  if (input.bytes.length > MAX_UPLOAD_BYTES) throw new ValidationError(`Files are limited to ${Math.floor(MAX_UPLOAD_BYTES / 1024 / 1024)} MB`);
  const mime = detectType(input.bytes, input.filename);
  if (!mime) throw new ValidationError("Only PDF files (and CSV for financial imports) are accepted");
  const filename = input.filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120);
  const hash = sha256(input.bytes);

  const prepared = await withTenant(ctx.institutionId, async (tx) => {
    let kind = input.kind;
    let request: typeof uploadRequests.$inferSelect | undefined;
    if (ctx.role === "borrower_contributor") {
      assertPerm(ctx, "borrower.upload");
      if (!input.uploadRequestId || !ctx.borrowerId) throw new AuthzError("Borrower uploads must answer an open request");
      [request] = await tx.select().from(uploadRequests).where(and(
        eq(uploadRequests.id, input.uploadRequestId), eq(uploadRequests.borrowerId, ctx.borrowerId),
        eq(uploadRequests.loanId, input.loanId), eq(uploadRequests.status, "open"),
      ));
      if (!request) throw new NotFoundError("Upload request not found");
      kind = request.docKind;
    } else {
      await assertLoanAccess(tx, ctx, input.loanId, "document.upload");
    }
    const [dup] = await tx.select().from(documents).where(and(eq(documents.loanId, input.loanId), eq(documents.sha256, hash)));
    if (dup) return { duplicate: dup, kind, request };
    return { duplicate: null, kind, request };
  });

  if (prepared.duplicate) return { document: prepared.duplicate, duplicate: true };

  const id = crypto.randomUUID();
  const storageKey = `institutions/${ctx.institutionId}/loans/${input.loanId}/${id}/${hash}${mime === "application/pdf" ? ".pdf" : ".csv"}`;
  await objectStore().put(storageKey, input.bytes, mime);

  const doc = await withTenant(ctx.institutionId, async (tx) => {
    const [row] = await tx.insert(documents).values({
      id, institutionId: ctx.institutionId, loanId: input.loanId, kind: prepared.kind,
      title: (input.title || filename).slice(0, 160), filename, storageKey, sha256: hash, sizeBytes: input.bytes.length,
      mimeType: mime, status: "quarantined", uploadRequestId: prepared.request?.id ?? null, uploadedBy: ctx.userId,
    }).returning();
    await audit(tx, ctx, {
      action: "document.uploaded", entityType: "document", entityId: id, loanId: input.loanId,
      metadata: { kind: prepared.kind, sha256: hash, sizeBytes: input.bytes.length, viaRequest: prepared.request?.id ?? null },
    });
    return row;
  });
  await enqueue(ctx.institutionId, "document.process", { documentId: id }, `document.process:${id}`);
  return { document: doc, duplicate: false };
}

/** Background step: screen, extract text (OCR when needed), run extraction, apply drafts. */
export async function processDocument(institutionId: string, documentId: string) {
  const actor: Actor = { system: true, institutionId, label: "Document pipeline" };
  const [inst] = await systemDb().select().from(institutions).where(eq(institutions.id, institutionId));
  if (!inst) throw new NotFoundError("Institution not found");

  const doc = await withTenant(institutionId, async (tx) => {
    const [d] = await tx.select().from(documents).where(eq(documents.id, documentId));
    return d;
  });
  if (!doc) throw new NotFoundError("Document not found");
  if (!["quarantined", "clean", "failed", "processing"].includes(doc.status)) return { skipped: true };

  const bytes = await objectStore().get(doc.storageKey);
  if (sha256(bytes) !== doc.sha256) throw new Error("Stored object does not match its recorded hash");

  const scan = await scanUpload(bytes, doc.mimeType);
  await withTenant(institutionId, async (tx) => {
    await tx.update(documents).set({ scanResult: scan, status: scan.verdict === "clean" ? "processing" : "rejected" })
      .where(eq(documents.id, documentId));
    await audit(tx, actor, {
      action: scan.verdict === "clean" ? "document.cleared" : "document.rejected", entityType: "document",
      entityId: documentId, loanId: doc.loanId, metadata: { engine: scan.engine, reasons: scan.reasons },
    });
  });
  if (scan.verdict !== "clean") return { rejected: true };

  if (doc.mimeType !== "application/pdf") {
    await withTenant(institutionId, (tx) =>
      tx.update(documents).set({ status: "processed", processedAt: new Date() }).where(eq(documents.id, documentId)));
    return { processed: true };
  }

  let pages;
  try {
    pages = await extractPdfPages(bytes);
  } catch (err) {
    await withTenant(institutionId, async (tx) => {
      await tx.update(documents).set({ status: "failed", error: "Text could not be read from this PDF" }).where(eq(documents.id, documentId));
      await audit(tx, actor, { action: "document.failed", entityType: "document", entityId: documentId, loanId: doc.loanId });
    });
    throw err;
  }
  const extractor = extractorFor(inst.settings ?? {}, doc.kind);
  const result = await extractor.extract({ documentId, kind: doc.kind, pages: pages.map((p) => ({ page: p.page, text: p.text })) });
  if (pages.some((p) => p.ocr)) {
    result.warnings.push({ type: "ocr_used", message: `Text on page(s) ${pages.filter((p) => p.ocr).map((p) => p.page).join(", ")} was read by OCR. Check figures against the image.` });
  }

  await withTenant(institutionId, async (tx) => {
    await tx.insert(documentPages)
      .values(pages.map((p) => ({ institutionId, documentId, pageNo: p.page, text: p.text, ocr: p.ocr })))
      .onConflictDoNothing();
    const [run] = await tx.insert(extractionRuns).values({
      institutionId, documentId, extractor: result.extractor, status: "succeeded", output: result, warnings: result.warnings,
    }).returning();
    await applyExtraction(tx, actor, { ...doc, pageCount: pages.length }, run.id, result);
    await tx.update(documents).set({
      status: "processed", processedAt: new Date(), pageCount: pages.length, ocrUsed: pages.some((p) => p.ocr),
      effectiveDate: result.amendments[0]?.effectiveDate ?? result.waivers[0]?.effectiveDate ?? result.agreementDate ?? null,
      periodEnd: result.financials?.periodEnd ?? null,
    }).where(eq(documents.id, documentId));
    await audit(tx, actor, {
      action: "document.processed", entityType: "document", entityId: documentId, loanId: doc.loanId,
      metadata: {
        extractor: result.extractor, pages: pages.length, ocrPages: pages.filter((p) => p.ocr).length,
        covenants: result.covenants.length, amendments: result.amendments.length, waivers: result.waivers.length,
        warnings: result.warnings.map((w) => w.type),
      },
    });
    await refreshReportingObligations(tx, doc.loanId);
  });
  return { processed: true, extractor: result.extractor };
}

/** Re-queue a document whose processing failed. */
export async function reprocessDocument(ctx: Ctx, documentId: string) {
  const doc = await withTenant(ctx.institutionId, async (tx) => {
    const [d] = await tx.select().from(documents).where(eq(documents.id, documentId));
    if (!d) throw new NotFoundError("Document not found");
    await assertLoanAccess(tx, ctx, d.loanId, "document.upload");
    if (d.status !== "failed") throw new ValidationError("Only failed documents can be reprocessed");
    await audit(tx, ctx, { action: "document.reprocess_requested", entityType: "document", entityId: d.id, loanId: d.loanId });
    return d;
  });
  await enqueue(ctx.institutionId, "document.process", { documentId: doc.id }, `document.process:${doc.id}:${Date.now()}`);
}

/** Lists documents on a loan the user can see. */
export async function listDocuments(ctx: Ctx, loanId: string) {
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId, "document.read");
    return tx.select().from(documents).where(eq(documents.loanId, loanId)).orderBy(documents.uploadedAt);
  });
}

/** Page text for the source panel. */
export async function getDocumentPage(ctx: Ctx, documentId: string, pageNo: number) {
  return withTenant(ctx.institutionId, async (tx) => {
    const [doc] = await tx.select().from(documents).where(eq(documents.id, documentId));
    if (!doc) throw new NotFoundError("Document not found");
    await assertLoanAccess(tx, ctx, doc.loanId, "document.read");
    const [page] = await tx.select().from(documentPages).where(and(eq(documentPages.documentId, documentId), eq(documentPages.pageNo, pageNo)));
    await audit(tx, ctx, { action: "document.page_viewed", entityType: "document", entityId: documentId, loanId: doc.loanId, metadata: { page: pageNo } });
    return { doc, page: page ?? null };
  });
}

/** Permission-checked read of the original file. Every access is audited. */
export async function readOriginal(ctx: Ctx, documentId: string, reason: "view" | "download") {
  const doc = await withTenant(ctx.institutionId, async (tx) => {
    const [d] = await tx.select().from(documents).where(eq(documents.id, documentId));
    if (!d) throw new NotFoundError("Document not found");
    if (ctx.role === "borrower_contributor") {
      throw new NotFoundError("Document not found"); // borrowers see receipts, not stored files
    }
    await assertLoanAccess(tx, ctx, d.loanId, "document.read");
    if (d.status === "quarantined" || d.status === "rejected") throw new AuthzError("This file has not cleared screening");
    await audit(tx, ctx, { action: `document.${reason}`, entityType: "document", entityId: d.id, loanId: d.loanId });
    return d;
  });
  return { doc, bytes: await objectStore().get(doc.storageKey) };
}

/** Full-text search over document pages the user may see. Highlights use plain-text
 * markers (never HTML) because the page text is untrusted. */
export async function searchDocuments(ctx: Ctx, query: string, loanIds: string[]) {
  if (!query.trim() || !loanIds.length) return [];
  const q = query.slice(0, 200);
  return withTenant(ctx.institutionId, async (tx) => {
    const tsq = sql`websearch_to_tsquery('english', ${q})`;
    return tx.select({
      documentId: documents.id, title: documents.title, loanId: documents.loanId, pageNo: documentPages.pageNo,
      snippet: sql<string>`ts_headline('english', ${documentPages.text}, ${tsq}, 'StartSel=⟦, StopSel=⟧, MaxWords=18, MinWords=8')`,
    }).from(documentPages)
      .innerJoin(documents, eq(documents.id, documentPages.documentId))
      .where(and(sql`document_pages.tsv @@ ${tsq}`, inArray(documents.loanId, loanIds)))
      .orderBy(sql`ts_rank(document_pages.tsv, ${tsq}) desc`)
      .limit(20);
  });
}

export async function loansByIds(institutionId: string, ids: string[]) {
  if (!ids.length) return [];
  return withTenant(institutionId, (tx) => tx.select().from(loans).where(inArray(loans.id, ids)));
}
