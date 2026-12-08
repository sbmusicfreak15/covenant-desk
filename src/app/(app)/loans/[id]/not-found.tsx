import Link from "next/link";

export default function LoanNotFound() {
  return (
    <div className="card empty">
      <strong>Loan not found</strong>
      <p style={{ margin: "4px 0 16px" }}>It does not exist, or it is outside the portfolios and loans you are assigned to.</p>
      <Link className="btn" href="/portfolio">Back to portfolio</Link>
    </div>
  );
}
