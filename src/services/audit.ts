import { createHash } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { auditEvents } from "@/db/schema";
import type { Ctx } from "@/auth/context";

/** Stable JSON: object keys sorted, so the hash does not depend on how jsonb reorders keys. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export type Actor = Ctx | { system: true; institutionId: string; label: string };

export type AuditInput = {
  action: string;
  entityType: string;
  entityId?: string | null;
  loanId?: string | null;
  reason?: string | null;
  /** Identifiers and statuses only. Never document text, financial values or credentials. */
  metadata?: Record<string, string | number | boolean | null | string[]>;
};

const FORBIDDEN_KEYS = /(text|value|amount|secret|token|password|content|quote)/i;

function scrub(meta: AuditInput["metadata"] = {}) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (FORBIDDEN_KEYS.test(k)) continue;
    out[k] = typeof v === "string" && v.length > 200 ? v.slice(0, 200) : v;
  }
  return out;
}

/** Appends a hash-chained audit event. The table rejects updates and deletes. */
export async function audit(tx: Tx, actor: Actor, input: AuditInput) {
  const institutionId = actor.institutionId;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"audit:" + institutionId}))`);
  const [prev] = await tx.select({ hash: auditEvents.hash }).from(auditEvents)
    .where(eq(auditEvents.institutionId, institutionId)).orderBy(desc(auditEvents.id)).limit(1);
  const actorId = "system" in actor ? null : actor.userId;
  const actorLabel = "system" in actor ? actor.label : `${actor.name} (${actor.role})`;
  const createdAt = new Date();
  const metadata = scrub(input.metadata);
  const body = canonicalJson({
    institutionId, actorId, actorLabel, action: input.action, entityType: input.entityType,
    entityId: input.entityId ?? null, loanId: input.loanId ?? null, reason: input.reason ?? null,
    metadata, createdAt: createdAt.toISOString(), prev: prev?.hash ?? null,
  });
  const hash = createHash("sha256").update(body).digest("hex");
  await tx.insert(auditEvents).values({
    institutionId, actorId, actorLabel, action: input.action, entityType: input.entityType,
    entityId: input.entityId ?? null, loanId: input.loanId ?? null, reason: input.reason ?? null,
    metadata, createdAt, prevHash: prev?.hash ?? null, hash,
  });
}

/** Recomputes the chain for an institution. Returns the id of the first broken link, if any. */
export async function verifyAuditChain(tx: Tx, institutionId: string) {
  const rows = await tx.select().from(auditEvents).where(eq(auditEvents.institutionId, institutionId)).orderBy(auditEvents.id);
  let prev: string | null = null;
  for (const r of rows) {
    const body: string = canonicalJson({
      institutionId: r.institutionId, actorId: r.actorId, actorLabel: r.actorLabel, action: r.action,
      entityType: r.entityType, entityId: r.entityId, loanId: r.loanId, reason: r.reason, metadata: r.metadata,
      createdAt: r.createdAt.toISOString(), prev,
    });
    const hash: string = createHash("sha256").update(body).digest("hex");
    if (r.prevHash !== prev || r.hash !== hash) return { ok: false as const, brokenAt: r.id, count: rows.length };
    prev = r.hash;
  }
  return { ok: true as const, count: rows.length };
}
