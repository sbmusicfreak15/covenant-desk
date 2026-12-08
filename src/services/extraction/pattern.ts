import type { Citation, Definition, Flag, Metric } from "@/db/schema";
import { parseLongDate } from "@/domain/periods";
import { maskUntrustedInstructions } from "./sanitize";
import type {
  ExtractedAmendment, ExtractedCovenant, ExtractedFinancials, ExtractedWaiver, ExtractionResult, Extractor, PageText,
} from "./types";

/**
 * Deterministic clause extractor for agreements drafted in common US middle-market form
 * ("Section 7.1 ... (a) Minimum Debt Service Coverage Ratio ... not less than 1.25 to 1.00").
 * Every value it returns is tied to the exact text it came from; anything it cannot find is
 * left blank. It is the default extractor and needs no AI provider.
 */
const DATE = "([A-Z][a-z]+ \\d{1,2}, \\d{4})";
const NUMBER_WORDS = "[a-z][a-z\\- ]*";

type Doc = { documentId: string; pages: PageText[] };

function cite(doc: Doc, page: number, start: number, end: number): Citation {
  const p = doc.pages.find((x) => x.page === page)!;
  return { documentId: doc.documentId, page, start, end, quote: p.text.slice(start, end) };
}

function* matchAll(doc: Doc, re: RegExp) {
  for (const p of doc.pages) {
    const r = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    let m: RegExpExecArray | null;
    while ((m = r.exec(p.text))) {
      yield { page: p.page, m, index: m.index, text: p.text };
      if (m[0].length === 0) r.lastIndex++;
    }
  }
}

/** Offset of capture group `g` inside match m (first occurrence after the match start). */
function groupOffset(m: RegExpExecArray, g: number): number {
  const sub = m[g];
  const rel = m[0].indexOf(sub, g > 1 && m[g - 1] ? m[0].indexOf(m[g - 1]) + m[g - 1].length : 0);
  return m.index + (rel >= 0 ? rel : m[0].indexOf(sub));
}

function precedingSection(text: string, index: number): string | null {
  const before = text.slice(0, index);
  const all = [...before.matchAll(/Section (\d+\.\d+)/g)];
  return all.length ? all[all.length - 1][1] : null;
}

function findSectionAcrossPages(doc: Doc, page: number, index: number): string | null {
  const p = doc.pages.find((x) => x.page === page)!;
  const s = precedingSection(p.text, index);
  if (s) return s;
  for (let i = doc.pages.findIndex((x) => x.page === page) - 1; i >= 0; i--) {
    const s2 = precedingSection(doc.pages[i].text, doc.pages[i].text.length);
    if (s2) return s2;
  }
  return null;
}

function parseDefinitions(doc: Doc): Definition[] {
  const defs: Definition[] = [];
  const re = /"([A-Z][A-Za-z ]+)" means,? (.+?)(?=\s"[A-Z][A-Za-z ]+" means\b|\sArticle \d|\sSYNTHETIC DOCUMENT|\sPage \d+ of \d+|$)/g;
  for (const { page, m } of matchAll(doc, re)) {
    defs.push({ term: m[1], text: m[0], citation: cite(doc, page, m.index, m.index + m[0].length) });
  }
  return defs;
}

const AMBIGUOUS = /(in its (?:reasonable |sole )?discretion|approved by the Lender|as determined by|similar items|other (?:non-recurring )?items)/i;

function definitionFlags(doc: Doc, defs: Definition[], allPagesText: string): Flag[] {
  const flags: Flag[] = [];
  for (const d of defs) {
    if (AMBIGUOUS.test(d.text)) {
      flags.push({ type: "ambiguous_definition", message: `Definition of "${d.term}" leaves room for judgment ("${d.text.match(AMBIGUOUS)![1]}"). Confirm how it is applied before relying on the calculation.` });
    }
    for (const s of d.text.matchAll(/Schedule (\d+(?:\.\d+)?)/g)) {
      const present = new RegExp(`(^|\\s)SCHEDULE ${s[1].replace(".", "\\.")}\\b`, "i").test(allPagesText.replace(/described on Schedule/gi, ""));
      if (!present) flags.push({ type: "missing_page", message: `Definition of "${d.term}" refers to Schedule ${s[1]}, which is not in the uploaded document.` });
    }
  }
  return flags;
}

const DEF_TERMS: Record<string, string[]> = {
  dscr: ["Debt Service Coverage Ratio", "Debt Service", "EBITDA", "Test Period"],
  leverage: ["Total Leverage Ratio", "Funded Debt", "EBITDA", "Test Period"],
  liquidity: ["Liquidity"],
};

function metricFor(name: string): Metric | null {
  if (/debt service coverage/i.test(name)) return "dscr";
  if (/leverage/i.test(name)) return "leverage";
  if (/liquidity/i.test(name)) return "liquidity";
  return null;
}

function sentenceAround(text: string, index: number): { start: number; end: number } {
  let start = text.lastIndexOf(". ", index);
  start = start < 0 ? 0 : start + 2;
  let end = text.indexOf(". ", index);
  end = end < 0 ? text.length : end + 1;
  return { start, end };
}

function findCure(doc: Doc, sectionRef: string): { days: number | null; citation?: Citation } {
  const re = new RegExp(`failure under Section ${sectionRef.replace(".", "\\.")}[^.]*?(?:shall have|within) ${NUMBER_WORDS}\\((\\d+)\\) days[^.]*?cure`, "i");
  for (const { page, m } of matchAll(doc, re)) {
    return { days: Number(m[1]), citation: cite(doc, page, m.index, m.index + m[0].length) };
  }
  return { days: null };
}

function findNotice(doc: Doc): { text: string | null; citation?: Citation } {
  for (const { page, m, text } of matchAll(doc, /shall notify the Lender in writing within [^.]+? after becoming aware of any Default/)) {
    const s = sentenceAround(text, m.index);
    return { text: text.slice(s.start, s.end), citation: cite(doc, page, s.start, s.end) };
  }
  return { text: null };
}

function sectionExists(doc: Doc, ref: string): boolean {
  const [sec, sub] = [ref.match(/\d+\.\d+/)?.[0], ref.match(/\(([a-z])\)/)?.[1]];
  if (!sec) return true;
  const all = doc.pages.map((p) => p.text).join(" ");
  if (!new RegExp(`Section ${sec.replace(".", "\\.")} [A-Z]`).test(all)) return false;
  if (!sub) return true;
  const start = all.search(new RegExp(`Section ${sec.replace(".", "\\.")} [A-Z]`));
  const next = all.slice(start + 10).search(/Section \d+\.\d+ [A-Z]/);
  const body = all.slice(start, next < 0 ? undefined : start + 10 + next);
  return body.includes(`(${sub})`);
}

function financialCovenants(doc: Doc, defs: Definition[], baseFlags: Flag[], agreementDate: string | null): ExtractedCovenant[] {
  const out: ExtractedCovenant[] = [];
  const re = /\(([a-z])\) (Minimum|Maximum) ([A-Z][A-Za-z ]+?)\. (.+?)(?=\s\([a-z]\) (?:Minimum|Maximum) |\sArticle \d|\sSection \d+\.\d+ [A-Z]|\sSYNTHETIC DOCUMENT|\sPage \d+ of \d+|$)/g;
  const notice = findNotice(doc);
  for (const { page, m, text } of matchAll(doc, re)) {
    const metric = metricFor(m[3]);
    if (!metric) continue;
    const section = findSectionAcrossPages(doc, page, m.index);
    const clauseRef = section ? `Section ${section}(${m[1]})` : null;
    const body = m[4];
    const bodyStart = m.index + m[0].length - body.length;
    const citations: Record<string, Citation> = { clause: cite(doc, page, m.index, m.index + m[0].length) };
    const flags: Flag[] = [];

    const ent = body.match(/^(The Borrower(?: and its Subsidiaries)?(?: on a consolidated basis)?)/);
    if (ent) citations.obligatedEntity = cite(doc, page, bodyStart, bodyStart + ent[1].length);

    let comparator: ">=" | "<=" | null = null;
    let threshold: string | null = null;
    let unit: "ratio" | "usd" | null = null;
    const ratio = body.match(/(not less than|exceed|greater than|less than) ([\d.]+) to 1\.00/);
    const usd = body.match(/(not less than|exceed|greater than|less than) \$([\d,]+(?:\.\d+)?)/);
    const hit = ratio ?? usd;
    if (hit) {
      const phrase = hit[1];
      comparator = phrase === "not less than" ? ">=" : phrase === "exceed" ? "<=" : null;
      if (!comparator) flags.push({ type: "low_confidence", message: `Comparator "${phrase}" is not a standard form; confirm the direction of the test.` });
      // Heading and comparator phrase must agree.
      if ((m[2] === "Minimum" && comparator === "<=") || (m[2] === "Maximum" && comparator === ">=")) {
        flags.push({ type: "conflicting_terms", message: `Heading says ${m[2]} but the clause says "${phrase}".` });
      }
      threshold = (ratio ? ratio[2] : usd![2].replace(/,/g, ""));
      unit = ratio ? "ratio" : "usd";
      const off = bodyStart + body.indexOf(hit[0]);
      citations.threshold = cite(doc, page, off, off + hit[0].length);
      citations.comparator = citations.threshold;
    }

    let frequency: string | null = null;
    const fq = body.match(/(?:each|any) Fiscal (Quarter|Year)/);
    if (fq) {
      frequency = fq[1] === "Quarter" ? "quarterly" : "annual";
      const off = bodyStart + body.indexOf(fq[0]);
      citations.frequency = cite(doc, page, off, off + fq[0].length);
    }

    let applicability: string | null = null;
    const ap = body.match(new RegExp(`commencing with the Fiscal Quarter ending ${DATE}`));
    if (ap) {
      applicability = `Tested from the Fiscal Quarter ending ${ap[1]}`;
      const off = bodyStart + body.indexOf(ap[0]);
      citations.applicability = cite(doc, page, off, off + ap[0].length);
    }

    let exceptions: string | null = null;
    const ex = body.match(/[^.]*\b(?:exclude|excluding|except)\b[^.]*\./);
    if (ex) {
      exceptions = ex[0].trim();
      const off = bodyStart + body.indexOf(ex[0].trim());
      citations.exceptions = cite(doc, page, off, off + ex[0].trim().length);
    }

    const cure = section ? findCure(doc, section) : { days: null };
    if (cure.citation) citations.curePeriodDays = cure.citation;
    if (notice.citation) citations.noticeRequirement = notice.citation;

    const terms = DEF_TERMS[metric] ?? [];
    const used = defs.filter((d) => terms.includes(d.term));
    for (const t of terms) {
      if (!defs.some((d) => d.term === t)) flags.push({ type: "ambiguous_definition", message: `"${t}" is used but not defined in this document.` });
    }
    const relevantDefFlags = baseFlags.filter((f) => used.some((d) => f.message.includes(`"${d.term}"`)));
    flags.push(...relevantDefFlags.map((f) => ({ ...f })));

    for (const x of body.matchAll(/Section (\d+\.\d+(?:\([a-z]\))?)/g)) {
      if (!sectionExists(doc, x[1])) flags.push({ type: "unresolved_cross_reference", message: `Clause refers to Section ${x[1]}, which is not in this document.` });
    }

    const key = `${metric}_${m[2] === "Minimum" ? "min" : "max"}`;
    out.push({
      key, category: "financial", metric, title: `${m[2]} ${m[3]}`, clauseRef, page,
      clauseText: text.slice(m.index, m.index + m[0].length),
      obligatedEntity: ent?.[1] ?? null, comparator, threshold, thresholdUnit: unit, frequency, deadlineDays: null,
      applicability, exceptions, noticeRequirement: notice.text, curePeriodDays: cure.days,
      definitions: used, citations, flags,
    });
    void agreementDate;
  }
  return out;
}

function reportingCovenants(doc: Doc, notice: { text: string | null; citation?: Citation }): ExtractedCovenant[] {
  const out: ExtractedCovenant[] = [];
  const re = new RegExp(`Within ${NUMBER_WORDS}\\((\\d+)\\) days after the end of each Fiscal (Quarter|Year), ([^.]+)\\.`, "g");
  for (const { page, m, text } of matchAll(doc, re)) {
    const before = text.slice(Math.max(0, m.index - 160), m.index);
    const sub = before.match(/\(([a-z])\) ([A-Z][A-Za-z ]+?)\. $/);
    const sec = before.match(/Section (\d+\.\d+) ([A-Z][A-Za-z ]+?)\. (?:\([a-z]\) [A-Z][A-Za-z ]+?\. )?$/);
    const section = findSectionAcrossPages(doc, page, m.index);
    const title = sub?.[2] ?? sec?.[2] ?? "Reporting requirement";
    const clauseRef = section ? `Section ${section}${sub ? `(${sub[1]})` : ""}` : null;
    const headStart = m.index - (sub ? sub[0].length : sec ? sec[0].length : 0);
    const key = /compliance certificate/i.test(title)
      ? "rpt_compliance_certificate"
      : /quarterly/i.test(title) || (m[2] === "Quarter" && /financial statements/i.test(title))
        ? "rpt_quarterly_fs"
        : /annual/i.test(title) || m[2] === "Year"
          ? "rpt_annual_fs"
          : `rpt_${title.toLowerCase().replace(/[^a-z]+/g, "_")}`;
    const deadline = cite(doc, page, m.index, m.index + m[0].length);
    const obligated = m[3].match(/^(the Borrower)/i);
    out.push({
      key, category: "reporting", metric: "reporting", title, clauseRef, page,
      clauseText: text.slice(headStart, m.index + m[0].length),
      obligatedEntity: obligated ? "The Borrower" : null, comparator: null, threshold: null, thresholdUnit: null,
      frequency: m[2] === "Quarter" ? "quarterly" : "annual", deadlineDays: Number(m[1]),
      applicability: null, exceptions: null, noticeRequirement: notice.text, curePeriodDays: null, definitions: [],
      citations: {
        clause: cite(doc, page, headStart, m.index + m[0].length), deadlineDays: deadline, frequency: deadline,
        ...(obligated ? { obligatedEntity: deadline } : {}), ...(notice.citation ? { noticeRequirement: notice.citation } : {}),
      },
      flags: [],
    });
  }
  return out;
}

function otherCovenants(doc: Doc, taken: Set<string>): ExtractedCovenant[] {
  const out: ExtractedCovenant[] = [];
  const re = /Section (\d+\.\d+) ([A-Z][A-Za-z ]+?)\. (The Borrower shall (not )?[^.]+\.)/g;
  for (const { page, m } of matchAll(doc, re)) {
    const ref = `Section ${m[1]}`;
    if (taken.has(ref) || /Within/.test(m[3])) continue;
    if (/^9\./.test(m[1])) continue; // Events of default are not covenants
    const negative = Boolean(m[4]);
    const days = m[3].match(/within [a-z\- ]*\((\d+)\) Business Days/i);
    out.push({
      key: `${negative ? "neg" : "aff"}_${m[1].replace(".", "_")}`,
      category: negative ? "negative" : "affirmative", metric: "other", title: m[2], clauseRef: ref, page,
      clauseText: m[0], obligatedEntity: "The Borrower", comparator: null, threshold: null, thresholdUnit: null,
      frequency: null, deadlineDays: days ? Number(days[1]) : null, applicability: null, exceptions: null,
      noticeRequirement: null, curePeriodDays: null, definitions: [],
      citations: { clause: cite(doc, page, m.index, m.index + m[0].length), obligatedEntity: cite(doc, page, m.index + m[0].indexOf(m[3]), m.index + m[0].indexOf(m[3]) + 12) },
      flags: [],
    });
  }
  return out;
}

function amendments(doc: Doc): ExtractedAmendment[] {
  const out: ExtractedAmendment[] = [];
  const re = /Section (\d+\.\d+\([a-z]\)) of the Credit Agreement is hereby amended by deleting "([^"]+)" and (?:inserting|replacing it with) "([^"]+)"/g;
  const dates: { date: string; citation: Citation }[] = [];
  for (const { page, m } of matchAll(doc, new RegExp(`(?:effective as of|effective upon execution, which occurred on) ${DATE}`))) {
    const iso = parseLongDate(m[1]);
    if (iso) dates.push({ date: iso, citation: cite(doc, page, m.index, m.index + m[0].length) });
  }
  const distinct = [...new Set(dates.map((d) => d.date))];
  for (const { page, m } of matchAll(doc, re)) {
    const flags: Flag[] = [];
    if (distinct.length > 1) {
      flags.push({ type: "conflicting_terms", message: `The amendment states more than one effective date (${distinct.join(" and ")}). Confirm which date governs.` });
    }
    if (distinct.length === 0) flags.push({ type: "low_confidence", message: "No effective date found in the amendment." });
    const t = m[3].match(/([\d.]+) to 1\.00/) ?? m[3].match(/\$([\d,]+)/);
    const citations: Record<string, Citation> = { clause: cite(doc, page, m.index, m.index + m[0].length) };
    if (dates[0]) citations.effectiveDate = dates[0].citation;
    dates.slice(1).forEach((d, i) => (citations[`effectiveDateAlt${i + 1}`] = d.citation));
    out.push({
      clauseRef: `Section ${m[1]}`, deletedText: m[2], insertedText: m[3], threshold: t ? t[1].replace(/,/g, "") : null,
      effectiveDate: dates[0]?.date ?? null, candidateEffectiveDates: distinct, citations, flags,
    });
  }
  return out;
}

function waivers(doc: Doc): ExtractedWaiver[] {
  const out: ExtractedWaiver[] = [];
  const re = new RegExp(`waives? any Event of Default arising from the Borrower['’]s failure to comply with Section (\\d+\\.\\d+\\([a-z]\\)) for the Fiscal Quarters? ending ${DATE}`, "g");
  const exp = [...matchAll(doc, new RegExp(`expires on ${DATE}`))][0];
  const dated = [...matchAll(doc, new RegExp(`dated as of ${DATE}`))][0];
  const scope = [...matchAll(doc, /[^.]*\blimited to\b[^.]*\./)][0];
  for (const { page, m } of matchAll(doc, re)) {
    const citations: Record<string, Citation> = { clause: cite(doc, page, m.index, m.index + m[0].length) };
    const flags: Flag[] = [];
    if (exp) citations.expiresOn = cite(doc, exp.page, exp.index, exp.index + exp.m[0].length);
    else flags.push({ type: "low_confidence", message: "No expiration date found. Confirm whether the waiver is time-limited." });
    if (dated) citations.effectiveDate = cite(doc, dated.page, dated.index, dated.index + dated.m[0].length);
    if (scope) citations.scope = cite(doc, scope.page, scope.index, scope.index + scope.m[0].length);
    out.push({
      clauseRef: `Section ${m[1]}`, periods: [parseLongDate(m[2])!].filter(Boolean),
      effectiveDate: dated ? parseLongDate(dated.m[1]) : null, expiresOn: exp ? parseLongDate(exp.m[1]) : null,
      scopeText: scope ? scope.m[0].trim() : null, citations, flags,
    });
  }
  return out;
}

const FIN_LABELS: [string, RegExp][] = [
  ["ebitda", /EBITDA \(trailing twelve months\): \$([\d,]+(?:\.\d+)?)/],
  ["unfinanced_capex", /Unfinanced Capital Expenditures: \$([\d,]+(?:\.\d+)?)/],
  ["cash_taxes", /Cash Taxes Paid: \$([\d,]+(?:\.\d+)?)/],
  ["scheduled_principal", /Scheduled Principal Payments: \$([\d,]+(?:\.\d+)?)/],
  ["cash_interest", /Cash Interest Expense: \$([\d,]+(?:\.\d+)?)/],
  ["funded_debt", /Total Funded Debt: \$([\d,]+(?:\.\d+)?)/],
  ["unrestricted_cash", /Unrestricted Cash: \$([\d,]+(?:\.\d+)?)/],
  ["revolver_availability", /Revolver Availability: \$([\d,]+(?:\.\d+)?)/],
];

function financials(doc: Doc): ExtractedFinancials | null {
  const items: ExtractedFinancials["items"] = [];
  for (const [item, re] of FIN_LABELS) {
    const hit = [...matchAll(doc, re)][0];
    if (hit) items.push({ item, value: hit.m[1].replace(/,/g, ""), citation: cite(doc, hit.page, hit.index, hit.index + hit.m[0].length) });
  }
  const period = [...matchAll(doc, new RegExp(`(?:period|Fiscal Quarter) ended ${DATE}`))][0];
  const cert = doc.pages.find((p) => /COMPLIANCE CERTIFICATE/.test(p.text) && /certif(?:y|ies)/i.test(p.text));
  if (!items.length && !period && !cert) return null;
  return {
    periodEnd: period ? parseLongDate(period.m[1]) : null,
    periodCitation: period ? cite(doc, period.page, period.index, period.index + period.m[0].length) : undefined,
    items,
    certificatePage: cert?.page ?? null,
  };
}

export class PatternExtractor implements Extractor {
  readonly name = "pattern-v1";

  async extract(input: { documentId: string; kind: string; pages: PageText[] }): Promise<ExtractionResult> {
    const masked = maskUntrustedInstructions(input.pages);
    const doc: Doc = { documentId: input.documentId, pages: masked.pages };
    const warnings: Flag[] = [...masked.flags];
    const dated = [...matchAll(doc, new RegExp(`dated as of ${DATE}`))][0];
    const agreementDate = dated ? parseLongDate(dated.m[1]) : null;

    const result: ExtractionResult = {
      extractor: this.name, agreementDate, covenants: [], amendments: [], waivers: [], financials: null, warnings,
    };

    if (input.kind === "agreement") {
      const defs = parseDefinitions(doc);
      const all = doc.pages.map((p) => p.text).join(" \n ");
      const defFlags = definitionFlags(doc, defs, all);
      const fin = financialCovenants(doc, defs, defFlags, agreementDate);
      const notice = findNotice(doc);
      const rpt = reportingCovenants(doc, notice);
      const taken = new Set([...fin, ...rpt].map((c) => c.clauseRef?.replace(/\([a-z]\)$/, "") ?? ""));
      const other = otherCovenants(doc, taken);
      result.covenants = [...fin, ...rpt, ...other];
      if (!fin.length) warnings.push({ type: "low_confidence", message: "No financial covenants were recognized in this agreement." });
    } else if (input.kind === "amendment") {
      result.amendments = amendments(doc);
      if (!result.amendments.length) warnings.push({ type: "low_confidence", message: "No covenant amendments were recognized in this document." });
    } else if (input.kind === "waiver") {
      result.waivers = waivers(doc);
      if (!result.waivers.length) warnings.push({ type: "low_confidence", message: "No waiver terms were recognized in this document." });
    } else if (["reporting_package", "financial_statements", "compliance_certificate"].includes(input.kind)) {
      result.financials = financials(doc);
    }
    return result;
  }
}
