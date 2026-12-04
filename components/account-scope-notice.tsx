import type { AccountScope } from "@/lib/account-scope";

/**
 * The in-page half of "the mode is always clearly visible": a one-line note at
 * the top of a page the switch is narrowing. The top bar says it too, but on a
 * phone the bar's switch is two short words; this line says what is hidden.
 * Renders nothing in "everyone" mode or for anyone without the switch.
 */
export function AccountScopeNotice({ scope, what }: { scope: AccountScope; what: string }) {
  if (scope.mode !== "mine") return null;
  return (
    <p
      className="rounded-lg border border-dashed bg-muted/40 px-3 py-2 text-sm"
      data-testid="account-scope-notice"
    >
      <span className="font-semibold">Viewing: My accounts</span>
      <span className="text-muted-foreground"> — only {what} you own. Switch to Everyone in the top bar to see the whole company.</span>
    </p>
  );
}
