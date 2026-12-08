-- Row-level security. Application requests run inside a transaction that switches to the
-- covenant_app role (no BYPASSRLS, not the table owner) and sets app.institution_id.
-- The owner/system connection (migrations, login lookup, job claiming) is not subject to
-- these policies and always filters by institution explicitly.
-- Rows of any other institution are invisible and cannot be written, even if a query
-- forgets its institution filter.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'covenant_app') then
    create role covenant_app nologin;
  end if;
end $$;

grant covenant_app to current_user;
grant usage on schema public to covenant_app;
grant select, insert, update, delete on all tables in schema public to covenant_app;
grant usage, select on all sequences in schema public to covenant_app;
-- audit history is append-only for the application role
revoke update, delete, truncate on audit_events from covenant_app;
-- tenancy and the job queue are managed by the system connection, not the request role
revoke insert, update, delete on institutions from covenant_app;

create or replace function app_institution() returns uuid language sql stable as $$
  select nullif(current_setting('app.institution_id', true), '')::uuid
$$;

do $$
declare t text;
begin
  foreach t in array array[
    'users','portfolios','portfolio_access','borrowers','loans','loan_assignments','upload_requests',
    'documents','document_pages','extraction_runs','covenants','waivers','input_mappings',
    'financial_inputs','covenant_tests','reporting_obligations','breach_records','approvals',
    'alerts','legal_holds','audit_events','jobs'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_isolation on %I using (institution_id = app_institution()) with check (institution_id = app_institution())', t);
  end loop;
end $$;

-- institutions: the request role may read only its own institution
alter table institutions enable row level security;
create policy tenant_isolation on institutions for select using (id = app_institution());
