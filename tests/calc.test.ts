import { describe, expect, it } from "vitest";
import { STANDARD_MAPPINGS, calculate } from "@/domain/calc";
import { versionFor } from "@/services/testing";

const dscrValues = (over: Record<string, string | null> = {}) => {
  const base: Record<string, string | null> = {
    ebitda: "9200000", unfinanced_capex: "1250000", cash_taxes: "690000", scheduled_principal: "4000000", cash_interest: "2600000", ...over,
  };
  return Object.entries(base).map(([item, value], i) => ({ item, value, inputId: `in-${i}`, sourceDocumentId: "doc-q3", sourcePage: 1 }));
};

describe("covenant calculations", () => {
  it("1.10x DSCR against a 1.25x minimum is a potential breach with the formula, inputs and headroom recorded", () => {
    const r = calculate({ spec: STANDARD_MAPPINGS.dscr, comparator: ">=", threshold: "1.25", approachingBand: "0.10", values: dscrValues() });
    expect(r.status).toBe("potential_breach");
    expect(r.result).toBe("1.10000000");
    expect(r.headroom).toBe("-0.15000000");
    expect(r.headroomPct).toBe("-0.120000");
    expect(r.formula).toBe("(EBITDA - Unfinanced capex - Cash taxes) / (Scheduled principal + Cash interest)");
    expect(r.inputs).toHaveLength(5);
    expect(r.inputs.every((i) => i.sourceDocumentId === "doc-q3" && i.sourcePage === 1 && i.inputId)).toBe(true);
  });

  it("uses exact decimal arithmetic", () => {
    const r = calculate({
      spec: { kind: "sum", terms: [{ item: "a", sign: 1, label: "A" }, { item: "b", sign: 1, label: "B" }] },
      comparator: ">=", threshold: "0.3", approachingBand: "0", values: [{ item: "a", value: "0.1" }, { item: "b", value: "0.2" }],
    });
    expect(r.result).toBe("0.30000000");
    expect(r.status).toBe("compliant");
  });

  it("missing inputs produce Insufficient Evidence and name what is missing", () => {
    const r = calculate({ spec: STANDARD_MAPPINGS.dscr, comparator: ">=", threshold: "1.25", approachingBand: "0.10", values: dscrValues({ cash_interest: null }) });
    expect(r.status).toBe("insufficient_evidence");
    expect(r.result).toBeNull();
    expect(r.explanation).toContain("Cash interest");
  });

  it("an undefined calculation (zero denominator) is explicit, not a number", () => {
    const r = calculate({ spec: STANDARD_MAPPINGS.leverage, comparator: "<=", threshold: "3.50", approachingBand: "0.10", values: [{ item: "funded_debt", value: "100" }, { item: "ebitda", value: "0" }] });
    expect(r.status).toBe("insufficient_evidence");
    expect(r.explanation).toMatch(/undefined/i);
  });

  it("flags results within the approaching band and handles maximum covenants", () => {
    const lev = calculate({ spec: STANDARD_MAPPINGS.leverage, comparator: "<=", threshold: "4.50", approachingBand: "0.10", values: [{ item: "funded_debt", value: "22360000" }, { item: "ebitda", value: "5200000" }] });
    expect(lev.result).toBe("4.30000000");
    expect(lev.status).toBe("approaching");
    const under = calculate({ spec: STANDARD_MAPPINGS.leverage, comparator: "<=", threshold: "4.00", approachingBand: "0.10", values: [{ item: "funded_debt", value: "22360000" }, { item: "ebitda", value: "5200000" }] });
    expect(under.status).toBe("potential_breach");
  });

  it("is deterministic: same inputs, same hash and result", () => {
    const a = calculate({ spec: STANDARD_MAPPINGS.dscr, comparator: ">=", threshold: "1.25", approachingBand: "0.10", values: dscrValues() });
    const b = calculate({ spec: STANDARD_MAPPINGS.dscr, comparator: ">=", threshold: "1.25", approachingBand: "0.10", values: dscrValues() });
    expect(a.inputHash).toBe(b.inputHash);
    const c = calculate({ spec: STANDARD_MAPPINGS.dscr, comparator: ">=", threshold: "1.25", approachingBand: "0.10", values: dscrValues({ ebitda: "9200001" }) });
    expect(c.inputHash).not.toBe(a.inputHash);
  });
});

describe("covenant version selection", () => {
  const v = (version: number, from: string | null, to: string | null, status = "active") =>
    ({ id: `v${version}`, version, effectiveFrom: from, effectiveTo: to, status, approvedAt: new Date() }) as never;
  const versions = [v(1, "2025-01-20", "2026-06-30", "superseded"), v(2, "2026-07-01", null)];
  it("applies the amended terms only from their effective date", () => {
    expect((versionFor(versions, "2026-06-30") as { id: string }).id).toBe("v1");
    expect((versionFor(versions, "2026-09-30") as { id: string }).id).toBe("v2");
  });
});
