-- Covenant Desk initial schema.
-- Every tenant-owned table carries institution_id and is protected by row-level security
-- (see 0002_rls.sql). Application code also filters by institution explicitly.

create extension if not exists pgcrypto;

create table institutions (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  is_demo boolean not null default false,
  settings jsonb not null default '{}'::jsonb,
  oidc_issuer text,
  oidc_client_id text,
  oidc_client_secret_env text,
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  email text not null,
  name text not null,
  role text not null check (role in ('institution_admin','credit_analyst','credit_approver','auditor','borrower_contributor')),
  status text not null default 'active' check (status in ('active','disabled')),
  borrower_id uuid,
  oidc_subject text,
  grants text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (institution_id, email)
);
create index users_oidc_idx on users (institution_id, oidc_subject);

create table portfolios (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  name text not null,
  created_at timestamptz not null default now()
);

create table portfolio_access (
  institution_id uuid not null references institutions(id),
  portfolio_id uuid not null references portfolios(id),
  user_id uuid not null references users(id),
  granted_by uuid references users(id),
  created_at timestamptz not null default now(),
  primary key (portfolio_id, user_id)
);

create table borrowers (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  name text not null,
  cik text,
  cik_status text not null default 'none' check (cik_status in ('none','unconfirmed','confirmed')),
  public_relationship text check (public_relationship in ('issuer','subsidiary')),
  public_issuer_name text,
  public_feed text not null default 'none' check (public_feed in ('none','edgar','sample')),
  created_at timestamptz not null default now()
);

create table loans (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  portfolio_id uuid not null references portfolios(id),
  borrower_id uuid not null references borrowers(id),
  reference text not null,
  facility text not null,
  commitment numeric(18,2) not null,
  primary_analyst_id uuid references users(id),
  monitoring_start date not null,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  unique (institution_id, reference)
);

create table loan_assignments (
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  user_id uuid not null references users(id),
  created_at timestamptz not null default now(),
  primary key (loan_id, user_id)
);

create table upload_requests (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  borrower_id uuid not null references borrowers(id),
  doc_kind text not null,
  period_end date,
  due_date date,
  note text,
  status text not null default 'open' check (status in ('open','fulfilled','cancelled')),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table documents (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  kind text not null check (kind in ('agreement','amendment','waiver','reporting_package','financial_statements','compliance_certificate','filing','other')),
  title text not null,
  filename text not null,
  storage_key text not null,
  sha256 text not null,
  size_bytes integer not null,
  mime_type text not null,
  status text not null default 'quarantined' check (status in ('quarantined','rejected','clean','processing','processed','failed')),
  scan_result jsonb not null default '{}'::jsonb,
  page_count integer,
  ocr_used boolean not null default false,
  effective_date date,
  period_end date,
  upload_request_id uuid references upload_requests(id),
  uploaded_by uuid references users(id),
  uploaded_at timestamptz not null default now(),
  processed_at timestamptz,
  error text,
  unique (institution_id, loan_id, sha256)
);

create table document_pages (
  institution_id uuid not null references institutions(id),
  document_id uuid not null references documents(id),
  page_no integer not null,
  text text not null,
  ocr boolean not null default false,
  tsv tsvector generated always as (to_tsvector('english', text)) stored,
  primary key (document_id, page_no)
);
create index document_pages_tsv_idx on document_pages using gin (tsv);

create table extraction_runs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  document_id uuid not null references documents(id),
  extractor text not null,
  status text not null check (status in ('succeeded','failed')),
  output jsonb not null default '{}'::jsonb,
  warnings jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table covenants (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  key text not null,
  version integer not null default 1,
  category text not null check (category in ('financial','reporting','affirmative','negative')),
  metric text,
  title text not null,
  status text not null check (status in ('draft','pending_approval','active','superseded','rejected')),
  obligated_entity text,
  clause_ref text,
  page integer,
  clause_text text,
  definitions jsonb not null default '[]'::jsonb,
  comparator text check (comparator in ('>=','<=')),
  threshold numeric(20,6),
  threshold_unit text check (threshold_unit in ('ratio','usd')),
  frequency text,
  deadline_days integer,
  applicability text,
  exceptions text,
  notice_requirement text,
  cure_period_days integer,
  approaching_band numeric(6,4) not null default 0.10,
  effective_from date,
  effective_to date,
  source_document_id uuid references documents(id),
  extraction_run_id uuid references extraction_runs(id),
  supersedes_id uuid references covenants(id),
  citations jsonb not null default '{}'::jsonb,
  flags jsonb not null default '[]'::jsonb,
  original_extraction jsonb,
  edits jsonb not null default '[]'::jsonb,
  dedupe_key text not null,
  proposed_by uuid references users(id),
  submitted_by uuid references users(id),
  submitted_at timestamptz,
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (institution_id, dedupe_key),
  check (approved_by is null or submitted_by is null or approved_by <> submitted_by)
);
create index covenants_loan_idx on covenants (loan_id, key, version);

create table waivers (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  covenant_key text not null,
  clause_ref text,
  waived_periods date[] not null,
  effective_date date,
  expires_on date,
  scope_text text,
  status text not null check (status in ('draft','pending_approval','active','expired','rejected')),
  source_document_id uuid references documents(id),
  citations jsonb not null default '{}'::jsonb,
  flags jsonb not null default '[]'::jsonb,
  dedupe_key text not null,
  submitted_by uuid references users(id),
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (institution_id, dedupe_key),
  check (approved_by is null or submitted_by is null or approved_by <> submitted_by)
);

create table input_mappings (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  metric text not null,
  version integer not null default 1,
  spec jsonb not null,
  definition_source text,
  status text not null check (status in ('draft','active','superseded')),
  proposed_by uuid references users(id),
  proposed_by_system boolean not null default false,
  approved_by uuid references users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (loan_id, metric, version),
  check (approved_by is null or proposed_by is null or approved_by <> proposed_by)
);

create table financial_inputs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  period_end date not null,
  line_item text not null,
  value numeric(20,2) not null,
  source_document_id uuid references documents(id),
  source_page integer,
  source_quote text,
  entry_method text not null check (entry_method in ('manual','csv','extracted','override')),
  status text not null check (status in ('pending','validated','rejected','superseded','pending_approval')),
  override_of uuid references financial_inputs(id),
  override_reason text,
  entered_by uuid references users(id),
  validated_by uuid references users(id),
  validated_at timestamptz,
  created_at timestamptz not null default now(),
  check (validated_by is null or entered_by is null or validated_by <> entered_by)
);
create unique index financial_inputs_dedupe on financial_inputs (loan_id, period_end, line_item, coalesce(source_document_id, '00000000-0000-0000-0000-000000000000'::uuid), value) where status <> 'superseded' and status <> 'rejected';
create index financial_inputs_loan_idx on financial_inputs (loan_id, period_end);

create table covenant_tests (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  covenant_id uuid not null references covenants(id),
  covenant_key text not null,
  period_end date not null,
  status text not null,
  raw_status text not null,
  formula text not null,
  inputs jsonb not null,
  threshold numeric(20,6),
  comparator text,
  result numeric(24,8),
  headroom numeric(24,8),
  headroom_pct numeric(12,6),
  waiver_id uuid references waivers(id),
  mapping_id uuid references input_mappings(id),
  explanation text,
  input_hash text not null,
  calc_version text not null,
  computed_by uuid references users(id),
  computed_at timestamptz not null default now(),
  is_current boolean not null default true,
  unique (covenant_id, period_end, input_hash, calc_version)
);
create index covenant_tests_loan_idx on covenant_tests (loan_id, period_end);

create table reporting_obligations (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  covenant_key text not null,
  title text not null,
  period_end date not null,
  due_date date not null,
  status text not null check (status in ('pending','received','overdue','waived')),
  received_document_id uuid references documents(id),
  received_at timestamptz,
  unique (loan_id, covenant_key, period_end)
);

create table breach_records (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid not null references loans(id),
  covenant_test_id uuid not null references covenant_tests(id),
  covenant_key text not null,
  period_end date not null,
  status text not null check (status in ('proposed','confirmed','not_a_breach','cured','resolved')),
  proposed_by uuid references users(id),
  proposal_note text,
  confirmed_by uuid references users(id),
  confirmed_at timestamptz,
  notice_date date,
  cure_deadline date,
  resolution_note text,
  default_status text not null default 'none' check (default_status in ('none','event_of_default')),
  default_determined_by uuid references users(id),
  default_determined_at timestamptz,
  created_at timestamptz not null default now(),
  unique (loan_id, covenant_key, period_end),
  check (confirmed_by is null or proposed_by is null or confirmed_by <> proposed_by)
);

create table approvals (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid references loans(id),
  entity_type text not null check (entity_type in ('covenant','waiver','override','breach','mapping')),
  entity_id uuid not null,
  summary text not null,
  requested_by uuid not null references users(id),
  requested_at timestamptz not null default now(),
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by uuid references users(id),
  decided_at timestamptz,
  decision_note text,
  check (decided_by is null or decided_by <> requested_by)
);
create index approvals_pending_idx on approvals (institution_id, status);

create table alerts (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  borrower_id uuid not null references borrowers(id),
  loan_id uuid references loans(id),
  source text not null,
  provider text not null,
  is_sample boolean not null default false,
  signal_type text not null check (signal_type in ('risk_signal','breach_disclosure')),
  title text not null,
  url text,
  published_at date,
  matched_entity text not null,
  match_basis text not null,
  match_needs_review boolean not null default false,
  excerpt text,
  reason text not null,
  dedupe_key text not null,
  group_key text not null,
  related_count integer not null default 0,
  status text not null default 'open' check (status in ('open','assigned','dismissed','escalated')),
  assigned_to uuid references users(id),
  review_note text,
  reviewed_by uuid references users(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (institution_id, dedupe_key)
);

create table legal_holds (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  loan_id uuid references loans(id),
  reason text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  released_by uuid references users(id),
  released_at timestamptz
);

create table audit_events (
  id bigserial primary key,
  institution_id uuid not null references institutions(id),
  actor_id uuid,
  actor_label text not null,
  action text not null,
  entity_type text not null,
  entity_id text,
  loan_id uuid,
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  prev_hash text,
  hash text not null
);
create index audit_events_inst_idx on audit_events (institution_id, id);

create or replace function audit_events_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'audit_events is append-only';
end $$;
create trigger audit_events_no_update before update or delete on audit_events
  for each row execute function audit_events_immutable();
create trigger audit_events_no_truncate before truncate on audit_events
  for each statement execute function audit_events_immutable();

create table jobs (
  id uuid primary key default gen_random_uuid(),
  institution_id uuid not null references institutions(id),
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','running','succeeded','failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 3,
  run_after timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index jobs_dedupe_idx on jobs (dedupe_key) where dedupe_key is not null;
create index jobs_queue_idx on jobs (status, run_after);
