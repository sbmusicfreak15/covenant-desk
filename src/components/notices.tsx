import { CircleCheck, OctagonX } from "lucide-react";

export function Notices({ sp }: { sp: Record<string, string | string[] | undefined> }) {
  const notice = typeof sp.notice === "string" ? sp.notice : null;
  const error = typeof sp.error === "string" ? sp.error : null;
  if (!notice && !error) return null;
  return error ? (
    <div className="notice error" role="alert"><OctagonX aria-hidden="true" />{error}</div>
  ) : (
    <div className="notice" role="status"><CircleCheck aria-hidden="true" />{notice}</div>
  );
}

export type SP = Promise<Record<string, string | string[] | undefined>>;
export const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
