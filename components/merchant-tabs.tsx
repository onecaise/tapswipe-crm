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
  const handledPath = useRef<string | null>(null);

  useEffect(() => {
    // Once per pathname, so React's dev-only second effect run does not count
    // as a tab change.
    if (handledPath.current === pathname) return;
    const firstRun = handledPath.current === null;
    handledPath.current = pathname;

    const active = activeRef.current;
    // On a phone the strip is visible and swipeable before this component has
    // hydrated (it streams in with the merchant header; measured: hydrated
    // ~570 ms after load on the dev server). If the user has already swiped it
    // by then, leave it where they put it: scrolling back to the active tab here
    // snapped the strip out from under their thumb, and made
    // e2e/merchant-tabs.spec.ts's phone test flaky. A tab change after mount
    // always scrolls the new active tab into view.
    if (firstRun && (active?.closest("ul")?.scrollLeft ?? 0) > 0) return;
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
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
