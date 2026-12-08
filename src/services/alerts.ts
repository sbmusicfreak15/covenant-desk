import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { systemDb, withTenant } from "@/db/client";
import { alerts, borrowers, loans, users, type AlertStatus } from "@/db/schema";
import { accessibleLoanIds, assertPerm, type Ctx } from "@/auth/context";
import { NotFoundError, ValidationError } from "@/auth/errors";
import { addDays } from "@/domain/periods";
import { audit } from "./audit";
import { EdgarProvider, EDGAR_ITEM_REASONS } from "./feeds/edgar";
import { SAMPLE_PROVIDERS } from "./feeds/sample";
import type { BorrowerRef, FeedItem, FeedProvider } from "./feeds/types";
import { asOfDate } from "./reporting";
import { institutions } from "@/db/schema";

export function providersFor(b: BorrowerRef): FeedProvider[] {
  if (b.publicFeed === "none") return [];
  if (b.publicFeed === "sample") return SAMPLE_PROVIDERS;
  const ua = process.env.SEC_USER_AGENT;
  return ua ? [new EdgarProvider(ua)] : [];
}

function reasonFor(item: FeedItem, b: BorrowerRef): string {
  if (item.disclosesBreach) {
    return "The filing explicitly discloses a covenant breach, default or waiver. The disclosure is preserved here; review it against the governing agreement. Covenant status is unchanged until an analyst confirms a finding.";
  }
  const base =
    item.source === "edgar"
      ? item.items?.length
        ? `Form ${item.form} reports ${item.items.map((i) => EDGAR_ITEM_REASONS[i]?.toLowerCase() ?? `item ${i}`).join(" and ")}`
        : `New ${item.form} filing`
      : item.source === "market"
        ? "Unusual market move in the issuer's securities"
        : item.source === "transcript"
          ? "Management commentary relevant to credit quality"
          : "News coverage that may affect credit quality";
  const rel = b.publicRelationship === "subsidiary" ? ` at the borrower's public parent (${b.publicIssuerName ?? item.entityName})` : "";
  return `${base}${rel}. Risk signal only; covenant status is unchanged.`;
}

/** Polls public sources for one institution's borrowers and records deduplicated alerts. */
export async function pollFeeds(institutionId: string, opts: { since?: string; providers?: (b: BorrowerRef) => FeedProvider[] } = {}) {
  const since = opts.since ?? addDays(asOfDate(), -90);
  const actor = { system: true as const, institutionId, label: "Public source monitor" };
  const list = await withTenant(institutionId, (tx) => tx.select().from(borrowers).where(eq(borrowers.institutionId, institutionId)));
  let created = 0;
  const errors: string[] = [];
  for (const b of list) {
    for (const p of (opts.providers ?? providersFor)(b)) {
      let items: FeedItem[] = [];
      try {
        items = await p.fetchFor(b, since);
      } catch (err) {
        errors.push(`${p.name}: ${(err as Error).message.slice(0, 120)}`);
        continue;
      }
      await withTenant(institutionId, async (tx) => {
        const [loan] = await tx.select({ id: loans.id }).from(loans).where(eq(loans.borrowerId, b.id)).limit(1);
        for (const item of items) {
          const dedupeKey = `${item.provider}:${item.id}`;
          const groupKey = `${b.id}:${item.topic}`;
          const needsReview = b.publicRelationship === "subsidiary" || item.source !== "edgar";
          const [row] = await tx.insert(alerts).values({
            institutionId, borrowerId: b.id, loanId: loan?.id ?? null, source: item.source, provider: item.provider, isSample: item.isSample,
            signalType: item.disclosesBreach ? "breach_disclosure" : "risk_signal", title: item.title.slice(0, 300), url: item.url,
            publishedAt: item.publishedAt, matchedEntity: item.entityName,
            matchBasis: item.cik
              ? `CIK ${item.cik}${b.publicRelationship === "subsidiary" ? ` (public parent of ${b.name})` : ""}, confirmed by an analyst`
              : `Name match on "${item.entityName}"`,
            matchNeedsReview: needsReview, excerpt: item.excerpt?.slice(0, 1200) ?? null, reason: reasonFor(item, b), dedupeKey, groupKey,
          }).onConflictDoNothing().returning({ id: alerts.id });
          if (!row) continue;
          created++;
          await audit(tx, actor, { action: "alert.created", entityType: "alert", entityId: row.id, loanId: loan?.id ?? null, metadata: { provider: item.provider, sample: item.isSample, group: item.topic } });
        }
        // Related alerts share a group; the earliest is primary and carries the count.
        const group = await tx.select().from(alerts).where(eq(alerts.borrowerId, b.id));
        const byGroup = new Map<string, typeof group>();
        group.forEach((g) => byGroup.set(g.groupKey, [...(byGroup.get(g.groupKey) ?? []), g]));
        for (const rows of byGroup.values()) {
          rows.sort((x, y) => +x.createdAt - +y.createdAt || x.id.localeCompare(y.id));
          for (const [i, r] of rows.entries()) {
            const count = i === 0 ? rows.length - 1 : 0;
            if (r.relatedCount !== count) await tx.update(alerts).set({ relatedCount: count }).where(eq(alerts.id, r.id));
          }
        }
      });
    }
  }
  return { created, errors };
}

export async function listAlerts(ctx: Ctx, opts: { status?: AlertStatus | "all"; loanId?: string } = {}) {
  assertPerm(ctx, "loan.read");
  return withTenant(ctx.institutionId, async (tx) => {
    const ids = await accessibleLoanIds(tx, ctx);
    if (!ids.length) return [];
    const scoped = opts.loanId ? ids.filter((i) => i === opts.loanId) : ids;
    if (!scoped.length) return [];
    const rows = await tx.select({ alert: alerts, borrowerName: borrowers.name, loanRef: loans.reference })
      .from(alerts).innerJoin(borrowers, eq(borrowers.id, alerts.borrowerId)).leftJoin(loans, eq(loans.id, alerts.loanId))
      .where(and(
        or(inArray(alerts.loanId, scoped), isNull(alerts.loanId)),
        opts.status && opts.status !== "all" ? eq(alerts.status, opts.status) : undefined,
      ))
      .orderBy(alerts.publishedAt);
    return rows.filter((r) => r.alert.loanId && scoped.includes(r.alert.loanId)).reverse();
  });
}

export async function reviewAlert(ctx: Ctx, alertId: string, action: "assign" | "dismiss" | "escalate" | "reopen", note: string, assigneeId?: string) {
  assertPerm(ctx, "alert.manage");
  if ((action === "dismiss" || action === "escalate") && !note?.trim()) throw new ValidationError("Add a note explaining the decision");
  return withTenant(ctx.institutionId, async (tx) => {
    const [a] = await tx.select().from(alerts).where(eq(alerts.id, alertId));
    if (!a || !a.loanId) throw new NotFoundError("Alert not found");
    const ids = await accessibleLoanIds(tx, ctx);
    if (!ids.includes(a.loanId)) throw new NotFoundError("Alert not found");
    let assignedTo = a.assignedTo;
    if (action === "assign") {
      const [u] = await tx.select().from(users).where(eq(users.id, assigneeId ?? ctx.userId));
      if (!u) throw new ValidationError("Unknown assignee");
      assignedTo = u.id;
    }
    const status: AlertStatus = action === "assign" ? "assigned" : action === "dismiss" ? "dismissed" : action === "escalate" ? "escalated" : "open";
    await tx.update(alerts).set({ status, assignedTo, reviewNote: note?.slice(0, 1000) || a.reviewNote, reviewedBy: ctx.userId, reviewedAt: new Date() })
      .where(eq(alerts.id, alertId));
    await audit(tx, ctx, { action: `alert.${action}`, entityType: "alert", entityId: alertId, loanId: a.loanId, reason: note || null });
  });
}

export async function institutionIds() {
  return (await systemDb().select({ id: institutions.id }).from(institutions)).map((r) => r.id);
}
