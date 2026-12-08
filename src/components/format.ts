import { LINE_ITEMS } from "@/domain/calc";
import { formatDate, quarterLabel } from "@/domain/periods";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function fmtUsd(v: string | number | null | undefined) {
  if (v === null || v === undefined || v === "") return "—";
  return usd.format(Number(v));
}

export function fmtRatio(v: string | number | null | undefined) {
  if (v === null || v === undefined || v === "") return "—";
  return `${Number(v).toFixed(2)}×`;
}

export function fmtMetric(v: string | null | undefined, unit: string | null | undefined) {
  return unit === "usd" ? fmtUsd(v) : fmtRatio(v);
}

export function fmtThreshold(comparator: string | null, threshold: string | null, unit: string | null) {
  if (!comparator || !threshold) return "—";
  return `${comparator === ">=" ? "Min" : "Max"} ${fmtMetric(threshold, unit)}`;
}

export function fmtPct(v: string | null | undefined) {
  if (v === null || v === undefined) return "—";
  const n = Number(v) * 100;
  return `${n > 0 ? "+" : ""}${n.toFixed(1)}%`;
}

export function fmtHeadroom(headroom: string | null, unit: string | null) {
  if (headroom === null) return "—";
  const n = Number(headroom);
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return unit === "usd" ? `${sign}${usd.format(Math.abs(n))}` : `${sign}${Math.abs(n).toFixed(2)}×`;
}

export const lineItem = (k: string) => LINE_ITEMS[k] ?? k;
export { formatDate, quarterLabel };

export function fmtDateTime(d: Date | string | null | undefined) {
  if (!d) return "—";
  const x = typeof d === "string" ? new Date(d) : d;
  return x.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });
}

export function fmtBytes(n: number) {
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

export const METRIC_LABELS: Record<string, string> = { dscr: "DSCR", leverage: "Leverage", liquidity: "Liquidity" };
export const SOURCE_LABELS: Record<string, string> = { edgar: "SEC filing", news: "News", transcript: "Earnings call", market: "Market data" };
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1).replace(/_/g, " ") : s);
