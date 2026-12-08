# Covenant Desk

Commercial loan covenant monitoring for banks, credit unions and private credit lenders.
Covenant Desk reads signed loan agreements into a reviewable covenant register, requires
independent approval before anything is monitored, tests compliance from approved figures,
tracks reporting deadlines, and watches public sources for developments worth an analyst's
attention.

**This repository runs on synthetic data only.** Every borrower, person, document and figure
in `demo-data/` is fictional.

## Stack

- Next.js 16 (App Router, server actions), TypeScript
- PostgreSQL (Neon in production) with Drizzle ORM, row-level security per institution
- Vercel Blob, private store, for documents
- Postgres-backed job queue for screening, OCR, extraction and feed polling
- `unpdf` for PDF text, `tesseract.js` + `@napi-rs/canvas` for OCR of scanned pages
- `decimal.js` for calculations, `jose` for sessions, `openid-client` for OIDC SSO
- Vitest; GitHub Actions runs typecheck, tests against Postgres 17, and a production build

## Run locally

Requirements: Node 22, PostgreSQL 15+.

```bash
npm install
cp .env.example .env.local        # set DATABASE_URL and SESSION_SECRET
export $(grep -v '^#' .env.local | xargs)
npm run db:migrate
DEMO_MODE=true npm run db:seed    # loads the synthetic loans through the real pipeline
npm run dev                       # http://localhost:3000, choose a demo account
```

Without Blob credentials, files go to `./.local-storage`.

Tests (need `DATABASE_URL`; they drop and recreate the `public` schema of that database, so
point them at a throwaway database):

```bash
APP_AS_OF=2026-12-07 npm test
```

## Deploy (Vercel)

1. Connect Neon (Storage → Neon) and a **private** Blob store (Storage → Blob → Private) to
   the project for Production and Preview.
2. Set `SESSION_SECRET` and `CRON_SECRET` (sensitive). Optionally set `SEC_USER_AGENT`.
3. `DEMO_MODE=true` loads the demo on build. `npm run build` applies migrations, seeds
   when DEMO_MODE is on and storage works, then builds.

See `docs/HANDOFF.md` for what is live and what is a demo adapter, and
`docs/CONTROLS.md` for the status of each control.

## Demo walkthrough

Sign in as **Priya Raman** (analyst) and open the portfolio:

1. **Coastal Freight**: Q3 2026 DSCR 1.10× against a 1.25× minimum. Open Tests to see the
   worksheet, the formula, every input with its source page, and the clause chip that opens
   §7.1(a) beside it. The Q3 compliance certificate is overdue (Reporting).
2. Sign in as **Dana Okafor** (approver). The Review queue holds the breach determination
   Priya proposed; confirm it with a notice date to set the cure deadline. Priya cannot.
3. **Meridian Health**: History compares leverage v1 (4.00×) with v2 (4.50×, effective
   July 1, 2026) and shows the conflicting effective-date flag that was resolved. The Q2
   liquidity miss is Waived by a time-limited waiver; the Q3 result computed before the
   amendment is kept and reproducible.
4. **Alder Ridge**: Compliant, with a grouped public-filing alert on its parent issuer
   (labeled sample feed) that does not change covenant status.
5. Sign in as **Grace Lin** (borrower) to upload the requested Q3 certificate
   (`demo-data/files/coastal-freight-q3-2026-compliance-certificate.pdf`) and see the receipt.
6. Try `demo-data/files/injection-test-amendment.pdf` as an amendment: it is flagged, and
   nothing changes. Try the scanned certificate to exercise OCR.
7. **Tom Alvarez** (auditor) can export the hash-chained audit history.
