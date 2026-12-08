import { describe, expect, it } from "vitest";

import {
  DEFAULT_USER_SORT,
  cannotSubmitPreApps,
  matchesSearch,
  nextSort,
  sortUsers,
  tabCounts,
  visibleUsers,
  type ManagedUser,
} from "@/lib/manage-users";

/**
 * Manage Users' search, tabs, role filter and sort (lib/manage-users.ts). The
 * browser half (that the controls drive these) is e2e/manage-users.spec.ts.
 */

function user(over: Partial<ManagedUser> & { id: string; full_name: string }): ManagedUser {
  return {
    email: `${over.id}@tapswipe.test`,
    agent_number: null,
    territory: null,
    legal_name: "Legal",
    llc_legal_name: "Legal LLC",
    split_rate_pct: 50,
    role: "agent",
    is_active: true,
    must_change_password: false,
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

const ZOE = user({ id: "z", full_name: "Zoe Admin", role: "admin", agent_number: "100", created_at: "2026-03-01T00:00:00Z" });
const AMY = user({ id: "a", full_name: "amy rep", email: "amy.long.address@tapswipellc.com", agent_number: "102", created_at: "2026-02-01T00:00:00Z" });
const BEN = user({ id: "b", full_name: "Ben Gone", is_active: false, agent_number: "122", created_at: "2026-01-15T00:00:00Z" });
const CAL = user({ id: "c", full_name: "Cal New", must_change_password: true, created_at: null });
const ALL = [ZOE, AMY, BEN, CAL];
const ids = (list: ManagedUser[]) => list.map((u) => u.id);

describe("search", () => {
  it("matches name, email or agent number, ignoring case and outer spaces", () => {
    expect(matchesSearch(AMY, "AMY")).toBe(true);
    expect(matchesSearch(AMY, "  long.address@ ")).toBe(true);
    expect(matchesSearch(AMY, "102")).toBe(true);
    expect(matchesSearch(AMY, "zoe")).toBe(false);
    expect(matchesSearch(AMY, "   ")).toBe(true);
  });

  it("does not match on a field it was not asked to search", () => {
    expect(matchesSearch(AMY, "Legal LLC")).toBe(false);
  });

  it("skips a missing email or agent number rather than throwing", () => {
    expect(matchesSearch(user({ id: "x", full_name: "X", email: null }), "tapswipe")).toBe(false);
  });
});

describe("tabs and role filter", () => {
  const base = { query: "", role: "all" as const, sort: DEFAULT_USER_SORT };

  it("Active is active accounts only; Deactivated the rest; All both", () => {
    expect(ids(visibleUsers(ALL, { ...base, tab: "active" }))).toEqual(["a", "c", "z"]);
    expect(ids(visibleUsers(ALL, { ...base, tab: "deactivated" }))).toEqual(["b"]);
    expect(ids(visibleUsers(ALL, { ...base, tab: "all" }))).toEqual(["a", "b", "c", "z"]);
  });

  it("narrows by role", () => {
    expect(ids(visibleUsers(ALL, { ...base, tab: "all", role: "admin" }))).toEqual(["z"]);
    expect(ids(visibleUsers(ALL, { ...base, tab: "active", role: "agent" }))).toEqual(["a", "c"]);
  });

  it("counts each tab over what the search and role filter leave", () => {
    expect(tabCounts(ALL, "", "all")).toEqual({ active: 3, deactivated: 1, all: 4 });
    expect(tabCounts(ALL, "", "agent")).toEqual({ active: 2, deactivated: 1, all: 3 });
    expect(tabCounts(ALL, "12", "all")).toEqual({ active: 0, deactivated: 1, all: 1 });
  });
});

describe("sort", () => {
  it("defaults to name, A to Z, ignoring case", () => {
    expect(DEFAULT_USER_SORT).toEqual({ key: "name", dir: "asc" });
    expect(ids(sortUsers(ALL, DEFAULT_USER_SORT))).toEqual(["a", "b", "c", "z"]);
    expect(ids(sortUsers(ALL, { key: "name", dir: "desc" }))).toEqual(["z", "c", "b", "a"]);
  });

  it("by role, then name", () => {
    expect(ids(sortUsers(ALL, { key: "role", dir: "asc" }))).toEqual(["z", "a", "b", "c"]);
    expect(ids(sortUsers(ALL, { key: "role", dir: "desc" }))).toEqual(["a", "b", "c", "z"]);
  });

  it("by status: active first ascending, then name", () => {
    expect(ids(sortUsers(ALL, { key: "status", dir: "asc" }))).toEqual(["a", "c", "z", "b"]);
    expect(ids(sortUsers(ALL, { key: "status", dir: "desc" }))).toEqual(["b", "a", "c", "z"]);
  });

  it("by created date, a missing date last either way", () => {
    expect(ids(sortUsers(ALL, { key: "created", dir: "asc" }))).toEqual(["b", "a", "z", "c"]);
    expect(ids(sortUsers(ALL, { key: "created", dir: "desc" }))).toEqual(["z", "a", "b", "c"]);
  });

  it("a new column starts ascending; the same one flips", () => {
    expect(nextSort({ key: "name", dir: "asc" }, "role")).toEqual({ key: "role", dir: "asc" });
    expect(nextSort({ key: "role", dir: "asc" }, "role")).toEqual({ key: "role", dir: "desc" });
    expect(nextSort({ key: "role", dir: "desc" }, "role")).toEqual({ key: "role", dir: "asc" });
  });

  it("does not reorder the list it was given", () => {
    const before = ids(ALL);
    sortUsers(ALL, { key: "created", dir: "desc" });
    expect(ids(ALL)).toEqual(before);
  });
});

describe("can't submit pre-apps yet", () => {
  it("is an agent missing either legal name; never an admin", () => {
    expect(cannotSubmitPreApps(user({ id: "1", full_name: "a", legal_name: null }))).toBe(true);
    expect(cannotSubmitPreApps(user({ id: "2", full_name: "b", llc_legal_name: null }))).toBe(true);
    expect(cannotSubmitPreApps(user({ id: "3", full_name: "c" }))).toBe(false);
    expect(cannotSubmitPreApps(user({ id: "4", full_name: "d", role: "admin", legal_name: null }))).toBe(false);
  });
});
