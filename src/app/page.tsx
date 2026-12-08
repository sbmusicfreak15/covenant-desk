import { redirect } from "next/navigation";
import { currentCtx } from "@/auth/session";

export default async function Home() {
  const ctx = await currentCtx().catch(() => null);
  if (!ctx) redirect("/login");
  redirect(ctx.role === "borrower_contributor" ? "/borrower" : ctx.role === "institution_admin" ? "/admin" : "/portfolio");
}
