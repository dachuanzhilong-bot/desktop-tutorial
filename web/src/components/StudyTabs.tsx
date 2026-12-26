"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useScrollRow } from "@/components/useScrollRow";
import { useSettings } from "@/lib/settings";

const TABS = [
  { href: "/study/", key: "pf.tab.pre" },
  { href: "/study/postflop/", key: "pf.tab.post" },
  { href: "/study/report/", key: "pf.tab.report" },
  { href: "/study/saved/", key: "pf.tab.saved" },
  { href: "/learn/", key: "pf.tab.learn" },
] as const;

/**
 * The tab of the screen that is open, while its address names a position, a lesson or a solve: the browser takes that out
 * of the address, and the screen hears of it (useAddress). Next would put the tab's address there and tell nobody.
 */
function toItself(e: { preventDefault: () => void }) {
  if (!location.hash) return;
  e.preventDefault();
  location.hash = "";
}

/** Preflop / Postflop / Report / Saved switcher shown at the top of every Study page */
export function StudyTabs() {
  const path = usePathname() ?? "";
  const { t } = useSettings();
  const row = useScrollRow<HTMLElement>(path, 40);
  const norm = (p: string) => (p.endsWith("/") ? p : p + "/");
  return (
    <nav ref={row} aria-label="Study" className="no-scrollbar row-fade mb-3 flex gap-1 overflow-x-auto rounded-card bg-surface p-1">
      {TABS.map((tab) => {
        const active = norm(path) === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            onNavigate={active ? toItself : undefined}
            aria-current={active ? "page" : undefined}
            className={`grid min-h-tap flex-1 shrink-0 place-items-center whitespace-nowrap rounded-control px-3 text-sm font-bold transition-colors ${active ? "bg-accent text-accent-ink" : "text-muted hover:text-ink"}`}
          >
            {t(tab.key)}
          </Link>
        );
      })}
    </nav>
  );
}
