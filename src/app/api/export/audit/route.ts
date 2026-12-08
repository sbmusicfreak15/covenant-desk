import { NextResponse } from "next/server";
import { currentCtx } from "@/auth/session";
import { exportAudit, toCsv } from "@/services/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const ctx = await currentCtx();
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const loan = new URL(req.url).searchParams.get("loan") ?? undefined;
  try {
    const rows = await exportAudit(ctx, loan && /^[0-9a-f-]{36}$/i.test(loan) ? loan : undefined);
    const csv = toCsv(rows as unknown as Record<string, unknown>[], [
      "id", "createdAt", "actorLabel", "actorId", "action", "entityType", "entityId", "loanId", "reason", "metadata", "prevHash", "hash",
    ]);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="audit-${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    return NextResponse.json({ error: status === 403 ? "Export permission required" : "Not found" }, { status: status === 403 ? 403 : 404 });
  }
}
