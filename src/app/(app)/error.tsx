"use client";

export default function ErrorState({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="card empty" role="alert">
      <strong>This page could not load</strong>
      <p style={{ margin: "4px 0 16px" }}>The error was recorded without document content. Try again, or go back to the portfolio.</p>
      <div className="row" style={{ justifyContent: "center" }}>
        <button className="btn" onClick={reset} type="button">Try again</button>
        <a className="btn ghost" href="/portfolio">Portfolio</a>
      </div>
    </div>
  );
}
