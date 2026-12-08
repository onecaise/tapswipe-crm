"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

import { setAccountScope } from "@/lib/account-scope-actions";
import {
  ACCOUNT_SCOPES,
  ACCOUNT_SCOPE_LABELS,
  ACCOUNT_SCOPE_PARAM,
  accountScopeAppliesTo,
  accountScopeHiddenOn,
  parseAccountScope,
  withoutScopeParam,
  type AccountScopeMode,
} from "@/lib/account-scope";
import { cn } from "@/lib/utils";

/** Shorter words below lg, where the top bar is shared with the search box. */
const SHORT_LABELS: Record<AccountScopeMode, string> = { everyone: "All", mine: "Mine" };

/**
 * The top bar's "Everyone / My accounts" switch (lib/account-scope.ts).
 * Rendered only for an eligible admin -- AppTopbar decides that on the server,
 * so a rep's page never contains it.
 *
 * The mode shown is the URL's ?scope= if there is one, else the cookie's, the
 * same rule the pages apply. Choosing one stores it in the cookie (a Server
 * Action, which re-renders the page) and drops any ?scope= from the URL so the
 * new choice is not overridden by an old link.
 */
export function AccountScopeSwitch({ cookieMode }: { cookieMode: AccountScopeMode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  const mode = parseAccountScope(searchParams.get(ACCOUNT_SCOPE_PARAM)) ?? cookieMode;
  const applies = accountScopeAppliesTo(pathname);

  const choose = (next: AccountScopeMode) => {
    if (next === mode || pending) return;
    startTransition(async () => {
      await setAccountScope(next);
      if (searchParams.has(ACCOUNT_SCOPE_PARAM)) {
        router.replace(withoutScopeParam(pathname, searchParams.toString()), { scroll: false });
      }
      router.refresh();
    });
  };

  if (accountScopeHiddenOn(pathname)) return null;

  return (
    <div
      className="flex shrink-0 items-center gap-2"
      data-testid="account-scope-switch"
      data-mode={mode}
      title={
        applies
          ? undefined
          : "My accounts narrows the Dashboard, Merchants, Leads, Pre-apps, Ghost sheets, Support tickets, Payouts and the search box. It does not apply on this page."
      }
    >
      <span className="hidden text-xs text-muted-foreground lg:inline" data-testid="account-scope-label">
        Viewing: <span className="font-semibold text-foreground">{ACCOUNT_SCOPE_LABELS[mode]}</span>
        {!applies && <span className="ml-1">(not on this page)</span>}
      </span>
      <div
        role="group"
        aria-label={`Accounts shown: ${ACCOUNT_SCOPE_LABELS[mode]}`}
        className={cn("inline-flex rounded-full bg-muted p-0.5", pending && "opacity-70")}
      >
        {ACCOUNT_SCOPES.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={mode === option}
            disabled={pending}
            onClick={() => choose(option)}
            className={cn(
              "min-h-8 rounded-full px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              mode === option ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <span className="lg:hidden">{SHORT_LABELS[option]}</span>
            <span className="hidden lg:inline">{ACCOUNT_SCOPE_LABELS[option]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
