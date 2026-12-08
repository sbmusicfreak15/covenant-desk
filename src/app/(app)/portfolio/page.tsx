import Link from "next/link";
import { requireCtx } from "@/auth/session";
import { portfolioRows, reviewQueue } from "@/services/queries";
import { PortfolioTable, type PortfolioRow } from "@/components/portfolio-table";
import { Status } from "@/components/status";
import { fmtMetric, formatDate } from "@/components/format";
import { Notices, one, type SP } from "@/components/notices";
import { withTenant } from "@/db/client";
import { covenants } from "@/db/schema";
import { inArray } from "drizzle-orm";

export const dynamic = "force-dynamic";

const METRIC: Record<string, string> = { dscr_min: "DSCR", leverage_max: "Leverage", liquidity_min: "Liquidity" };
const RANK: Record<string, number> = { potential_breach: 5, insufficient_evidence: 4, approaching: 3, waived: 2, resolved: 1, compliant: 0 };

export default async function PortfolioPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const ctx = await requireCtx();
  const rows = await portfolioRows(ctx);
  const queue = await reviewQueue(ctx);
  const covIds = rows.flatMap((r) => r.latest.map((t) => t.covenantId));
  const units = new Map((covIds.length
    ? await withTenant(ctx.institutionId, (tx) => tx.select({ id: covenants.id, unit: covenants.thresholdUnit }).from(covenants).where(inArray(covenants.id, covIds)))
    : []).map((c) => [c.id, c.unit]));

  const data: PortfolioRow[] = rows.map((r) => {
    const worst = [...r.latest].sort((a, b) => (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0))[0];
    const resultText = worst
      ? `${METRIC[worst.covenantKey] ?? worst.covenantKey} ${fmtMetric(worst.result, units.get(worst.covenantId))} vs ${worst.comparator === ">=" ? "min" : "max"} ${fmtMetric(worst.threshold, units.get(worst.covenantId))} · ${formatDate(worst.periodEnd)}`
      : "No tests yet";
    return {
      id: r.loan.id, borrower: r.borrower.name, reference: r.loan.reference, facility: r.loan.facility, analyst: r.analyst ?? "Unassigned",
      nextDue: r.nextDue, nextDueLabel: r.nextDue ? formatDate(r.nextDue) : "None pending", overdue: r.overdue, status: r.status,
      statusNode: <Status value={r.status} />, resultText, openAlerts: r.openAlerts,
    };
  });

  const counts = {
    breach: rows.filter((r) => r.status === "potential_breach").length,
    overdue: rows.filter((r) => r.overdue > 0).length,
    approvals: queue.approvals.filter((a) => a.requestedBy !== ctx.userId).length,
    alerts: rows.filter((r) => r.openAlerts > 0).length,
  };
  const filter = one(sp.filter) ?? "all";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Portfolio</h1>
          <p>{rows.length} loans you can access. Results are from the latest tested quarter.</p>
        </div>
      </div>
      <Notices sp={sp} />
      {rows.length === 0 ? (
        <div className="card empty"><strong>No loans assigned to you</strong>An administrator grants access by portfolio or by loan.</div>
      ) : (
        <>
          <div className="attention" aria-label="Needs attention">
            <Link href="/portfolio?filter=potential_breach" aria-pressed={filter === "potential_breach"}>
              <span className="label">Potential breaches</span><span className={`figure ${counts.breach ? "" : "zero"}`}>{counts.breach}</span>
            </Link>
            <Link href="/portfolio?filter=reporting_overdue" aria-pressed={filter === "reporting_overdue"}>
              <span className="label">Loans with overdue reporting</span><span className={`figure ${counts.overdue ? "" : "zero"}`}>{counts.overdue}</span>
            </Link>
            <Link href="/review">
              <span className="label">Awaiting your approval or review</span><span className={`figure ${counts.approvals ? "" : "zero"}`}>{counts.approvals}</span>
            </Link>
            <Link href="/watchlist">
              <span className="label">Loans with open alerts</span><span className={`figure ${counts.alerts ? "" : "zero"}`}>{counts.alerts}</span>
            </Link>
          </div>
          <PortfolioTable key={filter} rows={data} initialFilter={filter} />
        </>
      )}
    </>
  );
}
