import {
  pgTable, uuid, text, boolean, jsonb, timestamp, integer, numeric, date, bigserial, primaryKey,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const day = (name: string) => date(name, { mode: "string" });

export type InstitutionSettings = {
  aiProvider?: "none" | "gateway";
  aiModel?: string;
  aiApproved?: boolean;
  aiMaxCharsPerCall?: number;
  mfaRequired?: boolean;
  retentionYears?: number;
  dataResidency?: string;
  approachingBand?: number;
  seedVersion?: string;
};

export const institutions = pgTable("institutions", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  isDemo: boolean("is_demo").notNull().default(false),
  settings: jsonb("settings").$type<InstitutionSettings>().notNull().default({}),
  oidcIssuer: text("oidc_issuer"),
  oidcClientId: text("oidc_client_id"),
  oidcClientSecretEnv: text("oidc_client_secret_env"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  email: text("email").notNull(),
  name: text("name").notNull(),
  role: text("role").$type<Role>().notNull(),
  status: text("status").notNull().default("active"),
  borrowerId: uuid("borrower_id"),
  oidcSubject: text("oidc_subject"),
  grants: text("grants").array().notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type Role = "institution_admin" | "credit_analyst" | "credit_approver" | "auditor" | "borrower_contributor";

export const portfolios = pgTable("portfolios", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  name: text("name").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const portfolioAccess = pgTable("portfolio_access", {
  institutionId: uuid("institution_id").notNull(),
  portfolioId: uuid("portfolio_id").notNull(),
  userId: uuid("user_id").notNull(),
  grantedBy: uuid("granted_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.portfolioId, t.userId] })]);

export const borrowers = pgTable("borrowers", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  name: text("name").notNull(),
  cik: text("cik"),
  cikStatus: text("cik_status").$type<"none" | "unconfirmed" | "confirmed">().notNull().default("none"),
  publicRelationship: text("public_relationship").$type<"issuer" | "subsidiary" | null>(),
  publicIssuerName: text("public_issuer_name"),
  publicFeed: text("public_feed").$type<"none" | "edgar" | "sample">().notNull().default("none"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const loans = pgTable("loans", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  portfolioId: uuid("portfolio_id").notNull(),
  borrowerId: uuid("borrower_id").notNull(),
  reference: text("reference").notNull(),
  facility: text("facility").notNull(),
  commitment: numeric("commitment", { precision: 18, scale: 2 }).notNull(),
  primaryAnalystId: uuid("primary_analyst_id"),
  monitoringStart: day("monitoring_start").notNull(),
  status: text("status").notNull().default("active"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const loanAssignments = pgTable("loan_assignments", {
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  userId: uuid("user_id").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.loanId, t.userId] })]);

export const uploadRequests = pgTable("upload_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  borrowerId: uuid("borrower_id").notNull(),
  docKind: text("doc_kind").$type<DocKind>().notNull(),
  periodEnd: day("period_end"),
  dueDate: day("due_date"),
  note: text("note"),
  status: text("status").$type<"open" | "fulfilled" | "cancelled">().notNull().default("open"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type DocKind = "agreement" | "amendment" | "waiver" | "reporting_package" | "financial_statements" | "compliance_certificate" | "filing" | "other";
export type DocStatus = "quarantined" | "rejected" | "clean" | "processing" | "processed" | "failed";

export const documents = pgTable("documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  kind: text("kind").$type<DocKind>().notNull(),
  title: text("title").notNull(),
  filename: text("filename").notNull(),
  storageKey: text("storage_key").notNull(),
  sha256: text("sha256").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  mimeType: text("mime_type").notNull(),
  status: text("status").$type<DocStatus>().notNull().default("quarantined"),
  scanResult: jsonb("scan_result").$type<Record<string, unknown>>().notNull().default({}),
  pageCount: integer("page_count"),
  ocrUsed: boolean("ocr_used").notNull().default(false),
  effectiveDate: day("effective_date"),
  periodEnd: day("period_end"),
  uploadRequestId: uuid("upload_request_id"),
  uploadedBy: uuid("uploaded_by"),
  uploadedAt: ts("uploaded_at").notNull().defaultNow(),
  processedAt: ts("processed_at"),
  error: text("error"),
});

export const documentPages = pgTable("document_pages", {
  institutionId: uuid("institution_id").notNull(),
  documentId: uuid("document_id").notNull(),
  pageNo: integer("page_no").notNull(),
  text: text("text").notNull(),
  ocr: boolean("ocr").notNull().default(false),
}, (t) => [primaryKey({ columns: [t.documentId, t.pageNo] })]);

export const extractionRuns = pgTable("extraction_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  documentId: uuid("document_id").notNull(),
  extractor: text("extractor").notNull(),
  status: text("status").$type<"succeeded" | "failed">().notNull(),
  output: jsonb("output").$type<unknown>().notNull().default({}),
  warnings: jsonb("warnings").$type<Flag[]>().notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type Citation = { documentId: string; page: number; start: number; end: number; quote: string };
export type Flag = { type: FlagType; message: string; resolved?: boolean; resolvedBy?: string; resolution?: string };
export type FlagType = "ambiguous_definition" | "missing_page" | "unresolved_cross_reference" | "conflicting_terms" | "untrusted_instruction" | "low_confidence" | "ocr_used";
export type Definition = { term: string; text: string; citation?: Citation };
export type CovenantStatus = "draft" | "pending_approval" | "active" | "superseded" | "rejected";
export type Metric = "dscr" | "leverage" | "liquidity" | "reporting" | "other";

export const covenants = pgTable("covenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  key: text("key").notNull(),
  version: integer("version").notNull().default(1),
  category: text("category").$type<"financial" | "reporting" | "affirmative" | "negative">().notNull(),
  metric: text("metric").$type<Metric | null>(),
  title: text("title").notNull(),
  status: text("status").$type<CovenantStatus>().notNull(),
  obligatedEntity: text("obligated_entity"),
  clauseRef: text("clause_ref"),
  page: integer("page"),
  clauseText: text("clause_text"),
  definitions: jsonb("definitions").$type<Definition[]>().notNull().default([]),
  comparator: text("comparator").$type<">=" | "<=" | null>(),
  threshold: numeric("threshold", { precision: 20, scale: 6 }),
  thresholdUnit: text("threshold_unit").$type<"ratio" | "usd" | null>(),
  frequency: text("frequency"),
  deadlineDays: integer("deadline_days"),
  applicability: text("applicability"),
  exceptions: text("exceptions"),
  noticeRequirement: text("notice_requirement"),
  curePeriodDays: integer("cure_period_days"),
  approachingBand: numeric("approaching_band", { precision: 6, scale: 4 }).notNull().default("0.10"),
  effectiveFrom: day("effective_from"),
  effectiveTo: day("effective_to"),
  sourceDocumentId: uuid("source_document_id"),
  extractionRunId: uuid("extraction_run_id"),
  supersedesId: uuid("supersedes_id"),
  citations: jsonb("citations").$type<Record<string, Citation>>().notNull().default({}),
  flags: jsonb("flags").$type<Flag[]>().notNull().default([]),
  originalExtraction: jsonb("original_extraction").$type<Record<string, unknown> | null>(),
  edits: jsonb("edits").$type<CovenantEdit[]>().notNull().default([]),
  dedupeKey: text("dedupe_key").notNull(),
  proposedBy: uuid("proposed_by"),
  submittedBy: uuid("submitted_by"),
  submittedAt: ts("submitted_at"),
  approvedBy: uuid("approved_by"),
  approvedAt: ts("approved_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type CovenantEdit = { field: string; from: unknown; to: unknown; by: string; at: string; reason?: string };

export const waivers = pgTable("waivers", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  covenantKey: text("covenant_key").notNull(),
  clauseRef: text("clause_ref"),
  waivedPeriods: day("waived_periods").array().notNull(),
  effectiveDate: day("effective_date"),
  expiresOn: day("expires_on"),
  scopeText: text("scope_text"),
  status: text("status").$type<"draft" | "pending_approval" | "active" | "expired" | "rejected">().notNull(),
  sourceDocumentId: uuid("source_document_id"),
  citations: jsonb("citations").$type<Record<string, Citation>>().notNull().default({}),
  flags: jsonb("flags").$type<Flag[]>().notNull().default([]),
  dedupeKey: text("dedupe_key").notNull(),
  submittedBy: uuid("submitted_by"),
  approvedBy: uuid("approved_by"),
  approvedAt: ts("approved_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type MappingTerm = { item: string; sign: 1 | -1; label: string };
export type MappingSpec =
  | { kind: "ratio"; numerator: MappingTerm[]; denominator: MappingTerm[] }
  | { kind: "sum"; terms: MappingTerm[] };

export const inputMappings = pgTable("input_mappings", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  metric: text("metric").$type<Metric>().notNull(),
  version: integer("version").notNull().default(1),
  spec: jsonb("spec").$type<MappingSpec>().notNull(),
  definitionSource: text("definition_source"),
  status: text("status").$type<"draft" | "active" | "superseded">().notNull(),
  proposedBy: uuid("proposed_by"),
  proposedBySystem: boolean("proposed_by_system").notNull().default(false),
  approvedBy: uuid("approved_by"),
  approvedAt: ts("approved_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type InputStatus = "pending" | "validated" | "rejected" | "superseded" | "pending_approval";

export const financialInputs = pgTable("financial_inputs", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  periodEnd: day("period_end").notNull(),
  lineItem: text("line_item").notNull(),
  value: numeric("value", { precision: 20, scale: 2 }).notNull(),
  sourceDocumentId: uuid("source_document_id"),
  sourcePage: integer("source_page"),
  sourceQuote: text("source_quote"),
  entryMethod: text("entry_method").$type<"manual" | "csv" | "extracted" | "override">().notNull(),
  status: text("status").$type<InputStatus>().notNull(),
  overrideOf: uuid("override_of"),
  overrideReason: text("override_reason"),
  enteredBy: uuid("entered_by"),
  validatedBy: uuid("validated_by"),
  validatedAt: ts("validated_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type TestStatus = "compliant" | "approaching" | "potential_breach" | "insufficient_evidence" | "waived" | "resolved";
export type TestInput = {
  name: string; item: string; sign: 1 | -1; value: string | null; inputId: string | null;
  sourceDocumentId: string | null; sourcePage: number | null; missingReason?: string;
};

export const covenantTests = pgTable("covenant_tests", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  covenantId: uuid("covenant_id").notNull(),
  covenantKey: text("covenant_key").notNull(),
  periodEnd: day("period_end").notNull(),
  status: text("status").$type<TestStatus>().notNull(),
  rawStatus: text("raw_status").$type<TestStatus>().notNull(),
  formula: text("formula").notNull(),
  inputs: jsonb("inputs").$type<TestInput[]>().notNull(),
  threshold: numeric("threshold", { precision: 20, scale: 6 }),
  comparator: text("comparator"),
  result: numeric("result", { precision: 24, scale: 8 }),
  headroom: numeric("headroom", { precision: 24, scale: 8 }),
  headroomPct: numeric("headroom_pct", { precision: 12, scale: 6 }),
  waiverId: uuid("waiver_id"),
  mappingId: uuid("mapping_id"),
  explanation: text("explanation"),
  inputHash: text("input_hash").notNull(),
  calcVersion: text("calc_version").notNull(),
  computedBy: uuid("computed_by"),
  computedAt: ts("computed_at").notNull().defaultNow(),
  isCurrent: boolean("is_current").notNull().default(true),
});

export const reportingObligations = pgTable("reporting_obligations", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  covenantKey: text("covenant_key").notNull(),
  title: text("title").notNull(),
  periodEnd: day("period_end").notNull(),
  dueDate: day("due_date").notNull(),
  status: text("status").$type<"pending" | "received" | "overdue" | "waived">().notNull(),
  receivedDocumentId: uuid("received_document_id"),
  receivedAt: ts("received_at"),
});

export type BreachStatus = "proposed" | "confirmed" | "not_a_breach" | "cured" | "resolved";

export const breachRecords = pgTable("breach_records", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id").notNull(),
  covenantTestId: uuid("covenant_test_id").notNull(),
  covenantKey: text("covenant_key").notNull(),
  periodEnd: day("period_end").notNull(),
  status: text("status").$type<BreachStatus>().notNull(),
  proposedBy: uuid("proposed_by"),
  proposalNote: text("proposal_note"),
  confirmedBy: uuid("confirmed_by"),
  confirmedAt: ts("confirmed_at"),
  noticeDate: day("notice_date"),
  cureDeadline: day("cure_deadline"),
  resolutionNote: text("resolution_note"),
  defaultStatus: text("default_status").$type<"none" | "event_of_default">().notNull().default("none"),
  defaultDeterminedBy: uuid("default_determined_by"),
  defaultDeterminedAt: ts("default_determined_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type ApprovalEntity = "covenant" | "waiver" | "override" | "breach" | "mapping";

export const approvals = pgTable("approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id"),
  entityType: text("entity_type").$type<ApprovalEntity>().notNull(),
  entityId: uuid("entity_id").notNull(),
  summary: text("summary").notNull(),
  requestedBy: uuid("requested_by").notNull(),
  requestedAt: ts("requested_at").notNull().defaultNow(),
  reason: text("reason"),
  status: text("status").$type<"pending" | "approved" | "rejected">().notNull().default("pending"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  decisionNote: text("decision_note"),
});

export type AlertStatus = "open" | "assigned" | "dismissed" | "escalated";

export const alerts = pgTable("alerts", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  borrowerId: uuid("borrower_id").notNull(),
  loanId: uuid("loan_id"),
  source: text("source").notNull(),
  provider: text("provider").notNull(),
  isSample: boolean("is_sample").notNull().default(false),
  signalType: text("signal_type").$type<"risk_signal" | "breach_disclosure">().notNull(),
  title: text("title").notNull(),
  url: text("url"),
  publishedAt: day("published_at"),
  matchedEntity: text("matched_entity").notNull(),
  matchBasis: text("match_basis").notNull(),
  matchNeedsReview: boolean("match_needs_review").notNull().default(false),
  excerpt: text("excerpt"),
  reason: text("reason").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  groupKey: text("group_key").notNull(),
  relatedCount: integer("related_count").notNull().default(0),
  status: text("status").$type<AlertStatus>().notNull().default("open"),
  assignedTo: uuid("assigned_to"),
  reviewNote: text("review_note"),
  reviewedBy: uuid("reviewed_by"),
  reviewedAt: ts("reviewed_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const legalHolds = pgTable("legal_holds", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  loanId: uuid("loan_id"),
  reason: text("reason").notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  releasedBy: uuid("released_by"),
  releasedAt: ts("released_at"),
});

export const auditEvents = pgTable("audit_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  institutionId: uuid("institution_id").notNull(),
  actorId: uuid("actor_id"),
  actorLabel: text("actor_label").notNull(),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id"),
  loanId: uuid("loan_id"),
  reason: text("reason"),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts("created_at").notNull().defaultNow(),
  prevHash: text("prev_hash"),
  hash: text("hash").notNull(),
});

export const jobs = pgTable("jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  institutionId: uuid("institution_id").notNull(),
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  status: text("status").$type<"queued" | "running" | "succeeded" | "failed">().notNull().default("queued"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(3),
  runAfter: ts("run_after").notNull().defaultNow(),
  lockedAt: ts("locked_at"),
  lastError: text("last_error"),
  dedupeKey: text("dedupe_key"),
  createdAt: ts("created_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
});
