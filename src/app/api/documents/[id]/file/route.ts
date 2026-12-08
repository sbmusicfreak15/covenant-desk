import { NextResponse } from "next/server";
import { currentCtx } from "@/auth/session";
import { readOriginal } from "@/services/documents";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Permission-checked, audited read of an original file. Responses are never cached and the
 * storage location is never exposed to the browser. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await currentCtx();
  if (!ctx) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const { id } = await params;
  const download = new URL(req.url).searchParams.get("download") === "1";
  try {
    const { doc, bytes } = await readOriginal(ctx, id, download ? "download" : "view");
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": doc.mimeType,
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${doc.filename.replace(/"/g, "")}"`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
      },
    });
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    return NextResponse.json({ error: status === 404 ? "Not found" : status === 403 ? "Forbidden" : "Error" }, { status: status === 403 || status === 404 ? status : 500 });
  }
}
