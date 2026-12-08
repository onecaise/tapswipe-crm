import { describe, expect, it } from "vitest";

import {
  accountScopeAppliesTo,
  accountScopeEligible,
  accountScopeFor,
  accountScopeHiddenOn,
  parseAccountScope,
  resolveAccountScope,
  withoutScopeParam,
} from "@/lib/account-scope";

const ME = "11111111-1111-1111-1111-111111111111";

describe("who gets the Everyone / My accounts switch", () => {
  it("every admin with an agent number, and nobody else", () => {
    expect(accountScopeEligible({ role: "admin", agent_number: "100" })).toBe(true);
    expect(accountScopeEligible({ role: "admin", agent_number: null })).toBe(false);
    expect(accountScopeEligible({ role: "admin", agent_number: "  " })).toBe(false);
    expect(accountScopeEligible({ role: "agent", agent_number: "4471" })).toBe(false);
  });
});

describe("the mode in force", () => {
  it("defaults to everyone", () => {
    expect(resolveAccountScope({ eligible: true, urlValue: undefined, cookieValue: undefined })).toBe("everyone");
  });

  it("the cookie remembers; the URL overrides it", () => {
    expect(resolveAccountScope({ eligible: true, urlValue: undefined, cookieValue: "mine" })).toBe("mine");
    expect(resolveAccountScope({ eligible: true, urlValue: "everyone", cookieValue: "mine" })).toBe("everyone");
    expect(resolveAccountScope({ eligible: true, urlValue: "mine", cookieValue: "everyone" })).toBe("mine");
  });

  it("anything malformed is ignored", () => {
    expect(parseAccountScope("MINE")).toBeNull();
    expect(parseAccountScope(["mine", "everyone"])).toBe("mine");
    expect(resolveAccountScope({ eligible: true, urlValue: "all", cookieValue: "x" })).toBe("everyone");
  });

  it("is always everyone, with no owner, for anyone without the switch", () => {
    expect(resolveAccountScope({ eligible: false, urlValue: "mine", cookieValue: "mine" })).toBe("everyone");
    expect(accountScopeFor({ id: ME, role: "agent", agent_number: "1" }, "mine", "mine")).toEqual({
      eligible: false,
      mode: "everyone",
      ownerId: null,
    });
    expect(accountScopeFor({ id: ME, role: "admin", agent_number: null }, "mine", "mine").ownerId).toBeNull();
  });

  it("My accounts narrows to the admin's own id", () => {
    expect(accountScopeFor({ id: ME, role: "admin", agent_number: "100" }, "mine", null)).toEqual({
      eligible: true,
      mode: "mine",
      ownerId: ME,
    });
  });
});

describe("where it applies", () => {
  it("the seven list pages, not a record's own page", () => {
    for (const path of [
      "/dashboard", "/merchants", "/leads", "/payouts", "/leads/",
      "/pre-apps", "/ghost-sheets", "/support-tickets",
    ]) {
      expect(accountScopeAppliesTo(path), path).toBe(true);
    }
    for (const path of ["/merchants/12", "/pre-apps/3", "/payouts/2026-07", "/support-tickets/9", "/tasks", "/notes", "/proposals"]) {
      expect(accountScopeAppliesTo(path), path).toBe(false);
    }
  });

  it("is hidden on Manage Users only, not on the pages beneath it", () => {
    expect(accountScopeHiddenOn("/admin/users")).toBe(true);
    expect(accountScopeHiddenOn("/admin/users/")).toBe(true);
    for (const path of ["/admin/users/new", "/admin/users/import", "/tasks", "/merchants", "/dashboard"]) {
      expect(accountScopeHiddenOn(path), path).toBe(false);
    }
  });

  it("drops ?scope= and keeps every other param", () => {
    expect(withoutScopeParam("/merchants", "scope=mine&status=active")).toBe("/merchants?status=active");
    expect(withoutScopeParam("/dashboard", "scope=mine")).toBe("/dashboard");
  });
});
