export type FeedSource = "edgar" | "news" | "transcript" | "market";

export type FeedItem = {
  provider: string;
  source: FeedSource;
  isSample: boolean;
  id: string;
  title: string;
  url: string | null;
  publishedAt: string | null;
  entityName: string;
  cik?: string | null;
  form?: string | null;
  items?: string[];
  excerpt: string | null;
  topic: string;
  /** Explicit disclosure of a covenant breach, default or waiver in a filing. */
  disclosesBreach: boolean;
};

export type BorrowerRef = {
  id: string;
  name: string;
  cik: string | null;
  cikStatus: "none" | "unconfirmed" | "confirmed";
  publicRelationship: "issuer" | "subsidiary" | null;
  publicIssuerName: string | null;
  publicFeed: "none" | "edgar" | "sample";
};

/** A source of public information. Live providers need credentials or licensing; where those
 * are absent the app uses labeled sample providers with the same interface. */
export interface FeedProvider {
  readonly name: string;
  readonly source: FeedSource;
  readonly isSample: boolean;
  fetchFor(borrower: BorrowerRef, since: string): Promise<FeedItem[]>;
}
