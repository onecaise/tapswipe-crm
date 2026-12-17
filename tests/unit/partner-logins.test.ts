import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { ManagedUser } from "@/lib/manage-users";
import {
  canHavePartners,
  indexDelegations,
  partnerCandidates,
  partnerReasonProblem,
} from "@/lib/partner-logins";

/** lib/partner-logins.ts: the Manage Users view of partner logins. */

function user(id: string, over: Partial<ManagedUser> = {}): ManagedUser {
  return {
    id,
    full_name: id,
    email: `${id}@x.test`,
    agent_number: null,
    territory: null,
    legal_name: null,
    llc_legal_name: null,
    split_rate_pct: 30,
    role: "agent",
    is_active: true,
    must_change_password: false,
    created_at: null,
    ...over,
  };
}

const users = [
  user("Rep", { agent_number: "100" }),
  user("Zed"),
  user("Amy"),
  user("Admin", { role: "admin" }),
  user("Gone", { is_active: false }),
  user("Numbered", { agent_number: "200" }),
  user("Blank", { agent_number: "  " }),
  user("Partner"),
  user("Other", { agent_number: "300" }),
];
const index = indexDelegations(users, [
  { id: 7, delegate_id: "Partner", principal_id: "Other" },
]);

describe("indexDelegations", () => {
  it("indexes both ways with names", () => {
    expect(index.partnerOf.get("Partner")).toEqual({
      delegationId: 7,
      principalId: "Other",
      principalName: "Other",
    });
    expect(index.partnersOf.get("Other")).toEqual([
      { delegationId: 7, delegateId: "Partner", name: "Partner" },
    ]);
    expect(index.partnerOf.has("Other")).toBe(false);
  });
});

describe("partnerCandidates", () => {
  it("is active agents with no agent number, not a partner, not a rep with partners, not the rep; by name", () => {
    expect(partnerCandidates(users, index, "Rep").map((u) => u.id)).toEqual([
      "Amy",
      "Blank",
      "Zed",
    ]);
    expect(partnerCandidates(users, index, "Amy").map((u) => u.id)).toEqual(["Blank", "Zed"]);
  });
});

describe("canHavePartners", () => {
  it("is an active agent who is not a partner login", () => {
    expect(canHavePartners(users[0], index)).toBe(true);
    expect(canHavePartners(user("Admin", { role: "admin" }), index)).toBe(false);
    expect(canHavePartners(user("Gone", { is_active: false }), index)).toBe(false);
    expect(canHavePartners(user("Partner"), index)).toBe(false);
  });
});

describe("partnerReasonProblem", () => {
  it("is the RPCs' rule: 10 to 500 characters after trimming", () => {
    expect(partnerReasonProblem("123456789")).not.toBeNull();
    expect(partnerReasonProblem("   123456789   ")).not.toBeNull();
    expect(partnerReasonProblem("1234567890")).toBeNull();
    expect(partnerReasonProblem("x".repeat(500))).toBeNull();
    expect(partnerReasonProblem("x".repeat(501))).not.toBeNull();
  });
});

describe("the PARTNER_LOGIN_UI flag", () => {
  it("is read on the server, by the page, and never as a NEXT_PUBLIC variable", () => {
    const page = readFileSync("app/(app)/admin/users/page.tsx", "utf8");
    expect(page).toContain('process.env.PARTNER_LOGIN_UI === "1"');
    for (const file of [
      "app/(app)/admin/users/page.tsx",
      "components/manage-users-list.tsx",
      "components/user-details-panel.tsx",
      "components/user-row-actions.tsx",
      "components/partner-login-dialogs.tsx",
      "lib/partner-logins.ts",
    ]) {
      expect(readFileSync(file, "utf8")).not.toMatch(/NEXT_PUBLIC_PARTNER/);
    }
    for (const file of ["components/manage-users-list.tsx", "components/user-details-panel.tsx"]) {
      expect(readFileSync(file, "utf8")).not.toContain("process.env");
    }
  });
});
