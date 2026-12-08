import Link from "next/link";
import type { Citation } from "@/db/schema";

/** Signature detail: a citation chip that opens the cited page in the source panel. */
export function Cite({ c, label, base, active }: { c?: Citation | null; label?: string; base: string; active?: boolean }) {
  if (!c) return <span className="cite none" title="No supporting text found; left blank">no source</span>;
  const sep = base.includes("?") ? "&" : "?";
  const href = `${base}${sep}src=${c.documentId}&p=${c.page}&s=${c.start}&e=${c.end}`;
  return (
    <Link className="cite" href={href} scroll={false} aria-current={active ? "true" : undefined} title={c.quote}>
      {label ?? `p.${c.page}`}
    </Link>
  );
}

export function clauseLabel(ref: string | null | undefined, page: number | null | undefined) {
  const short = ref ? ref.replace(/^Section /, "§") : "";
  return [short, page ? `p.${page}` : ""].filter(Boolean).join(" · ");
}
