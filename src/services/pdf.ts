import { normalizeWhitespace } from "./extraction/sanitize";

export type ExtractedPage = { page: number; text: string; ocr: boolean };

const MIN_TEXT_CHARS = 40;

/** Extracts per-page text. Pages without a text layer (scans) go through OCR. */
export async function extractPdfPages(buf: Buffer, opts: { ocr?: boolean } = {}): Promise<ExtractedPage[]> {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = (Array.isArray(text) ? text : [text]).map((t, i) => ({ page: i + 1, text: normalizeWhitespace(t), ocr: false }));
  const needOcr = pages.filter((p) => p.text.replace(/SYNTHETIC DOCUMENT.*?ONLY|Page \d+ of \d+/g, "").trim().length < MIN_TEXT_CHARS);
  const ocrEnabled = opts.ocr ?? process.env.OCR_ENABLED !== "false";
  if (needOcr.length && ocrEnabled) {
    const { createWorker } = await import("tesseract.js");
    let workerError: unknown = null;
    const worker = await createWorker("eng", 1, {
      cachePath: process.env.OCR_CACHE_DIR ?? "/tmp/tesseract",
      errorHandler: (e: unknown) => { workerError = e; },
    });
    try {
      // Loan documents are single-column text; treating the page as one block keeps lines in reading order.
      await worker.setParameters({ tessedit_pageseg_mode: "6" as never, preserve_interword_spaces: "1" });
      const { renderPageAsImage } = await import("unpdf");
      for (const p of needOcr) {
        const doc = await getDocumentProxy(new Uint8Array(buf));
        const img = await renderPageAsImage(doc, p.page, { canvasImport: () => import("@napi-rs/canvas"), scale: 2 });
        const { data } = await worker.recognize(Buffer.from(img as Uint8Array));
        if (workerError) throw new Error("OCR worker failed");
        p.text = normalizeWhitespace(data.text);
        p.ocr = true;
      }
    } finally {
      await worker.terminate();
    }
  }
  return pages;
}
