import type { Role } from "@/lib/auth";

/**
 * The Manage Users list's search, tabs, role filter and sort, as pure functions
 * so tests/unit/manage-users.test.ts can pin them without a browser.
 *
 * Everything here runs over the list the page already loaded. Nothing narrows
 * what the server returns: the page reads every profile (admin-only, behind
 * requireAdmin() and RLS), and these only decide what is shown.
 */

/**
 * One profiles row as the page reads it. tests/rls/manage-users.test.ts pins
 * the column list in app/(app)/admin/users/page.tsx; keep the two in step.
 */
export type ManagedUser = {
  id: string;
  full_name: string;
  email: string | null;
  agent_number: string | null;
  territory: string | null;
  legal_name: string | null;
  llc_legal_name: string | null;
  split_rate_pct: number;
  role: Role;
  is_active: boolean;
  must_change_password: boolean;
  created_at: string | null;
};

/** A row plus its created date already formatted on the server, so the client
 * renders the same text it was sent rather than its own locale's. */
export type ListedUser = ManagedUser & { created_label: string };

export const USER_TABS = ["active", "deactivated", "all"] as const;
export type UserTab = (typeof USER_TABS)[number];
export const USER_TAB_LABELS: Record<UserTab, string> = {
  active: "Active",
  deactivated: "Deactivated",
  all: "All",
};

export type RoleFilter = "all" | Role;

export const ROLE_LABELS: Record<Role, string> = { admin: "Admin", agent: "Agent" };

export const USER_SORT_KEYS = ["name", "role", "status", "created"] as const;
export type UserSortKey = (typeof USER_SORT_KEYS)[number];
export type UserSort = { key: UserSortKey; dir: "asc" | "desc" };
export const DEFAULT_USER_SORT: UserSort = { key: "name", dir: "asc" };

/**
 * A rep who cannot submit a pre-app yet: submit_pre_app() refuses an agent
 * missing either legal name (phase 4 of docs/design/intake-and-reports.md).
 * Admins are not held to it.
 */
export function cannotSubmitPreApps(user: ManagedUser): boolean {
  return (
    user.role === "agent" &&
    (user.legal_name === null || user.llc_legal_name === null)
  );
}

/** Name, email or agent number contains the query, ignoring case and spaces at the ends. */
export function matchesSearch(user: ManagedUser, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return [user.full_name, user.email, user.agent_number].some(
    (field) => field !== null && field.toLowerCase().includes(q),
  );
}

export function matchesTab(user: ManagedUser, tab: UserTab): boolean {
  if (tab === "active") return user.is_active;
  if (tab === "deactivated") return !user.is_active;
  return true;
}

export function matchesRole(user: ManagedUser, role: RoleFilter): boolean {
  return role === "all" || user.role === role;
}

/**
 * Each tab's count over the rows the search and role filter leave, so a count
 * always equals the rows that tab would show.
 */
export function tabCounts(
  users: readonly ManagedUser[],
  query: string,
  role: RoleFilter,
): Record<UserTab, number> {
  const counts: Record<UserTab, number> = { active: 0, deactivated: 0, all: 0 };
  for (const user of users) {
    if (!matchesSearch(user, query) || !matchesRole(user, role)) continue;
    counts.all += 1;
    counts[user.is_active ? "active" : "deactivated"] += 1;
  }
  return counts;
}

const byName = (a: ManagedUser, b: ManagedUser) =>
  a.full_name.localeCompare(b.full_name, undefined, { sensitivity: "base" }) ||
  (a.email ?? "").localeCompare(b.email ?? "") ||
  a.id.localeCompare(b.id);

/**
 * Sorted by the chosen column, then by name so equal keys (every "agent", every
 * "active") come out in a stable, readable order. A missing created date sorts
 * last in both directions.
 */
export function sortUsers<T extends ManagedUser>(
  users: readonly T[],
  sort: UserSort,
): T[] {
  const sign = sort.dir === "asc" ? 1 : -1;

  const primary = (a: ManagedUser, b: ManagedUser): number => {
    switch (sort.key) {
      case "name":
        return 0;
      case "role":
        return sign * a.role.localeCompare(b.role);
      case "status":
        // Active before deactivated when ascending.
        return sign * (Number(b.is_active) - Number(a.is_active));
      case "created": {
        if (a.created_at === b.created_at) return 0;
        if (a.created_at === null) return 1;
        if (b.created_at === null) return -1;
        return sign * (Date.parse(a.created_at) - Date.parse(b.created_at));
      }
    }
  };

  return [...users].sort((a, b) => {
    const first = primary(a, b);
    if (first !== 0) return first;
    return sort.key === "name" ? sign * byName(a, b) : byName(a, b);
  });
}

/** Clicking a header: a new column starts ascending; the same one flips. */
export function nextSort(current: UserSort, key: UserSortKey): UserSort {
  if (current.key !== key) return { key, dir: "asc" };
  return { key, dir: current.dir === "asc" ? "desc" : "asc" };
}

export function visibleUsers<T extends ManagedUser>(
  users: readonly T[],
  options: { query: string; tab: UserTab; role: RoleFilter; sort: UserSort },
): T[] {
  return sortUsers(
    users.filter(
      (user) =>
        matchesSearch(user, options.query) &&
        matchesTab(user, options.tab) &&
        matchesRole(user, options.role),
    ),
    options.sort,
  );
}
