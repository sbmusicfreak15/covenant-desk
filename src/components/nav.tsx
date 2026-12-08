"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Inbox, LayoutList, Radar, Settings, Upload } from "lucide-react";

const ITEMS = [
  { href: "/portfolio", label: "Portfolio", icon: LayoutList, key: "portfolio" },
  { href: "/review", label: "Review queue", icon: Inbox, key: "review" },
  { href: "/watchlist", label: "Watchlist", icon: Radar, key: "watchlist" },
  { href: "/admin", label: "Administration", icon: Settings, key: "admin" },
  { href: "/borrower", label: "Requested uploads", icon: Upload, key: "borrower" },
] as const;

export function Nav({ show, counts }: { show: string[]; counts: Record<string, number> }) {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      {ITEMS.filter((i) => show.includes(i.key)).map((i) => {
        const active = path === i.href || path.startsWith(i.href + "/") || (i.key === "portfolio" && path.startsWith("/loans/"));
        const Icon = i.icon;
        return (
          <Link key={i.href} href={i.href} aria-current={active ? "page" : undefined}>
            <Icon aria-hidden="true" />
            {i.label}
            {counts[i.key] ? <span className="count">{counts[i.key]}</span> : null}
          </Link>
        );
      })}
    </nav>
  );
}
