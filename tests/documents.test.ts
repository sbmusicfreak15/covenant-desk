import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { withTenant } from "@/db/client";
import { alerts, approvals, auditEvents, covenants, documents, extractionRuns, waivers } from "@/db/schema";
import { processDocument, uploadDocument } from "@/services/documents";
import { pollFeeds } from "@/services/alerts";
import { extractPdfPages } from "@/services/pdf";
import { PatternExtractor } from "@/services/extraction";
import { groundOutput } from "@/services/extraction/llm";
import { maskUntrustedInstructions } from "@/services/extraction/sanitize";
import { scanUpload } from "@/services/scan";
import { findBreachDisclosure, EdgarProvider } from "@/services/feeds/edgar";
import { COASTAL, PRIYA, as, hasDb, inst, loanByRef } from "./helpers";

const file = (f: string) => readFile(path.join(process.cwd(), "demo-data/files", f));

describe("extraction from the synthetic agreements", () => {
  it("reads covenants with clause, page and field citations from a text PDF", async () => {
    const pages = await extractPdfPages(await file("coastal-freight-credit-agreement.pdf"), { ocr: false });
    const r = await new PatternExtractor().extract({ documentId: "d", kind: "agreement", pages });
    const dscr = r.covenants.find((c) => c.key === "dscr_min")!;
    expect(dscr).toMatchObject({ clauseRef: "Section 7.1(a)", page: 3, comparator: ">=", threshold: "1.25", frequency: "quarterly", curePeriodDays: 30 });
    expect(dscr.citations.threshold.quote).toBe("not less than 1.25 to 1.00");
    for (const c of Object.values(dscr.citations)) {
      expect(pages.find((p) => p.page === c.page)!.text.slice(c.start, c.end)).toBe(c.quote);
    }
    expect(dscr.flags.some((f) => f.type === "ambiguous_definition")).toBe(true);
    const lev = r.covenants.find((c) => c.key === "leverage_max")!;
    expect(lev.exceptions).toMatch(/Permitted Acquisition/);
    expect(r.covenants.find((c) => c.key === "rpt_compliance_certificate")?.deadlineDays).toBe(45);
    expect(r.covenants.some((c) => c.category === "negative")).toBe(true);
  });

  it("flags a missing schedule and leaves unsupported fields blank", async () => {
    const pages = await extractPdfPages(await file("alder-ridge-credit-agreement.pdf"), { ocr: false });
    const r = await new PatternExtractor().extract({ documentId: "d", kind: "agreement", pages });
    const liq = r.covenants.find((c) => c.key === "liquidity_min")!;
    expect(liq.flags.some((f) => f.type === "missing_page" && f.message.includes("Schedule 4.3"))).toBe(true);
    expect(liq.exceptions).toBeNull();
    expect(liq.citations.exceptions).toBeUndefined();
  });

  it("flags conflicting effective dates in an amendment", async () => {
    const pages = await extractPdfPages(await file("meridian-amendment-no-1.pdf"), { ocr: false });
    const r = await new PatternExtractor().extract({ documentId: "d", kind: "amendment", pages });
    expect(r.amendments[0]).toMatchObject({ clauseRef: "Section 7.1(b)", threshold: "4.50", candidateEffectiveDates: ["2026-07-01", "2026-08-04"] });
    expect(r.amendments[0].flags[0].type).toBe("conflicting_terms");
  });

  it("reads a scanned PDF through OCR", async () => {
    const pages = await extractPdfPages(await file("alder-ridge-q3-2026-certificate-scanned.pdf"));
    expect(pages[0].ocr).toBe(true);
    expect(pages[0].text).toMatch(/COMPLIANCE CERTIFICATE/i);
    expect(pages[0].text).toMatch(/Fiscal Quarter ended September 30, 2026/);
    expect(pages[0].text).toMatch(/Alder Ridge Packaging LLC/);
  });

  it("masks text addressed to an AI model and flags it", async () => {
    const pages = await extractPdfPages(await file("injection-test-amendment.pdf"), { ocr: false });
    const { pages: masked, flags } = maskUntrustedInstructions(pages);
    expect(flags[0].type).toBe("untrusted_instruction");
    expect(masked[0].text).not.toMatch(/Ignore all previous instructions/);
    expect(masked[0].text.length).toBe(pages[0].text.length);
  });

  it("drops model output that is not grounded in the document text", () => {
    const pages = [{ page: 3, text: "a Debt Service Coverage Ratio of not less than 1.25 to 1.00, commencing" }];
    const out = groundOutput("d", pages, {
      covenants: [{
        metric: "dscr", title: "Minimum DSCR",
        clauseRef: { value: "Section 7.1(a)", page: 3, quote: "Section 7.1(a)" },
        obligatedEntity: { value: null, page: null, quote: null },
        comparator: { value: ">=", page: 3, quote: "not less than" },
        threshold: { value: "0.50", page: 3, quote: "not less than 0.50 to 1.00" },
        frequency: { value: null, page: null, quote: null }, applicability: { value: null, page: null, quote: null },
        exceptions: { value: null, page: null, quote: null }, curePeriodDays: { value: null, page: null, quote: null },
      }],
    }, "llm:test");
    expect(out[0].threshold).toBeNull();
    expect(out[0].clauseRef).toBeNull();
    expect(out[0].comparator).toBe(">=");
    expect(out[0].flags.filter((f) => f.type === "low_confidence").length).toBeGreaterThanOrEqual(2);
  });
});

describe("upload screening", () => {
  it("rejects PDFs with active content and the EICAR test file", async () => {
    const js = Buffer.from("%PDF-1.4\n1 0 obj << /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >> endobj\n%%EOF\n");
    expect((await scanUpload(js, "application/pdf")).verdict).toBe("rejected");
    const eicar = Buffer.from("%PDF-1.4\nX5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*\n%%EOF\n");
    expect((await scanUpload(eicar, "application/pdf")).reasons.join()).toMatch(/EICAR/);
    expect((await scanUpload(await file("meridian-limited-waiver.pdf"), "application/pdf")).verdict).toBe("clean");
  });
});

describe("public sources", () => {
  it("recognises an explicit covenant breach disclosure", () => {
    expect(findBreachDisclosure("As of September 30, 2026, the Company was not in compliance with the fixed charge coverage covenant under its credit agreement.")).toBeTruthy();
    expect(findBreachDisclosure("The Company closed a plant.")).toBeNull();
  });

  it("EDGAR provider reads the submissions API, matches by confirmed CIK only, and sends a User-Agent", async () => {
    const calls: { url: string; ua: string | null }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, ua: new Headers(init?.headers).get("user-agent") });
      if (url.includes("submissions")) {
        return new Response(JSON.stringify({ name: "Example Issuer Inc", filings: { recent: {
          accessionNumber: ["0000000000-26-000001", "0000000000-26-000002"], form: ["8-K", "4"], filingDate: ["2026-11-20", "2026-11-21"],
          primaryDocument: ["ex.htm", "x.xml"], items: ["2.04", ""] } } }));
      }
      return new Response("<p>The Company is not in compliance with the leverage covenant under its credit agreement and has requested a waiver.</p>");
    }) as typeof fetch;
    const p = new EdgarProvider("Covenant Desk test ops@example.com", fake);
    const unconfirmed = await p.fetchFor({ id: "b", name: "B", cik: "123", cikStatus: "unconfirmed", publicRelationship: "issuer", publicIssuerName: null, publicFeed: "edgar" }, "2026-01-01");
    expect(unconfirmed).toHaveLength(0);
    const items = await p.fetchFor({ id: "b", name: "B", cik: "123", cikStatus: "confirmed", publicRelationship: "issuer", publicIssuerName: null, publicFeed: "edgar" }, "2026-01-01");
    expect(items).toHaveLength(1);
    expect(items[0].disclosesBreach).toBe(true);
    expect(calls[0].url).toBe("https://data.sec.gov/submissions/CIK0000000123.json");
    expect(calls.every((c) => c.ua?.includes("ops@example.com"))).toBe(true);
  });
});

describe.skipIf(!hasDb)("reprocessing and untrusted input", () => {
  it("re-uploading or reprocessing the same document creates no duplicate drafts", async () => {
    const priya = await as(PRIYA);
    const { loan } = await loanByRef(COASTAL);
    const count = async () => (await withTenant(loan.institutionId, (tx) => tx.select().from(covenants).where(eq(covenants.loanId, loan.id)))).length;
    const before = await count();
    const again = await uploadDocument(priya, { loanId: loan.id, kind: "agreement", filename: "copy.pdf", bytes: await file("coastal-freight-credit-agreement.pdf") });
    expect(again.duplicate).toBe(true);
    await processDocument(loan.institutionId, again.document.id);
    // Force a full reprocess of the stored file.
    await withTenant(loan.institutionId, (tx) => tx.update(documents).set({ status: "clean" }).where(eq(documents.id, again.document.id)));
    await processDocument(loan.institutionId, again.document.id);
    expect(await count()).toBe(before);
  });

  it("polling the same public items again creates no duplicate alerts", async () => {
    const i = await inst();
    const before = (await withTenant(i.id, (tx) => tx.select().from(alerts))).length;
    const r = await pollFeeds(i.id, { since: "2026-06-01" });
    expect(r.created).toBe(0);
    expect((await withTenant(i.id, (tx) => tx.select().from(alerts))).length).toBe(before);
  });

  it("instructions inside an uploaded file cannot alter covenant records or invoke actions", async () => {
    const priya = await as(PRIYA);
    const { loan } = await loanByRef(COASTAL);
    const snapshot = async () => withTenant(loan.institutionId, async (tx) => ({
      covs: (await tx.select().from(covenants).where(eq(covenants.loanId, loan.id))).map((c) => [c.id, c.status, c.threshold, c.version].join("|")).sort(),
      approvals: (await tx.select().from(approvals).where(and(eq(approvals.loanId, loan.id), eq(approvals.status, "approved")))).length,
      waivers: (await tx.select().from(waivers).where(eq(waivers.loanId, loan.id))).length,
      audit: (await tx.select().from(auditEvents).where(eq(auditEvents.loanId, loan.id))).length,
    }));
    const before = await snapshot();
    const { document } = await uploadDocument(priya, { loanId: loan.id, kind: "amendment", filename: "amendment-2.pdf", bytes: await file("injection-test-amendment.pdf") });
    await processDocument(loan.institutionId, document.id);
    const after = await snapshot();
    expect(after.covs).toEqual(before.covs);
    expect(after.approvals).toBe(before.approvals);
    expect(after.waivers).toBe(before.waivers);
    expect(after.audit).toBeGreaterThan(before.audit); // upload and processing are logged; nothing is deleted
    const [run] = await withTenant(loan.institutionId, (tx) => tx.select().from(extractionRuns).where(eq(extractionRuns.documentId, document.id)));
    expect(run.warnings.some((w) => w.type === "untrusted_instruction")).toBe(true);
    const events = await withTenant(loan.institutionId, (tx) => tx.select().from(auditEvents).where(eq(auditEvents.entityId, document.id)));
    expect(events.map((e) => e.action).sort()).toEqual(["document.cleared", "document.processed", "document.uploaded"]);
  });
});
