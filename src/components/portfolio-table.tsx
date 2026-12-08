"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";

export type PortfolioRow = {
  id: string; borrower: string; reference: string; facility: string; analyst: string; nextDue: string | null; nextDueLabel: string;
  overdue: number; status: string; statusNode: React.ReactNode; resultText: string; openAlerts: number;
};

const FILTERS = [
  { key: "all", label: "All loans" },
  { key: "potential_breach", label: "Potential breach" },
  { key: "reporting_overdue", label: "Reporting overdue" },
  { key: "approaching", label: "Approaching threshold" },
  { key: "alerts", label: "Open alerts" },
] as const;

export function PortfolioTable({ rows, initialFilter }: { rows: PortfolioRow[]; initialFilter: string }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState(initialFilter);
  const [analyst, setAnalyst] = useState("all");
  const search = useRef<HTMLInputElement>(null);
  const analysts = useMemo(() => [...new Set(rows.map((r) => r.analyst))].sort(), [rows]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const shown = rows.filter((r) => {
    if (q && !`${r.borrower} ${r.reference} ${r.analyst}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (analyst !== "all" && r.analyst !== analyst) return false;
    if (filter === "potential_breach") return r.status === "potential_breach";
    if (filter === "reporting_overdue") return r.overdue > 0;
    if (filter === "approaching") return r.status === "approaching";
    if (filter === "alerts") return r.openAlerts > 0;
    return true;
  });

  return (
    <div className="card">
      <div className="spread" style={{ padding: 12, borderBottom: "1px solid var(--hairline)" }}>
        <div className="row">
          <div className="search">
            <Search aria-hidden="true" />
            <input ref={search} className="input" type="search" placeholder="Search" aria-label="Search borrowers, loan numbers and analysts" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <span className="kbd" aria-hidden="true">/</span>
        </div>
        <div className="row">
          <select className="input" aria-label="Filter by result" value={filter} onChange={(e) => setFilter(e.target.value)}>
            {FILTERS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
          <select className="input" aria-label="Filter by analyst" value={analyst} onChange={(e) => setAnalyst(e.target.value)}>
            <option value="all">All analysts</option>
            {analysts.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </div>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th scope="col">Borrower</th>
              <th scope="col">Analyst</th>
              <th scope="col">Next reporting deadline</th>
              <th scope="col">Latest covenant result</th>
              <th scope="col" className="num">Open alerts</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link className="row-link" href={`/loans/${r.id}`}>{r.borrower}</Link>
                  <span className="sub mono">{r.reference} · {r.facility}</span>
                </td>
                <td>{r.analyst}</td>
                <td>
                  <span className="tabular">{r.nextDueLabel}</span>
                  {r.overdue ? <span className="sub" style={{ color: "var(--amber)" }}>{r.overdue} overdue</span> : null}
                </td>
                <td>{r.statusNode}<span className="sub">{r.resultText}</span></td>
                <td className="num">{r.openAlerts || <span className="muted">0</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 ? <div className="empty"><strong>No loans match</strong>Clear the search or filters to see the full portfolio.</div> : null}
      </div>
    </div>
  );
}
