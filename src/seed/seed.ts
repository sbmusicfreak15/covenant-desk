import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { systemDb, withTenant } from "@/db/client";
import {
  approvals, borrowers, covenantTests, covenants, financialInputs, institutions, inputMappings, loanAssignments, loans, portfolioAccess, portfolios,
  uploadRequests, users, waivers, type DocKind, type Role,
} from "@/db/schema";
import { makeCtx, type Ctx } from "@/auth/context";
import { uploadDocument, processDocument } from "@/services/documents";
import {
  approveMapping, decideApproval, editCovenantDraft, openBlockingFlags, resolveFlag, submitCovenant, submitWaiver,
} from "@/services/covenants";
import { validateInput } from "@/services/financials";
import { runTests } from "@/services/testing";
import { proposeBreach } from "@/services/breaches";
import { pollFeeds } from "@/services/alerts";

const FILES = path.join(process.cwd(), "demo-data/files");
export const DEMO_SLUG = "harbor-pine-demo";
export const OTHER_SLUG = "ridgeline-demo";
/** Bump when the synthetic data changes; demo-only databases are rebuilt on the next deploy. */
export const SEED_VERSION = "3";

type Person = { email: string; name: string; role: Role; grants?: string[]; borrower?: string };

const HARBOR_PEOPLE: Person[] = [
  { email: "priya.raman@harborpine.example", name: "Priya Raman", role: "credit_analyst" },
  { email: "marcus.webb@harborpine.example", name: "Marcus Webb", role: "credit_analyst" },
  { email: "dana.okafor@harborpine.example", name: "Dana Okafor", role: "credit_approver", grants: ["default.determine"] },
  { email: "lena.fischer@harborpine.example", name: "Lena Fischer", role: "institution_admin" },
  { email: "tom.alvarez@harborpine.example", name: "Tom Alvarez", role: "auditor", grants: ["audit.export"] },
  { email: "grace.lin@coastalfreight.example", name: "Grace Lin", role: "borrower_contributor", borrower: "Coastal Freight Holdings, Inc." },
];

const RIDGELINE_PEOPLE: Person[] = [
  { email: "sam.ortiz@ridgeline.example", name: "Sam Ortiz", role: "credit_analyst" },
  { email: "rita.chen@ridgeline.example", name: "Rita Chen", role: "credit_approver" },
];

async function ctxFor(institutionId: string, email: string): Promise<Ctx> {
  const [u] = await systemDb().select().from(users).where(and(eq(users.institutionId, institutionId), eq(users.email, email)));
  return makeCtx(u, true);
}

async function upload(ctx: Ctx, loanId: string, file: string, kind: DocKind, title: string) {
  const bytes = await readFile(path.join(FILES, file));
  const { document } = await uploadDocument(ctx, { loanId, kind, title, filename: file, bytes });
  await processDocument(ctx.institutionId, document.id);
  return document;
}

/** Analyst clears flags with a note and submits every draft on the loan, except keys listed in `hold`. */
async function reviewDrafts(analyst: Ctx, loanId: string, opts: { hold?: string[]; edits?: Record<string, Record<string, string>> } = {}) {
  const drafts = await withTenant(analyst.institutionId, (tx) =>
    tx.select().from(covenants).where(and(eq(covenants.loanId, loanId), eq(covenants.status, "draft"))));
  for (const c of drafts) {
    if (opts.edits?.[c.key]) await editCovenantDraft(analyst, c.id, opts.edits[c.key], "Confirmed against the signed agreement");
    for (const [i, f] of c.flags.entries()) {
      if (!f.resolved && openBlockingFlags([f]).length) {
        const note =
          f.type === "missing_page" ? "Schedule 4.3 requested from the borrower; Liquidity tested without Permitted Investments until received" :
          f.type === "ambiguous_definition" ? "Lender-approved add-backs: none approved to date, so EBITDA is taken as reported" :
          f.type === "conflicting_terms" ? "Effective date confirmed as July 1, 2026 with the lender's counsel; August 4 is the execution date" :
          "Reviewed against the source";
        await resolveFlag(analyst, "covenant", c.id, i, note);
      }
    }
    if (!opts.hold?.includes(c.key)) await submitCovenant(analyst, c.id, "Reviewed against the source document");
  }
}

async function approveAll(approver: Ctx, loanId: string, except: string[] = []) {
  const pend = await withTenant(approver.institutionId, (tx) =>
    tx.select().from(approvals).where(and(eq(approvals.loanId, loanId), eq(approvals.status, "pending"))));
  for (const a of pend) {
    if (except.includes(a.entityId)) continue;
    await decideApproval(approver, a.id, "approved", "Checked against the source");
  }
}

async function approveMappings(analyst: Ctx, loanId: string) {
  const maps = await withTenant(analyst.institutionId, (tx) =>
    tx.select().from(inputMappings).where(and(eq(inputMappings.loanId, loanId), eq(inputMappings.status, "draft"))));
  for (const m of maps) await approveMapping(analyst, m.id);
}

async function validateAll(validator: Ctx, loanId: string) {
  const pend = await withTenant(validator.institutionId, (tx) =>
    tx.select().from(financialInputs).where(and(eq(financialInputs.loanId, loanId), eq(financialInputs.status, "pending"))));
  for (const i of pend) await validateInput(validator, i.id);
}

async function createPeople(institutionId: string, people: Person[], borrowerIds: Map<string, string>) {
  await withTenant(institutionId, async (tx) => {
    for (const p of people) {
      await tx.insert(users).values({
        institutionId, email: p.email, name: p.name, role: p.role, grants: p.grants ?? [],
        borrowerId: p.borrower ? borrowerIds.get(p.borrower) ?? null : null,
      }).onConflictDoNothing();
    }
  });
}

export async function seedDemo(opts: { log?: (m: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const db = systemDb();
  const [existing] = await db.select().from(institutions).where(eq(institutions.slug, DEMO_SLUG));
  if (existing) {
    log("Demo data already present");
    return { institutionId: existing.id, created: false };
  }

  const [harbor] = await db.insert(institutions).values({
    slug: DEMO_SLUG, name: "Harbor & Pine Community Bank (demo)", isDemo: true,
    settings: { aiProvider: "none", aiApproved: false, mfaRequired: true, retentionYears: 7, dataResidency: "United States", aiMaxCharsPerCall: 24000, seedVersion: SEED_VERSION },
  }).returning();
  const [ridge] = await db.insert(institutions).values({
    slug: OTHER_SLUG, name: "Ridgeline Credit Partners (demo)", isDemo: true, settings: { aiProvider: "none", retentionYears: 7 },
  }).returning();
  const H = harbor.id;

  // ---- Harbor & Pine: portfolio, borrowers, loans ----
  const ids = await withTenant(H, async (tx) => {
    const [port] = await tx.insert(portfolios).values({ institutionId: H, name: "Commercial & Industrial" }).returning();
    const [alder] = await tx.insert(borrowers).values({
      institutionId: H, name: "Alder Ridge Packaging LLC", cik: "0009990001", cikStatus: "confirmed", publicRelationship: "subsidiary",
      publicIssuerName: "Alder Industrial Group, Inc.", publicFeed: "sample",
    }).returning();
    const [coastal] = await tx.insert(borrowers).values({ institutionId: H, name: "Coastal Freight Holdings, Inc." }).returning();
    const [meridian] = await tx.insert(borrowers).values({ institutionId: H, name: "Meridian Health Clinics LP" }).returning();
    return { port: port.id, alder: alder.id, coastal: coastal.id, meridian: meridian.id };
  });
  await createPeople(H, HARBOR_PEOPLE, new Map([["Coastal Freight Holdings, Inc.", ids.coastal]]));
  const priya = await ctxFor(H, "priya.raman@harborpine.example");
  const marcus = await ctxFor(H, "marcus.webb@harborpine.example");
  const dana = await ctxFor(H, "dana.okafor@harborpine.example");
  const tom = await ctxFor(H, "tom.alvarez@harborpine.example");

  const loanIds = await withTenant(H, async (tx) => {
    const mk = async (ref: string, borrowerId: string, facility: string, commitment: string, analyst: string, start: string) => {
      const [l] = await tx.insert(loans).values({
        institutionId: H, portfolioId: ids.port, borrowerId, reference: ref, facility, commitment, primaryAnalystId: analyst, monitoringStart: start,
      }).returning();
      for (const u of [priya.userId, marcus.userId, dana.userId]) {
        await tx.insert(loanAssignments).values({ institutionId: H, loanId: l.id, userId: u });
      }
      return l.id;
    };
    const alder = await mk("HP-2024-0117", ids.alder, "Term loan and revolver", "18500000", priya.userId, "2026-06-01");
    const coastal = await mk("HP-2023-0342", ids.coastal, "Term loan and revolver", "32000000", priya.userId, "2026-06-01");
    const meridian = await mk("HP-2025-0058", ids.meridian, "Term loan and revolver", "24750000", marcus.userId, "2026-05-01");
    await tx.insert(portfolioAccess).values({ institutionId: H, portfolioId: ids.port, userId: tom.userId });
    return { alder, coastal, meridian };
  });
  log("Created institution, people and loans");

  // ---- Agreements: upload, extract, review, independent approval ----
  await upload(priya, loanIds.alder, "alder-ridge-credit-agreement.pdf", "agreement", "Credit Agreement (March 15, 2024)");
  await upload(priya, loanIds.coastal, "coastal-freight-credit-agreement.pdf", "agreement", "Credit Agreement (September 1, 2023)");
  await upload(marcus, loanIds.meridian, "meridian-credit-agreement.pdf", "agreement", "Credit Agreement (January 20, 2025)");
  await reviewDrafts(priya, loanIds.alder, { hold: ["aff_6_9"] });
  await reviewDrafts(priya, loanIds.coastal);
  await reviewDrafts(marcus, loanIds.meridian);
  await approveAll(dana, loanIds.alder);
  await approveAll(dana, loanIds.coastal);
  await approveAll(dana, loanIds.meridian);
  // Alder's environmental covenant: submitted, awaiting the approver (left for the demo).
  const [env] = await withTenant(H, (tx) => tx.select().from(covenants).where(and(eq(covenants.loanId, loanIds.alder), eq(covenants.key, "aff_6_9"))));
  if (env) await submitCovenant(priya, env.id, "Ten business day notice period confirmed");
  log("Agreements extracted and approved");

  // ---- Input mappings (analyst-approved) ----
  await approveMappings(marcus, loanIds.alder);
  await approveMappings(marcus, loanIds.coastal);
  await approveMappings(priya, loanIds.meridian);

  // ---- Reporting packages: extracted inputs validated by a second analyst ----
  await upload(priya, loanIds.alder, "alder-ridge-q2-2026-package.pdf", "reporting_package", "Q2 2026 reporting package");
  await upload(priya, loanIds.alder, "alder-ridge-q3-2026-package.pdf", "reporting_package", "Q3 2026 reporting package");
  await upload(priya, loanIds.coastal, "coastal-freight-q2-2026-package.pdf", "reporting_package", "Q2 2026 reporting package");
  await upload(priya, loanIds.coastal, "coastal-freight-q3-2026-financials.pdf", "financial_statements", "Q3 2026 financial statements");
  await upload(marcus, loanIds.meridian, "meridian-q1-2026-package.pdf", "reporting_package", "Q1 2026 reporting package");
  await upload(marcus, loanIds.meridian, "meridian-q2-2026-package.pdf", "reporting_package", "Q2 2026 reporting package");
  await upload(marcus, loanIds.meridian, "meridian-q3-2026-package.pdf", "reporting_package", "Q3 2026 reporting package");
  await validateAll(marcus, loanIds.alder);
  await validateAll(marcus, loanIds.coastal);
  await validateAll(priya, loanIds.meridian);
  log("Financial inputs extracted and validated");

  // First test run, under the original terms.
  for (const id of Object.values(loanIds)) await runTests(priya, id);

  // ---- Meridian: Amendment No. 1 and a time-limited waiver ----
  await upload(marcus, loanIds.meridian, "meridian-amendment-no-1.pdf", "amendment", "Amendment No. 1");
  await reviewDrafts(marcus, loanIds.meridian, { edits: { leverage_max: { effectiveFrom: "2026-07-01" } } });
  await approveAll(dana, loanIds.meridian);
  await upload(marcus, loanIds.meridian, "meridian-limited-waiver.pdf", "waiver", "Limited Waiver (Q2 2026 liquidity)");
  const ws = await withTenant(H, (tx) => tx.select().from(waivers).where(and(eq(waivers.loanId, loanIds.meridian), eq(waivers.status, "draft"))));
  for (const w of ws) await submitWaiver(marcus, w.id, {}, "Signed limited waiver received");
  await approveAll(dana, loanIds.meridian);
  log("Amendment and waiver recorded");

  for (const id of Object.values(loanIds)) await runTests(priya, id);

  // ---- Coastal: potential breach proposed for confirmation; certificate requested ----
  const breaches = await withTenant(H, (tx) => tx.select().from(covenantTests).where(and(
    eq(covenantTests.loanId, loanIds.coastal), eq(covenantTests.status, "potential_breach"), eq(covenantTests.isCurrent, true),
  )));
  for (const t of breaches) await proposeBreach(priya, t.id, "DSCR below the 1.25x minimum on Q3 2026 statements; certificate still outstanding");
  await withTenant(H, (tx) => tx.insert(uploadRequests).values({
    institutionId: H, loanId: loanIds.coastal, borrowerId: ids.coastal, docKind: "compliance_certificate", periodEnd: "2026-09-30",
    dueDate: "2026-11-14", note: "Q3 2026 Compliance Certificate under Section 6.2", createdBy: priya.userId,
  }));

  // ---- Public sources ----
  await pollFeeds(H, { since: "2026-06-01" });
  log("Alerts ingested");

  // ---- Second institution, used to demonstrate isolation ----
  const R = ridge.id;
  const kestrelBorrower = await withTenant(R, async (tx) => {
    const [b] = await tx.insert(borrowers).values({ institutionId: R, name: "Kestrel Marine Supply Co." }).returning();
    return b.id;
  });
  await createPeople(R, RIDGELINE_PEOPLE, new Map());
  const sam = await ctxFor(R, "sam.ortiz@ridgeline.example");
  const rita = await ctxFor(R, "rita.chen@ridgeline.example");
  const kestrel = await withTenant(R, async (tx) => {
    const [port] = await tx.insert(portfolios).values({ institutionId: R, name: "Middle market" }).returning();
    const [l] = await tx.insert(loans).values({
      institutionId: R, portfolioId: port.id, borrowerId: kestrelBorrower, reference: "RC-2025-0009", facility: "Term loan",
      commitment: "9000000", primaryAnalystId: sam.userId, monitoringStart: "2026-06-01",
    }).returning();
    await tx.insert(loanAssignments).values([{ institutionId: R, loanId: l.id, userId: sam.userId }, { institutionId: R, loanId: l.id, userId: rita.userId }]);
    return l.id;
  });
  await upload(sam, kestrel, "kestrel-credit-agreement.pdf", "agreement", "Credit Agreement (May 2, 2025)");
  await reviewDrafts(sam, kestrel);
  await approveAll(rita, kestrel);
  log("Second institution created");

  return { institutionId: H, otherInstitutionId: R, loanIds, kestrelLoanId: kestrel, created: true };
}
