import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { withTenant, type Tx } from "@/db/client";
import {
  breachRecords, covenantTests, covenants, financialInputs, inputMappings, loans, reportingObligations, waivers, type TestStatus,
} from "@/db/schema";
import { assertLoanAccess, assertPerm, type Ctx } from "@/auth/context";
import { CALC_VERSION, calculate } from "@/domain/calc";
import { addDays, parseLongDate, quarterEndsBetween } from "@/domain/periods";
import { audit, type Actor } from "./audit";
import { asOfDate, refreshReportingObligations } from "./reporting";

type Runner = { system: false; ctx: Ctx } | { system: true; institutionId: string };

export const STATUS_LABELS: Record<TestStatus | "reporting_overdue" | "not_tested", string> = {
  compliant: "Compliant",
  approaching: "Approaching Threshold",
  potential_breach: "Potential Breach",
  insufficient_evidence: "Insufficient Evidence",
  waived: "Waived",
  resolved: "Resolved",
  reporting_overdue: "Reporting Overdue",
  not_tested: "Not yet tested",
};

const SEVERITY: Record<string, number> = {
  potential_breach: 6, reporting_overdue: 5, insufficient_evidence: 4, approaching: 3, waived: 2, resolved: 1, compliant: 0, not_tested: -1,
};
export function worstStatus(statuses: string[]): string {
  return statuses.reduce((w, s) => (SEVERITY[s] > SEVERITY[w] ? s : w), "not_tested");
}

type Cov = typeof covenants.$inferSelect;

/** The covenant version that governed a given test date. */
export function versionFor(versions: Cov[], period: string): Cov | undefined {
  return versions
    .filter((v) => (v.status === "active" || v.status === "superseded") && v.approvedAt)
    .filter((v) => (!v.effectiveFrom || v.effectiveFrom <= period) && (!v.effectiveTo || v.effectiveTo >= period))
    .sort((a, b) => b.version - a.version)[0];
}

function firstTestDate(c: Cov): string | null {
  const m = c.applicability?.match(/ending ([A-Z][a-z]+ \d{1,2}, \d{4})/);
  return m ? parseLongDate(m[1]) : null;
}

/**
 * Runs every financial covenant test for each quarter in the monitoring window. Results are
 * written with a hash of the exact inputs; re-running with the same evidence reproduces the
 * same row instead of adding a new one. Earlier results stay stored and reproducible.
 */
export async function runTestsInTx(tx: Tx, runner: Runner, loanId: string, asOf = asOfDate()) {
  const [loan] = await tx.select().from(loans).where(eq(loans.id, loanId));
  if (!loan) return [];
  const all = await tx.select().from(covenants).where(and(eq(covenants.loanId, loanId), eq(covenants.category, "financial")));
  const keys = [...new Set(all.filter((c) => c.status === "active" || c.status === "superseded").map((c) => c.key))];
  const inputs = await tx.select().from(financialInputs).where(and(eq(financialInputs.loanId, loanId), eq(financialInputs.status, "validated")));
  const mappings = await tx.select().from(inputMappings).where(and(eq(inputMappings.loanId, loanId), eq(inputMappings.status, "active")));
  const ws = await tx.select().from(waivers).where(and(eq(waivers.loanId, loanId), eq(waivers.status, "active")));
  const periods = quarterEndsBetween(addDays(loan.monitoringStart, -60), asOf);
  const actor: Actor = runner.system ? { system: true, institutionId: runner.institutionId, label: "Covenant testing" } : runner.ctx;
  const results: (typeof covenantTests.$inferSelect)[] = [];

  for (const key of keys) {
    const versions = all.filter((c) => c.key === key);
    for (const period of periods) {
      const cov = versionFor(versions, period);
      if (!cov || !cov.metric || !cov.comparator) continue;
      const start = firstTestDate(cov);
      if (start && period < start) continue;
      const periodInputs = inputs.filter((i) => i.periodEnd === period);
      // Not yet testable: nothing received and the reporting deadline has not passed.
      if (!periodInputs.length && asOf <= addDays(period, 45)) continue;
      const mapping = mappings.find((m) => m.metric === cov.metric);
      let calc;
      if (!mapping) {
        calc = {
          status: "insufficient_evidence" as const, formula: "No approved input mapping", inputs: [], result: null, headroom: null,
          headroomPct: null, explanation: "Approve an input mapping for this covenant before testing", inputHash: `no-mapping:${period}`,
        };
      } else {
        calc = calculate({
          spec: mapping.spec, comparator: cov.comparator, threshold: cov.threshold ?? "", approachingBand: cov.approachingBand,
          values: periodInputs.map((i) => ({ item: i.lineItem, value: i.value, inputId: i.id, sourceDocumentId: i.sourceDocumentId, sourcePage: i.sourcePage })),
        });
      }
      const waiver = ws.find((w) => w.covenantKey === key && w.waivedPeriods.includes(period) && (!w.expiresOn || period <= w.expiresOn));
      let status: TestStatus = calc.status;
      if (waiver && (calc.status === "potential_breach" || calc.status === "approaching")) status = "waived";
      const [resolvedBreach] = await tx.select().from(breachRecords).where(and(
        eq(breachRecords.loanId, loanId), eq(breachRecords.covenantKey, key), eq(breachRecords.periodEnd, period),
        inArray(breachRecords.status, ["cured", "resolved"]),
      ));
      if (resolvedBreach && calc.status === "potential_breach") status = "resolved";

      const inputHash = `${calc.inputHash}:${cov.id}:${waiver?.id ?? "-"}:${mapping?.id ?? "-"}`;
      await tx.update(covenantTests).set({ isCurrent: false })
        .where(and(eq(covenantTests.loanId, loanId), eq(covenantTests.covenantKey, key), eq(covenantTests.periodEnd, period), ne(covenantTests.inputHash, inputHash)));
      const [row] = await tx.insert(covenantTests).values({
        institutionId: loan.institutionId, loanId, covenantId: cov.id, covenantKey: key, periodEnd: period, status, rawStatus: calc.status,
        formula: calc.formula, inputs: calc.inputs, threshold: cov.threshold, comparator: cov.comparator, result: calc.result,
        headroom: calc.headroom, headroomPct: calc.headroomPct, waiverId: waiver?.id ?? null, mappingId: mapping?.id ?? null,
        explanation: waiver && status === "waived" ? `${calc.explanation}. Waived by an approved waiver for this period.` : calc.explanation,
        inputHash, calcVersion: CALC_VERSION, computedBy: runner.system ? null : runner.ctx.userId, isCurrent: true,
      }).onConflictDoUpdate({
        target: [covenantTests.covenantId, covenantTests.periodEnd, covenantTests.inputHash, covenantTests.calcVersion],
        set: { isCurrent: true, status },
      }).returning();
      results.push(row);
    }
  }
  await refreshReportingObligations(tx, loanId, asOf);
  await audit(tx, actor, {
    action: "tests.run", entityType: "loan", entityId: loanId, loanId,
    metadata: { asOf, results: results.length, breaches: results.filter((r) => r.status === "potential_breach").length },
  });
  return results;
}

export async function runTests(ctx: Ctx, loanId: string, asOf?: string) {
  assertPerm(ctx, "test.run");
  return withTenant(ctx.institutionId, async (tx) => {
    await assertLoanAccess(tx, ctx, loanId, "test.run");
    return runTestsInTx(tx, { system: false, ctx }, loanId, asOf);
  });
}

/** Reproduce a stored result from its recorded inputs, mapping and covenant version. */
export async function reproduceTest(ctx: Ctx, testId: string) {
  return withTenant(ctx.institutionId, async (tx) => {
    const [t] = await tx.select().from(covenantTests).where(eq(covenantTests.id, testId));
    if (!t) return null;
    await assertLoanAccess(tx, ctx, t.loanId);
    const [cov] = await tx.select().from(covenants).where(eq(covenants.id, t.covenantId));
    const [mapping] = t.mappingId ? await tx.select().from(inputMappings).where(eq(inputMappings.id, t.mappingId)) : [];
    if (!cov || !mapping || !cov.comparator) return { stored: t, reproduced: null, matches: false };
    const again = calculate({
      spec: mapping.spec, comparator: cov.comparator, threshold: cov.threshold ?? "", approachingBand: cov.approachingBand,
      values: t.inputs.map((i) => ({ item: i.item, value: i.value, inputId: i.inputId, sourceDocumentId: i.sourceDocumentId, sourcePage: i.sourcePage })),
    });
    return { stored: t, reproduced: again, matches: again.result === t.result && again.status === t.rawStatus };
  });
}

/** Current results and reporting status per loan, for the portfolio and the workspace. */
export async function loanStatusSummary(tx: Tx, loanIds: string[]) {
  if (!loanIds.length) return new Map<string, { status: string; latest: typeof covenantTests.$inferSelect[]; overdue: number; nextDue: string | null }>();
  const tests = await tx.select().from(covenantTests)
    .where(and(inArray(covenantTests.loanId, loanIds), eq(covenantTests.isCurrent, true)))
    .orderBy(desc(covenantTests.periodEnd));
  const obligations = await tx.select().from(reportingObligations).where(inArray(reportingObligations.loanId, loanIds));
  const out = new Map<string, { status: string; latest: typeof covenantTests.$inferSelect[]; overdue: number; nextDue: string | null }>();
  for (const id of loanIds) {
    const lt = tests.filter((t) => t.loanId === id);
    const latestPeriod = lt[0]?.periodEnd;
    const latest = lt.filter((t) => t.periodEnd === latestPeriod);
    const obs = obligations.filter((o) => o.loanId === id);
    const overdue = obs.filter((o) => o.status === "overdue").length;
    const nextDue = obs.filter((o) => o.status === "pending" || o.status === "overdue").map((o) => o.dueDate).sort()[0] ?? null;
    const statuses = latest.map((t) => t.status as string);
    if (overdue) statuses.push("reporting_overdue");
    out.set(id, { status: worstStatus(statuses), latest, overdue, nextDue });
  }
  return out;
}
