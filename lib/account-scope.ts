/**
 * "Everyone / My accounts": an admin who also owns accounts narrowing what
 * they already see to their own book. Pure -- no Supabase, no Next imports --
 * so tests/unit/account-scope.test.ts pins all of it.
 *
 * WHO GETS IT. Every admin whose profile has an agent_number; nobody else.
 * There is nothing to configure: role admin plus an agent number
 * (docs/claude/features-decisions.md).
 *
 * WHAT IT IS. A NARROWING filter in application code, applied on top of what
 * RLS already returns -- the same thing an admin's ?rep= / ?agent= filters
 * already are. It is never a widening and never a security boundary: a rep
 * never sees the switch, and if a rep sent ?scope=mine it would resolve to
 * "everyone", which for a rep is RLS's own book anyway.
 *
 * WHERE IT APPLIES. The dashboard (figures and lead board), the merchants,
 * leads, pre-apps, ghost sheets and support tickets lists, the payouts index,
 * and the top search box. Elsewhere the
 * switch still shows, saying it does not apply on that page.
 *
 * HOW IT IS CARRIED. A cookie remembers it between visits; ?scope= in the URL
 * overrides the cookie for that one view (a link someone can share or
 * bookmark). The default is "everyone".
 */

export const ACCOUNT_SCOPES = ["everyone", "mine"] as const;
export type AccountScopeMode = (typeof ACCOUNT_SCOPES)[number];

/** The cookie that remembers the choice. Holds "everyone" or "mine" and nothing else. */
export const ACCOUNT_SCOPE_COOKIE = "crm_account_scope";

/** The URL override: ?scope=mine or ?scope=everyone. */
export const ACCOUNT_SCOPE_PARAM = "scope";

/** A year: it is a preference, not a session. */
export const ACCOUNT_SCOPE_MAX_AGE = 60 * 60 * 24 * 365;

export const ACCOUNT_SCOPE_LABELS: Record<AccountScopeMode, string> = {
  everyone: "Everyone",
  mine: "My accounts",
};

/** A value from a cookie or a query string, narrowed; anything else is null. */
export function parseAccountScope(value: unknown): AccountScopeMode | null {
  const one = Array.isArray(value) ? value[0] : value;
  return one === "everyone" || one === "mine" ? one : null;
}

/** Whether this profile gets the switch at all. */
export function accountScopeEligible(profile: {
  role: string;
  agent_number: string | null | undefined;
}): boolean {
  return profile.role === "admin" && typeof profile.agent_number === "string" && profile.agent_number.trim() !== "";
}

/**
 * The mode in force: the URL's, else the cookie's, else everyone -- and always
 * everyone for anyone not eligible, whatever they send.
 */
export function resolveAccountScope(input: {
  eligible: boolean;
  urlValue: unknown;
  cookieValue: unknown;
}): AccountScopeMode {
  if (!input.eligible) return "everyone";
  return parseAccountScope(input.urlValue) ?? parseAccountScope(input.cookieValue) ?? "everyone";
}

export type AccountScope = {
  /** Whether the switch is shown at all. */
  eligible: boolean;
  mode: AccountScopeMode;
  /** The owner to narrow to: the admin's own id in "mine", otherwise null. */
  ownerId: string | null;
};

export function accountScopeFor(
  profile: { id: string; role: string; agent_number: string | null | undefined },
  urlValue: unknown,
  cookieValue: unknown,
): AccountScope {
  const eligible = accountScopeEligible(profile);
  const mode = resolveAccountScope({ eligible, urlValue, cookieValue });
  return { eligible, mode, ownerId: mode === "mine" ? profile.id : null };
}

/** The pages the switch narrows. Exact paths: a detail page is one record. */
export const ACCOUNT_SCOPED_PATHS = [
  "/dashboard",
  "/merchants",
  "/leads",
  "/payouts",
  "/pre-apps",
  "/ghost-sheets",
  "/support-tickets",
] as const;

export function accountScopeAppliesTo(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return (ACCOUNT_SCOPED_PATHS as readonly string[]).includes(path);
}

/**
 * Pages where the switch is not shown at all, rather than shown with "(not on
 * this page)". Manage Users lists accounts, not anyone's book, so the choice
 * means nothing there and the control was only clutter.
 */
export const ACCOUNT_SCOPE_HIDDEN_PATHS = ["/admin/users"] as const;

export function accountScopeHiddenOn(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return (ACCOUNT_SCOPE_HIDDEN_PATHS as readonly string[]).includes(path);
}

/**
 * The current URL with ?scope= removed, so a choice made with the switch is
 * the cookie's from then on rather than overridden by a stale query string.
 */
export function withoutScopeParam(pathname: string, search: string): string {
  const query = new URLSearchParams(search);
  query.delete(ACCOUNT_SCOPE_PARAM);
  const text = query.toString();
  return text === "" ? pathname : `${pathname}?${text}`;
}
