import { and, desc, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  covenants, documents, financialInputs, uploadRequests, waivers, type Flag,
} from "@/db/schema";
import { audit, type Actor } from "./audit";
import type { ExtractionResult } from "./extraction/types";

type Doc = typeof documents.$inferSelect;

/**
 * Turns an extraction result into DRAFT records only. Nothing here activates a covenant,
 * changes a threshold in force, approves a waiver or validates a financial input; those
 * steps need a person with the right permission (and for approvals, a second person).
 * Dedupe keys include the document hash, so reprocessing the same file creates nothing new.
 */
export async function applyExtraction(tx: Tx, actor: Actor, doc: Doc, runId: string, result: ExtractionResult) {
  const institutionId = doc.institutionId;
  const docFlags = result.warnings;

  if (doc.kind === "agreement") {
    for (const c of result.covenants) {
      const dedupeKey = `cov:${doc.loanId}:${doc.sha256}:${c.key}`;
      const inserted = await tx.insert(covenants).values({
        institutionId, loanId: doc.loanId, key: c.key, version: 1, category: c.category, metric: c.metric, title: c.title,
        status: "draft", obligatedEntity: c.obligatedEntity, clauseRef: c.clauseRef, page: c.page, clauseText: c.clauseText,
        definitions: c.definitions, comparator: c.comparator, threshold: c.threshold, thresholdUnit: c.thresholdUnit,
        frequency: c.frequency, deadlineDays: c.deadlineDays, applicability: c.applicability, exceptions: c.exceptions,
        noticeRequirement: c.noticeRequirement, curePeriodDays: c.curePeriodDays, effectiveFrom: result.agreementDate,
        sourceDocumentId: doc.id, extractionRunId: runId, citations: c.citations, flags: [...c.flags, ...docFlags],
        originalExtraction: c as unknown as Record<string, unknown>, dedupeKey,
      }).onConflictDoNothing().returning({ id: covenants.id });
      if (inserted[0]) {
        await audit(tx, actor, {
          action: "covenant.drafted", entityType: "covenant", entityId: inserted[0].id, loanId: doc.loanId,
          metadata: { key: c.key, source: doc.id, extractor: result.extractor, flags: c.flags.map((f) => f.type) },
        });
      }
    }
  }

  if (doc.kind === "amendment") {
    for (const a of result.amendments) {
      const [current] = await tx.select().from(covenants).where(and(
        eq(covenants.loanId, doc.loanId), eq(covenants.clauseRef, a.clauseRef), inArray(covenants.status, ["active"]),
      )).orderBy(desc(covenants.version)).limit(1);
      const flags: Flag[] = [...a.flags, ...docFlags];
      if (!current) {
        flags.push({ type: "unresolved_cross_reference", message: `${a.clauseRef} does not match an active covenant on this loan.` });
        continue;
      }
      const dedupeKey = `cov:${doc.loanId}:${doc.sha256}:${current.key}:amend`;
      const inserted = await tx.insert(covenants).values({
        ...stripIds(current), version: current.version + 1, status: "draft", threshold: a.threshold ?? current.threshold,
        effectiveFrom: a.effectiveDate, effectiveTo: null, sourceDocumentId: doc.id, extractionRunId: runId,
        supersedesId: current.id, citations: { ...current.citations, threshold: a.citations.clause, ...a.citations },
        flags, originalExtraction: a as unknown as Record<string, unknown>, edits: [], dedupeKey,
        proposedBy: null, submittedBy: null, submittedAt: null, approvedBy: null, approvedAt: null,
      }).onConflictDoNothing().returning({ id: covenants.id });
      if (inserted[0]) {
        await audit(tx, actor, {
          action: "covenant.amendment_drafted", entityType: "covenant", entityId: inserted[0].id, loanId: doc.loanId,
          metadata: { key: current.key, supersedes: current.id, source: doc.id, flags: flags.map((f) => f.type) },
        });
      }
    }
  }

  if (doc.kind === "waiver") {
    for (const w of result.waivers) {
      const [cov] = await tx.select().from(covenants).where(and(eq(covenants.loanId, doc.loanId), eq(covenants.clauseRef, w.clauseRef)))
        .orderBy(desc(covenants.version)).limit(1);
      const flags: Flag[] = [...w.flags, ...docFlags];
      if (!cov) flags.push({ type: "unresolved_cross_reference", message: `${w.clauseRef} does not match a covenant on this loan.` });
      const inserted = await tx.insert(waivers).values({
        institutionId, loanId: doc.loanId, covenantKey: cov?.key ?? "unknown", clauseRef: w.clauseRef, waivedPeriods: w.periods,
        effectiveDate: w.effectiveDate, expiresOn: w.expiresOn, scopeText: w.scopeText, status: "draft", sourceDocumentId: doc.id,
        citations: w.citations, flags, dedupeKey: `waiver:${doc.loanId}:${doc.sha256}:${w.clauseRef}:${w.periods.join(",")}`,
      }).onConflictDoNothing().returning({ id: waivers.id });
      if (inserted[0]) {
        await audit(tx, actor, { action: "waiver.drafted", entityType: "waiver", entityId: inserted[0].id, loanId: doc.loanId, metadata: { clause: w.clauseRef } });
      }
    }
  }

  const fin = result.financials;
  if (fin?.periodEnd && fin.items.length) {
    for (const it of fin.items) {
      await tx.insert(financialInputs).values({
        institutionId, loanId: doc.loanId, periodEnd: fin.periodEnd, lineItem: it.item, value: it.value,
        sourceDocumentId: doc.id, sourcePage: it.citation.page, sourceQuote: it.citation.quote.slice(0, 200),
        entryMethod: "extracted", status: "pending",
      }).onConflictDoNothing();
    }
    await audit(tx, actor, {
      action: "inputs.extracted", entityType: "document", entityId: doc.id, loanId: doc.loanId,
      metadata: { periodEnd: fin.periodEnd, items: fin.items.map((i) => i.item) },
    });
  }

  if (doc.uploadRequestId) {
    await tx.update(uploadRequests).set({ status: "fulfilled" }).where(eq(uploadRequests.id, doc.uploadRequestId));
  }
}

function stripIds<T extends { id: string; createdAt: Date }>(row: T) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id, createdAt, ...rest } = row;
  return rest;
}
