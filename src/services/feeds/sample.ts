import { readFile } from "node:fs/promises";
import path from "node:path";
import { findBreachDisclosure } from "./edgar";
import type { BorrowerRef, FeedItem, FeedProvider, FeedSource } from "./types";

type Raw = {
  provider: string; source: FeedSource; id: string; borrower: string; entityName: string; cik?: string; form?: string; items?: string[];
  title: string; publishedAt: string; url: string | null; excerpt: string; topic: string;
};

/** Labeled sample provider used where live credentials or licensing are not available
 * (news, transcripts, market data, and demo EDGAR events for fictional issuers). */
export class SampleFeedProvider implements FeedProvider {
  readonly isSample = true;
  constructor(readonly name: string, readonly source: FeedSource, private file = path.join(process.cwd(), "demo-data/feeds/sample-feed.json")) {}

  async fetchFor(b: BorrowerRef, since: string): Promise<FeedItem[]> {
    const raw = JSON.parse(await readFile(this.file, "utf8")) as { items: Raw[] };
    return raw.items
      .filter((i) => i.provider === this.name && i.borrower === b.name && i.publishedAt >= since)
      .map((i) => ({
        provider: i.provider, source: i.source, isSample: true, id: i.id, title: i.title, url: i.url, publishedAt: i.publishedAt,
        entityName: i.entityName, cik: i.cik ?? null, form: i.form ?? null, items: i.items ?? [], excerpt: i.excerpt, topic: i.topic,
        disclosesBreach: i.source === "edgar" && Boolean(findBreachDisclosure(i.excerpt)),
      }));
  }
}

export const SAMPLE_PROVIDERS = [
  new SampleFeedProvider("sample-edgar", "edgar"),
  new SampleFeedProvider("sample-news", "news"),
  new SampleFeedProvider("sample-transcripts", "transcript"),
  new SampleFeedProvider("sample-market", "market"),
];
