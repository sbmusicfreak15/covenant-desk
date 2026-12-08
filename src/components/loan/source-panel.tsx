import Link from "next/link";
import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import type { Ctx } from "@/auth/context";
import { getDocumentPage } from "@/services/documents";

type Props = { ctx: Ctx; docId: string; page: number; start?: number; end?: number; quote?: string; closeHref: string; pageHref: (p: number) => string };

/** Moment 1: the cited page, set as paper, with the supporting text marked. */
export async function SourcePanel({ ctx, docId, page, start, end, quote, closeHref, pageHref }: Props) {
  let data: Awaited<ReturnType<typeof getDocumentPage>> | null = null;
  try {
    data = await getDocumentPage(ctx, docId, page);
  } catch {
    data = null;
  }
  if (!data) {
    return (
      <aside className="source" aria-label="Source document">
        <div className="source-head"><span className="title">Source unavailable</span><Link className="btn ghost sm" href={closeHref} scroll={false}><X aria-hidden="true" /><span className="sr-only">Close</span></Link></div>
        <div className="empty"><strong>You cannot open this document</strong>It may belong to a loan you are not assigned to.</div>
      </aside>
    );
  }
  const { doc, page: p } = data;
  const text = p?.text ?? "";
  let s = start ?? -1;
  let e = end ?? -1;
  if ((s < 0 || e <= s) && quote) {
    s = text.indexOf(quote);
    e = s >= 0 ? s + quote.length : -1;
  }
  const valid = s >= 0 && e > s && e <= text.length;
  const total = doc.pageCount ?? 1;
  return (
    <aside className="source" aria-label="Source document">
      <div className="source-head">
        <div style={{ minWidth: 0 }}>
          <div className="title">{doc.title}</div>
          <div className="mono muted">Page {page} of {total}{p?.ocr ? " · read by OCR" : ""}</div>
        </div>
        <Link className="btn ghost sm" href={closeHref} scroll={false} aria-label="Close source panel"><X aria-hidden="true" /></Link>
      </div>
      <div className="source-body">
        {doc.status === "quarantined" || doc.status === "rejected" ? (
          <div className="empty"><strong>Not available</strong>This file has not cleared upload screening.</div>
        ) : !p ? (
          <div className="empty"><strong>No text on this page</strong>Open the original file to view it.</div>
        ) : (
          <div className="paper" lang="en">
            {valid ? (
              <>
                {text.slice(0, s)}
                <mark id="cited">{text.slice(s, e)}</mark>
                {text.slice(e)}
              </>
            ) : text}
            <span className="pageno">{page}</span>
          </div>
        )}
      </div>
      <div className="source-foot">
        <div className="row">
          {page > 1 ? <Link className="btn sm" href={pageHref(page - 1)} scroll={false}><ChevronLeft aria-hidden="true" />Previous</Link> : null}
          {page < total ? <Link className="btn sm" href={pageHref(page + 1)} scroll={false}>Next<ChevronRight aria-hidden="true" /></Link> : null}
        </div>
        <a className="btn sm" href={`/api/documents/${doc.id}/file#page=${page}`} target="_blank" rel="noopener noreferrer">
          <ExternalLink aria-hidden="true" />Original PDF
        </a>
      </div>
    </aside>
  );
}
