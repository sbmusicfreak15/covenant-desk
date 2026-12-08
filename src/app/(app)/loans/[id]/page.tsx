import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCtx } from "@/auth/session";
import { NotFoundError } from "@/auth/errors";
import { loanWorkspace, type Workspace } from "@/services/queries";
import { Status } from "@/components/status";
import { fmtUsd, formatDate } from "@/components/format";
import { Notices, one, type SP } from "@/components/notices";
import { Register } from "@/components/loan/register";
import { TestsTab } from "@/components/loan/tests-tab";
import { AlertsTab, DocumentsTab, HistoryTab, InputsTab, ReportingTab } from "@/components/loan/tabs";
import { SourcePanel } from "@/components/loan/source-panel";

export const dynamic = "force-dynamic";

const TABS = [
  { key: "register", label: "Covenant register" },
  { key: "tests", label: "Tests" },
  { key: "reporting", label: "Reporting" },
  { key: "inputs", label: "Financial inputs" },
  { key: "documents", label: "Documents" },
  { key: "history", label: "History" },
  { key: "alerts", label: "Public sources" },
] as const;

const UUID = /^[0-9a-f-]{36}$/i;

export default async function LoanPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();
  const ctx = await requireCtx();
  let ws: Workspace;
  try {
    ws = await loanWorkspace(ctx, id);
  } catch (err) {
    if (err instanceof NotFoundError || (err as Error).name === "AuthzError") notFound();
    throw err;
  }
  const tab = TABS.some((t) => t.key === one(sp.tab)) ? one(sp.tab)! : "register";
  const keep = new URLSearchParams({ tab });
  for (const k of ["cov", "test"]) if (one(sp[k])) keep.set(k, one(sp[k])!);
  const tabBase = `/loans/${id}?tab=${tab}`;
  const base = `/loans/${id}?${keep.toString()}`;
  const src = one(sp.src);
  const page = Math.max(1, Number(one(sp.p) ?? 1) || 1);
  const counts: Record<string, number> = {
    register: ws.covenants.filter((c) => c.status === "draft" || c.status === "pending_approval").length,
    tests: ws.tests.filter((t) => t.isCurrent && t.status === "potential_breach").length,
    reporting: ws.obligations.filter((o) => o.status === "overdue").length,
    inputs: ws.inputs.filter((i) => i.status === "pending" || i.status === "pending_approval").length + ws.mappings.filter((m) => m.status === "draft").length,
    alerts: ws.alerts.filter((a) => a.status === "open" || a.status === "assigned").length,
  };

  return (
    <>
      <div className="crumbs"><Link href="/portfolio">Portfolio</Link> / <span className="mono">{ws.loan.reference}</span></div>
      <div className="loan-head">
        <div>
          <h1>{ws.borrower.name}</h1>
          <div className="facts">
            <span><b className="tabular">{fmtUsd(ws.loan.commitment)}</b> {ws.loan.facility.toLowerCase()}</span>
            <span>Analyst <b>{ws.analyst?.name ?? "Unassigned"}</b></span>
            <span>Next deadline <b className="tabular">{ws.summary.nextDue ? formatDate(ws.summary.nextDue) : "None pending"}</b></span>
            <span>Public coverage <b>{ws.borrower.publicFeed === "none" ? "No public coverage" : ws.borrower.publicRelationship === "subsidiary" ? `Parent issuer ${ws.borrower.publicIssuerName}` : "Public issuer"}</b></span>
          </div>
        </div>
        <Status value={ws.summary.status} />
      </div>
      <Notices sp={sp} />
      <nav className="tabs" aria-label="Loan sections">
        {TABS.map((t) => (
          <Link key={t.key} href={`/loans/${id}?tab=${t.key}${src ? `&src=${src}&p=${page}` : ""}`} aria-current={tab === t.key ? "page" : undefined} scroll={false}>
            {t.label}{counts[t.key] ? <span className="count">{counts[t.key]}</span> : null}
          </Link>
        ))}
      </nav>
      <div className={`workspace ${src && UUID.test(src) ? "with-source" : ""}`}>
        <div style={{ minWidth: 0 }}>
          {tab === "register" ? <Register ws={ws} ctx={ctx} base={tabBase} selected={one(sp.cov)} /> : null}
          {tab === "tests" ? <TestsTab ws={ws} ctx={ctx} base={tabBase} selected={one(sp.test)} verify={one(sp.verify) === "1"} /> : null}
          {tab === "reporting" ? <ReportingTab ws={ws} ctx={ctx} base={tabBase} /> : null}
          {tab === "inputs" ? <InputsTab ws={ws} ctx={ctx} base={tabBase} /> : null}
          {tab === "documents" ? <DocumentsTab ws={ws} ctx={ctx} base={tabBase} /> : null}
          {tab === "history" ? <HistoryTab ws={ws} ctx={ctx} base={tabBase} /> : null}
          {tab === "alerts" ? <AlertsTab ws={ws} base={tabBase} /> : null}
        </div>
        {src && UUID.test(src) ? (
          <SourcePanel
            ctx={ctx}
            docId={src}
            page={page}
            start={one(sp.s) ? Number(one(sp.s)) : undefined}
            end={one(sp.e) ? Number(one(sp.e)) : undefined}
            quote={one(sp.q)}
            closeHref={base}
            pageHref={(p) => `${base}&src=${src}&p=${p}`}
          />
        ) : null}
      </div>
    </>
  );
}
