"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

export type MerchantTab = { label: string; href: string };

/**
 * The merchant page's sections (design §2.1): a <nav> of LINKS with
 * aria-current on the active one -- not an ARIA tablist, because each tab is a
 * navigation to its own URL, and a tablist promises arrow keys and in-page
 * panels a link bar does not have.
 *
 * The server decides which tabs a role gets; a tab a rep cannot use is absent
 * here and its route 404s. On a phone the row scrolls sideways (snap, the
 * active tab scrolled into view); 44px tall everywhere.
 */
export function MerchantTabs({ tabs }: { tabs: MerchantTab[] }) {
  const pathname = usePathname();
  const activeRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname]);

  return (
    <nav aria-label="Merchant sections" className="-mx-4 border-b px-4 sm:mx-0 sm:px-0">
      <ul className="flex snap-x gap-1 overflow-x-auto [scrollbar-width:none]">
        {tabs.map((tab) => {
          const active = pathname === tab.href;
          return (
            <li key={tab.href} className="shrink-0 snap-start">
              <Link
                ref={active ? activeRef : undefined}
                href={tab.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  active
                    ? "border-foreground text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
