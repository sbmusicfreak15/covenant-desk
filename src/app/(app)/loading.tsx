export default function Loading() {
  return (
    <div aria-busy="true" aria-live="polite" className="stack-12" style={{ maxWidth: 720 }}>
      <span className="sr-only">Loading</span>
      <div className="skeleton" style={{ width: 220, height: 24 }} />
      <div className="skeleton" style={{ width: "60%" }} />
      <div className="card card-pad stack-12">
        {Array.from({ length: 6 }).map((_, i) => <div key={i} className="skeleton" style={{ width: `${90 - i * 8}%` }} />)}
      </div>
    </div>
  );
}
