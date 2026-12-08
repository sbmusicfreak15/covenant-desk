import type { BorrowerRef, FeedItem, FeedProvider } from "./types";

// 8-K items that usually warrant credit review.
export const EDGAR_ITEM_REASONS: Record<string, string> = {
  "1.01": "Entry into a material agreement",
  "1.02": "Termination of a material agreement",
  "1.03": "Bankruptcy or receivership",
  "2.03": "New direct financial obligation",
  "2.04": "Triggering event that accelerates or increases an obligation",
  "2.05": "Costs of exit or disposal activities",
  "2.06": "Material impairment",
  "3.01": "Delisting or failure to meet listing standards",
  "4.01": "Change in auditor",
  "4.02": "Non-reliance on previously issued financial statements",
  "5.02": "Departure or appointment of officers or directors",
};
const WATCH_FORMS = new Set(["8-K", "8-K/A", "10-Q", "10-K", "NT 10-Q", "NT 10-K"]);
const BREACH_RE = /[^.]{0,200}\b(?:not in compliance with|failed to comply with|breach(?:ed)? of|event of default under|waiver of)\b[^.]{0,200}\bcovenants?\b[^.]{0,120}\.|[^.]{0,200}\bcovenants?\b[^.]{0,200}\b(?:breach|event of default|not in compliance|waiver)\b[^.]{0,120}\./i;

export function padCik(cik: string) {
  const digits = cik.replace(/\D/g, "");
  if (!digits || digits.length > 10) throw new Error("Invalid CIK");
  return digits.padStart(10, "0");
}

export function findBreachDisclosure(text: string): string | null {
  const m = text.replace(/\s+/g, " ").match(BREACH_RE);
  return m ? m[0].trim().slice(0, 600) : null;
}

function htmlToText(html: string) {
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'").replace(/\s+/g, " ");
}

type Submissions = {
  name: string;
  filings: { recent: { accessionNumber: string[]; form: string[]; filingDate: string[]; primaryDocument: string[]; items: string[] } };
};

/** Live SEC EDGAR provider. Uses the public submissions API; SEC asks for a descriptive
 * User-Agent with contact details (SEC_USER_AGENT) and at most 10 requests per second. */
export class EdgarProvider implements FeedProvider {
  readonly name = "sec-edgar";
  readonly source = "edgar" as const;
  readonly isSample = false;
  constructor(private userAgent: string, private fetchImpl: typeof fetch = fetch) {}

  async fetchFor(b: BorrowerRef, since: string): Promise<FeedItem[]> {
    if (!b.cik || b.cikStatus !== "confirmed") return [];
    const cik = padCik(b.cik);
    const res = await this.fetchImpl(`https://data.sec.gov/submissions/CIK${cik}.json`, {
      headers: { "User-Agent": this.userAgent, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`EDGAR returned ${res.status}`);
    const data = (await res.json()) as Submissions;
    const r = data.filings.recent;
    const out: FeedItem[] = [];
    for (let i = 0; i < r.accessionNumber.length && out.length < 20; i++) {
      if (r.filingDate[i] < since || !WATCH_FORMS.has(r.form[i])) continue;
      const items = (r.items[i] || "").split(",").map((s) => s.trim()).filter(Boolean);
      const isNotable = r.form[i].startsWith("NT ") || items.some((it) => it in EDGAR_ITEM_REASONS);
      if (r.form[i].startsWith("8-K") && !isNotable) continue;
      const acc = r.accessionNumber[i];
      const url = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${acc.replace(/-/g, "")}/${r.primaryDocument[i]}`;
      let excerpt: string | null = null;
      let disclosesBreach = false;
      if (r.form[i].startsWith("8-K") || r.form[i].startsWith("NT ")) {
        try {
          const doc = await this.fetchImpl(url, { headers: { "User-Agent": this.userAgent } });
          if (doc.ok) {
            const text = htmlToText((await doc.text()).slice(0, 2_000_000));
            const breach = findBreachDisclosure(text);
            disclosesBreach = Boolean(breach);
            excerpt = breach ?? text.slice(0, 400).trim();
          }
        } catch {
          excerpt = null;
        }
      }
      out.push({
        provider: this.name, source: "edgar", isSample: false, id: acc, url, publishedAt: r.filingDate[i], entityName: data.name, cik,
        form: r.form[i], items,
        title: `Form ${r.form[i]}${items.length ? `: ${items.map((it) => EDGAR_ITEM_REASONS[it] ?? `Item ${it}`).join("; ")}` : ""}`,
        excerpt, topic: `edgar:${acc}`, disclosesBreach,
      });
    }
    return out;
  }
}
