import Decimal from "decimal.js";
import { createHash } from "node:crypto";
import type { MappingSpec, MappingTerm, TestInput, TestStatus } from "@/db/schema";

/** Calculation engine version. Stored with every result so old results stay explainable. */
export const CALC_VERSION = "calc-1.0";

// Deterministic decimal context, independent of any global configuration.
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });
const RESULT_DP = 8;

export type CalcInputValue = {
  item: string;
  value: string | null; // decimal string, null when missing
  inputId?: string | null;
  sourceDocumentId?: string | null;
  sourcePage?: number | null;
};

export type CalcRequest = {
  spec: MappingSpec;
  comparator: ">=" | "<=";
  threshold: string;
  approachingBand: string; // e.g. "0.10" = within 10% of the threshold
  values: CalcInputValue[];
};

export type CalcResult = {
  status: Exclude<TestStatus, "waived" | "resolved">;
  formula: string;
  inputs: TestInput[];
  result: string | null;
  headroom: string | null;
  headroomPct: string | null;
  explanation: string;
  inputHash: string;
};

function termLabel(t: MappingTerm, first: boolean) {
  if (first) return t.sign === -1 ? `- ${t.label}` : t.label;
  return `${t.sign === -1 ? "-" : "+"} ${t.label}`;
}

export function formulaText(spec: MappingSpec): string {
  const side = (terms: MappingTerm[]) => terms.map((t, i) => termLabel(t, i === 0)).join(" ");
  if (spec.kind === "ratio") return `(${side(spec.numerator)}) / (${side(spec.denominator)})`;
  return side(spec.terms);
}

function specItems(spec: MappingSpec): MappingTerm[] {
  return spec.kind === "ratio" ? [...spec.numerator, ...spec.denominator] : spec.terms;
}

function parseDecimal(v: string | null): Decimal | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  return new D(s);
}

function sumTerms(terms: MappingTerm[], byItem: Map<string, Decimal>): Decimal {
  return terms.reduce((acc, t) => acc.plus(byItem.get(t.item)!.times(t.sign)), new D(0));
}

export function hashInputs(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Pure covenant calculation. No I/O, no floating point. */
export function calculate(req: CalcRequest): CalcResult {
  const formula = formulaText(req.spec);
  const terms = specItems(req.spec);
  const valueMap = new Map(req.values.map((v) => [v.item, v]));

  const inputs: TestInput[] = terms.map((t) => {
    const v = valueMap.get(t.item);
    const parsed = parseDecimal(v?.value ?? null);
    return {
      name: t.label,
      item: t.item,
      sign: t.sign,
      value: parsed ? parsed.toFixed() : null,
      inputId: v?.inputId ?? null,
      sourceDocumentId: v?.sourceDocumentId ?? null,
      sourcePage: v?.sourcePage ?? null,
      missingReason: parsed ? undefined : v?.value == null ? "No validated input for this period" : "Value is not a number",
    };
  });

  const threshold = parseDecimal(req.threshold);
  const inputHash = hashInputs({
    v: CALC_VERSION, formula, comparator: req.comparator, threshold: req.threshold, band: req.approachingBand,
    inputs: inputs.map((i) => [i.item, i.value, i.inputId]),
  });
  const base = { formula, inputs, inputHash };

  const missing = inputs.filter((i) => i.value === null);
  if (missing.length > 0 || !threshold) {
    return {
      ...base, status: "insufficient_evidence", result: null, headroom: null, headroomPct: null,
      explanation: !threshold
        ? "No approved threshold for this covenant"
        : `Missing ${missing.map((m) => m.name).join(", ")}`,
    };
  }

  const byItem = new Map(inputs.map((i) => [i.item, new D(i.value!)]));
  let result: Decimal;
  if (req.spec.kind === "ratio") {
    const num = sumTerms(req.spec.numerator, byItem);
    const den = sumTerms(req.spec.denominator, byItem);
    if (den.isZero()) {
      return {
        ...base, status: "insufficient_evidence", result: null, headroom: null, headroomPct: null,
        explanation: "Calculation undefined: the denominator is zero",
      };
    }
    if (den.isNegative()) {
      return {
        ...base, status: "insufficient_evidence", result: null, headroom: null, headroomPct: null,
        explanation: "Calculation undefined: the denominator is negative",
      };
    }
    result = num.dividedBy(den);
  } else {
    result = sumTerms(req.spec.terms, byItem);
  }

  result = result.toDecimalPlaces(RESULT_DP, Decimal.ROUND_HALF_EVEN);
  // Positive headroom means the covenant is met.
  const headroom = req.comparator === ">=" ? result.minus(threshold) : threshold.minus(result);
  const headroomPct = threshold.isZero() ? null : headroom.dividedBy(threshold.abs());
  const band = parseDecimal(req.approachingBand) ?? new D("0.10");

  let status: CalcResult["status"];
  if (headroom.isNegative()) status = "potential_breach";
  else if (headroomPct !== null && headroomPct.lessThan(band)) status = "approaching";
  else status = "compliant";

  const cmpWord = req.comparator === ">=" ? "minimum" : "maximum";
  const explanation =
    status === "potential_breach"
      ? `Result ${result.toFixed(2)} is outside the ${cmpWord} of ${threshold.toFixed(2)}`
      : status === "approaching"
        ? `Result ${result.toFixed(2)} is within ${band.times(100).toFixed(0)}% of the ${cmpWord} of ${threshold.toFixed(2)}`
        : `Result ${result.toFixed(2)} meets the ${cmpWord} of ${threshold.toFixed(2)}`;

  return {
    ...base,
    status,
    result: result.toFixed(RESULT_DP),
    headroom: headroom.toDecimalPlaces(RESULT_DP).toFixed(RESULT_DP),
    headroomPct: headroomPct ? headroomPct.toDecimalPlaces(6).toFixed(6) : null,
    explanation,
  };
}

/** Default input mappings, used as a starting proposal when an agreement's definitions
 * match the standard pattern. Analysts approve or edit them per loan. */
export const STANDARD_MAPPINGS: Record<"dscr" | "leverage" | "liquidity", MappingSpec> = {
  dscr: {
    kind: "ratio",
    numerator: [
      { item: "ebitda", sign: 1, label: "EBITDA" },
      { item: "unfinanced_capex", sign: -1, label: "Unfinanced capex" },
      { item: "cash_taxes", sign: -1, label: "Cash taxes" },
    ],
    denominator: [
      { item: "scheduled_principal", sign: 1, label: "Scheduled principal" },
      { item: "cash_interest", sign: 1, label: "Cash interest" },
    ],
  },
  leverage: {
    kind: "ratio",
    numerator: [{ item: "funded_debt", sign: 1, label: "Funded debt" }],
    denominator: [{ item: "ebitda", sign: 1, label: "EBITDA" }],
  },
  liquidity: {
    kind: "sum",
    terms: [
      { item: "unrestricted_cash", sign: 1, label: "Unrestricted cash" },
      { item: "revolver_availability", sign: 1, label: "Revolver availability" },
    ],
  },
};

export const LINE_ITEMS: Record<string, string> = {
  ebitda: "EBITDA (TTM)",
  unfinanced_capex: "Unfinanced capital expenditures",
  cash_taxes: "Cash taxes paid",
  scheduled_principal: "Scheduled principal payments",
  cash_interest: "Cash interest expense",
  funded_debt: "Total funded debt",
  unrestricted_cash: "Unrestricted cash",
  revolver_availability: "Revolver availability",
  permitted_investments: "Permitted investments",
};
