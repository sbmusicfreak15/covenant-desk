import type { Citation, Definition, Flag, Metric } from "@/db/schema";

export type PageText = { page: number; text: string };

export type ExtractedCovenant = {
  key: string;
  category: "financial" | "reporting" | "affirmative" | "negative";
  metric: Metric | null;
  title: string;
  clauseRef: string | null;
  page: number;
  clauseText: string;
  obligatedEntity: string | null;
  comparator: ">=" | "<=" | null;
  threshold: string | null;
  thresholdUnit: "ratio" | "usd" | null;
  frequency: string | null;
  deadlineDays: number | null;
  applicability: string | null;
  exceptions: string | null;
  noticeRequirement: string | null;
  curePeriodDays: number | null;
  definitions: Definition[];
  citations: Record<string, Citation>;
  flags: Flag[];
};

export type ExtractedAmendment = {
  clauseRef: string;
  deletedText: string;
  insertedText: string;
  threshold: string | null;
  effectiveDate: string | null;
  candidateEffectiveDates: string[];
  citations: Record<string, Citation>;
  flags: Flag[];
};

export type ExtractedWaiver = {
  clauseRef: string;
  periods: string[];
  effectiveDate: string | null;
  expiresOn: string | null;
  scopeText: string | null;
  citations: Record<string, Citation>;
  flags: Flag[];
};

export type ExtractedFinancialItem = { item: string; value: string; citation: Citation };

export type ExtractedFinancials = {
  periodEnd: string | null;
  items: ExtractedFinancialItem[];
  certificatePage: number | null;
  periodCitation?: Citation;
};

export type ExtractionResult = {
  extractor: string;
  agreementDate: string | null;
  covenants: ExtractedCovenant[];
  amendments: ExtractedAmendment[];
  waivers: ExtractedWaiver[];
  financials: ExtractedFinancials | null;
  warnings: Flag[];
};

export interface Extractor {
  readonly name: string;
  extract(input: { documentId: string; kind: string; pages: PageText[] }): Promise<ExtractionResult>;
}
