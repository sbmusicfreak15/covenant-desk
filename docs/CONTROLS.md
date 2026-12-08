# Controls: implementation and test status

This file reports what is actually built and how it was checked. It is not a compliance attestation. Covenant Desk has not been assessed against SOC 2, GLBA, FFIEC guidance, ISO 27001 or any other framework, and nothing here should be read as a claim that it meets one. An institution must complete its own review before loading real borrower data.

Status key:
- **Implemented, tested**: code exists and an automated test in `tests/` exercises it in CI.
- **Implemented**: code exists and was exercised by hand or by the seed, with no dedicated test.
- **Partial**: some of the control exists. The gap is stated.
- **Provider**: relies on a platform provider (Vercel, Neon). Verify the provider's own documentation and contract.
- **Not implemented**: a gap that has to be closed before production use.

## Access and tenancy

| Control | Status | Notes |
| --- | --- | --- |
| Server-side authorization by action | Implemented, tested | `src/auth/permissions.ts` lists the actions. Every service function checks its permission before touching data (`tests/access.test.ts`). |
| Institution scoping of queries | Implemented, tested | Postgres row-level security on every tenant table (`migrations/0002_rls.sql`). Requests run as `covenant_app` with `app.institution_id` set per transaction. Tests cover unfiltered queries, cross-tenant inserts, ids, document links, search, alerts, export and background jobs. |
| Portfolio and loan-level scoping | Implemented, tested | Access comes from a portfolio grant or a loan assignment. An administrator role carries no loan access on its own. |
| Separation of duties | Implemented, tested | The app blocks self-approval, and database CHECK constraints block it too (approvals, covenants, waivers, inputs, mappings, breaches). Someone who edited a covenant cannot approve it. |
| Default determination limited to authorized users | Implemented, tested | `default.determine` belongs to no role and has to be granted to a person. |
| Borrower contributor isolation | Implemented, tested | A borrower contributor sees only their own upload requests and receipts, never stored files or loan records. |
| Enterprise SSO (OIDC) | Implemented, not tested end-to-end | `openid-client` with PKCE, state and nonce. Config is per institution: issuer and client id in the database, client secret read from a named env var. **Not tested against a real IdP.** Configure one in staging and test it. |
| SAML | Not implemented | Use OIDC, or put an IdP or broker that bridges SAML to OIDC in front. |
| MFA enforcement | Partial | When the institution requires MFA, the app rejects an SSO sign-in unless the ID token's `amr` claim shows a second factor. Enforcement itself sits with the IdP. Claim formats vary by IdP, so verify with yours. |
| Session security | Implemented | Encrypted JWT cookie (`jose`, A256GCM), HttpOnly, Secure in production, SameSite=Lax, 8-hour lifetime. The user and role are re-read from the database on every request. |
| Demo sign-in | Implemented | Works only when `DEMO_MODE=true` **and** the account belongs to an institution flagged `is_demo`. Turn DEMO_MODE off anywhere real data exists. |

## Data handling

| Control | Status | Notes |
| --- | --- | --- |
| Encryption in transit | Provider | HTTPS through Vercel; HSTS header set by the app. Neon requires TLS. |
| Encryption at rest | Provider | Neon and Vercel Blob encrypt storage at rest under their own keys. There is no application-level or customer-managed key encryption. |
| Private object storage | Implemented | Private Vercel Blob store. Files are read only by the permission-checked route `/api/documents/[id]/file`, which returns `Cache-Control: private, no-store`. Storage URLs never reach the browser. Every view and download is audited. |
| Upload validation | Implemented, tested | Checks file signature (PDF; CSV for imports), size limit (4 MB on Vercel because of the function body limit), and rejects PDFs with JavaScript, launch actions, embedded files or encryption, plus the EICAR test signature. |
| Malware scanning | Partial | No malware engine is connected. `SCANNER_URL` can point at an external scanning service. Until one is set, screening is the structural checks above only. Files stay quarantined until screening finishes. |
| Logs free of borrower data | Implemented | Audit metadata drops keys that look like text, values or secrets. Job and action errors are reduced to type plus message. Errors shown to users are generic. Not verified against Vercel runtime logs by a reviewer. |
| Untrusted document text | Implemented, tested | Extraction only creates drafts. It can't approve, activate, edit or delete records, and it has no tool access. Instruction-like text is masked and flagged. Model output (when enabled) is schema-validated and grounded: any value without a verbatim quote on the cited page is dropped. |
| AI provider approval | Implemented | Off by default. The administrator chooses a provider and a model from `AI_APPROVED_MODELS`, confirms the institution approved it, and sets a cap on characters sent per call. Only covenant-relevant pages are sent. See `docs/AI_PROVIDERS.md`. |
| Real data kept out of demo | Procedural | The seed refuses to run unless DEMO_MODE=true. All demo files are generated by `demo-data/generate.py` and marked synthetic on every page. |

## Audit, retention and recovery

| Control | Status | Notes |
| --- | --- | --- |
| Append-only audit history | Implemented, tested | Triggers block UPDATE, DELETE and TRUNCATE. The request role has INSERT and SELECT only. Events are hash-chained, and the chain is checked in tests and on the admin page. |
| Audit coverage | Implemented | Covers document upload, screening, processing, page views and downloads; edits; flag resolutions; submissions and approvals; input entry and validation; overrides; test runs; breach and default actions; alert reviews; role, grant and access changes; settings; legal holds; exports; sign-ins (SSO and demo). |
| Audit export | Implemented, tested | Separate `audit.export` permission. CSV is scoped to the user's institution and loans, neutralizes formula injection, and the export itself is audited. |
| Retention settings | Partial | Retention years are stored per institution. **No automated deletion job runs.** |
| Legal holds | Partial | Holds can be placed and released, with an audit record. Because nothing deletes data yet, a hold has nothing to block. Any future deletion job must check holds first. |
| Controlled deletion | Not implemented | Needs a reviewed design: who may delete, hold checks, Blob deletion and audit. |
| Backups and restore verification | Provider / not verified | Neon gives point-in-time restore within the plan's history window, and Blob has its own durability. **No restore test has been run.** Schedule one. |

## Processing

| Control | Status | Notes |
| --- | --- | --- |
| Deterministic decimal arithmetic | Implemented, tested | `decimal.js`, 40-digit precision, half-even rounding, no floats. |
| Reproducible results | Implemented, tested | Each result stores the formula, inputs (with sources), threshold, covenant version, mapping, input hash and calculator version. Re-running doesn't duplicate rows, and older results stay stored. |
| Idempotent processing | Implemented, tested | Duplicate files dedupe on SHA-256; drafts, inputs, alerts and jobs dedupe on keys. |
| Background jobs | Implemented | Postgres-backed queue with `SKIP LOCKED` and retries. Jobs run right after an action (`after()`) and from a daily Vercel Cron. No dedicated worker. A Hobby plan runs cron once a day. |

## Not done, and needs review before onboarding real data

1. Penetration test and code review by the institution's security team.
2. A real IdP integration test (OIDC, MFA claims) and a SAML decision.
3. A malware scanning service (`SCANNER_URL`).
4. Provider due diligence (Vercel, Neon, and any AI provider): data residency, subprocessors, retention and breach notification terms.
5. Retention and deletion design, legal-hold enforcement, and a restore test.
6. Data classification review of what reaches Vercel logs and analytics.
7. Uploads larger than 4 MB, which need direct-to-Blob client uploads. Not built.
8. Rate limiting on sign-in and upload routes.
