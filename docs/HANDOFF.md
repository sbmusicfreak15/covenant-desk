# Handoff: Covenant Desk v0.1 (synthetic demo)

## Where things are

| Item | Location |
| --- | --- |
| Code | github.com/sbmusicfreak15/covenant-desk (private). Working branch `work/v1`; `main` is production |
| Hosting | Vercel project `covenant-desk` |
| Database | Neon Postgres, connected through the Vercel integration (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`) |
| Files | Private Vercel Blob store, authenticated with Vercel OIDC (`BLOB_STORE_ID`) |
| Secrets set by the owner | `SESSION_SECRET`, `CRON_SECRET` |
| Plain settings | `DEMO_MODE=true`, `STORAGE_DRIVER=blob` |

Preview and production use the same Neon database unless Neon preview branching is turned on. While `DEMO_MODE=true`, the build re-creates the database only when every institution in it is a demo institution and the demo data version has changed (`SEED_VERSION` in `src/seed/seed.ts`).

## Live, demo adapter, or not built

| Capability | Status |
| --- | --- |
| Upload, private storage, screening, quarantine | **Live.** Structural screening only; no malware engine connected (`SCANNER_URL`) |
| Text PDF extraction (`unpdf`) | **Live** |
| OCR of scanned PDFs (`tesseract.js`) | **Live.** Verified in CI and on the Vercel preview with a scanned certificate. Language data downloads on first use, so the first OCR job on a cold function takes longer |
| Covenant extraction | **Live, deterministic** (`pattern-v1`). Tuned to common middle-market drafting; the synthetic agreements follow that form. Real agreements will produce more blanks and flags |
| AI-assisted extraction | **Built, off.** Needs an approved provider, the admin toggle, and `AI_GATEWAY_API_KEY`/OIDC. Model ids in `AI_APPROVED_MODELS` need confirming against the AI Gateway catalogue |
| Review, independent approval, amendments, waivers, tests, breaches, reporting calendar, audit, export | **Live** |
| SEC EDGAR | **Live integration code** (submissions API, 8-K items, breach-disclosure detection). Runs only for borrowers with a confirmed CIK and `SEC_USER_AGENT` set. The demo borrowers are fictional, so the demo shows the **sample** EDGAR feed. Not exercised against sec.gov from this build |
| News, earnings transcripts, market data | **Demo adapters** (labeled "Sample feed, not live" in the UI) behind the same provider interface |
| OIDC SSO with MFA check | **Built, not tested** against a real identity provider |
| SAML | **Not built** (use OIDC or an OIDC/SAML broker) |
| Demo sign-in | **Demo only**, gated by `DEMO_MODE` and the institution's demo flag |
| Background jobs | Postgres queue, run right after actions and by a daily Vercel Cron (`/api/cron/daily`, protected by `CRON_SECRET`) |
| Retention and controlled deletion | Settings and legal holds stored; **no deletion job** |
| Uploads over 4 MB | **Not supported** on Vercel (function body limit); needs direct-to-Blob uploads |

## Verified

- GitHub Actions: typecheck, 43 tests against Postgres 17, production build. All passing.
- The tests cover the acceptance criteria. Other institutions are isolated by id, link, search, export and background job, plus raw RLS. Analysts can't self-approve, and borrowers see only their own requests. 1.10× DSCR against a 1.25× minimum gives Potential Breach with citations, and missing inputs give Insufficient Evidence. Amendment and waiver dates apply correctly, and earlier results reproduce. Reprocessing doesn't duplicate anything. Injected instructions change nothing.
- Vercel preview: migrations and seed ran on Neon with private Blob. Checked by hand: portfolio, the loan workspace (register, source panel, tests worksheet, history diff), review queue, watchlist, admin, a borrower upload processed end to end, and an OCR upload.
- Found and fixed on the preview: tesseract's worker files were missing from the Vercel bundle, and a crashed job could leave a document stuck. Dead jobs are now marked failed and the document can be retried.

## Controls that need verification before real data

See `docs/CONTROLS.md` for the full list. In short: penetration test and code review; real IdP and MFA test; a malware scanning service; provider due diligence (Vercel, Neon, any AI provider); retention and deletion design with legal-hold enforcement; a backup restore test; log review; rate limiting; large-file uploads; turning `DEMO_MODE` off and separating the database from the demo.

No compliance certification (SOC 2, GLBA or otherwise) is claimed.
