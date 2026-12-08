// Calendar helpers on ISO date strings (YYYY-MM-DD). All dates are calendar dates without
// a time zone; arithmetic is done in UTC to avoid daylight-saving drift.

const MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];

export function parseLongDate(text: string): string | null {
  const m = text.trim().match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const d = new Date(Date.UTC(Number(m[3]), month, Number(m[2])));
  if (d.getUTCMonth() !== month) return null;
  return d.toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function todayISO(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function isQuarterEnd(iso: string): boolean {
  return ["03-31", "06-30", "09-30", "12-31"].includes(iso.slice(5));
}

/** Quarter-end dates in [from, to], inclusive. */
export function quarterEndsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const startYear = Number(from.slice(0, 4)) - 1;
  const endYear = Number(to.slice(0, 4));
  for (let y = startYear; y <= endYear; y++) {
    for (const md of ["03-31", "06-30", "09-30", "12-31"]) {
      const iso = `${y}-${md}`;
      if (iso >= from && iso <= to) out.push(iso);
    }
  }
  return out;
}

export function yearEndsBetween(from: string, to: string): string[] {
  return quarterEndsBetween(from, to).filter((d) => d.endsWith("12-31"));
}

export function quarterLabel(iso: string): string {
  const q = { "03-31": "Q1", "06-30": "Q2", "09-30": "Q3", "12-31": "Q4" }[iso.slice(5)];
  return q ? `${q} ${iso.slice(0, 4)}` : iso;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.slice(0, 10) + "T00:00:00Z");
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
}
