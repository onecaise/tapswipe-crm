import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  anonClient,
  provisionFixtures,
  teardownFixtures,
  userClient,
  type Fixtures,
} from "./helpers/stack";

/**
 * Part A over PostgREST on the local stack: the three functions the admin's
 * "My accounts" switch and the Users search use, called the way the browser
 * and the pages call them (tests/rls/admin-as-agent.test.ts proves the SQL).
 */

let fx: Fixtures;

beforeAll(async () => {
  fx = await provisionFixtures();
});

afterAll(async () => {
  await teardownFixtures();
});

describe("search_crm's owner argument over the Data API", () => {
  it("narrows an admin's merchants to their own; null finds the company's", async () => {
    const admin = userClient(fx.tokens.admin);
    const mine = await admin.rpc("search_crm", { query_input: "Live", limit_input: 50, owner_id_input: fx.userIds.admin });
    expect(mine.error, mine.error?.message).toBeNull();
    const mineMerchants = (mine.data as { kind: string; record_id: number }[]).filter((h) => h.kind === "merchant");
    expect(mineMerchants.map((h) => h.record_id)).toEqual([fx.merchantIds.admin]);

    const all = await admin.rpc("search_crm", { query_input: "Live", limit_input: 50, owner_id_input: null });
    const ids = (all.data as { kind: string; record_id: number }[]).filter((h) => h.kind === "merchant").map((h) => h.record_id);
    expect(ids).toEqual(expect.arrayContaining([fx.merchantIds.admin, fx.merchantIds.owner, fx.merchantIds.intruder]));
  });

  it("gives a rep naming someone else nothing", async () => {
    const rep = userClient(fx.tokens.owner);
    const r = await rep.rpc("search_crm", { query_input: "Live", limit_input: 50, owner_id_input: fx.userIds.intruder });
    expect(r.error, r.error?.message).toBeNull();
    expect(r.data).toEqual([]);
  });
});

describe("search_users over the Data API", () => {
  it("finds a rep by email for an admin", async () => {
    const r = await userClient(fx.tokens.admin).rpc("search_users", { query_input: "live-owner@", limit_input: 5 });
    expect(r.error, r.error?.message).toBeNull();
    expect((r.data as { user_id: string }[]).map((u) => u.user_id)).toEqual([fx.userIds.owner]);
  });

  it("finds nobody for a rep, not even themselves", async () => {
    const rep = userClient(fx.tokens.owner);
    for (const term of ["live-owner@", "live-admin@", "LIVE-4471"]) {
      const r = await rep.rpc("search_users", { query_input: term, limit_input: 5 });
      expect(r.error, r.error?.message).toBeNull();
      expect(r.data, term).toEqual([]);
    }
  });

  it("refuses anon", async () => {
    const r = await anonClient().rpc("search_users", { query_input: "live", limit_input: 5 });
    expect(r.error).not.toBeNull();
  });
});

describe("agent_payout_summary over the Data API", () => {
  it("gives a rep nothing for another person's id", async () => {
    const rep = userClient(fx.tokens.owner);
    for (const other of [fx.userIds.admin, fx.userIds.intruder]) {
      const r = await rep.rpc("agent_payout_summary", { agent_id_input: other });
      expect(r.error, r.error?.message).toBeNull();
      expect(r.data).toEqual([]);
    }
  });

  it("refuses anon", async () => {
    const r = await anonClient().rpc("agent_payout_summary", { agent_id_input: fx.userIds.owner });
    expect(r.error).not.toBeNull();
  });
});
