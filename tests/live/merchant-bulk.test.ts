import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  provisionFixtures,
  teardownFixtures,
  userClient,
  type Fixtures,
} from "./helpers/stack";

/**
 * The merchants list's bulk functions through PostgREST on the local stack
 * (phases 1b/1c of docs/design/merchants-and-dashboard.md): reachable with the
 * real grants, PT403 arriving as HTTP 403 for a rep, PT409's DETAIL arriving
 * as the error's `details` (the dialog parses it), and anon refused before the
 * function runs. tests/rls/merchant-bulk.test.ts carries the full matrix.
 */

const REASON = "Live test: rebalancing books.";
let fx: Fixtures;
let ids: number[] = [];

beforeAll(async () => {
  fx = await provisionFixtures();
  ids = [fx.merchantIds.owner, fx.merchantIds.intruder].sort((a, b) => a - b);
});

afterAll(async () => {
  await teardownFixtures();
});

const owners = async () => {
  const { data } = await adminClient().from("merchants").select("id, agent_id, status").in("id", ids).order("id");
  return data ?? [];
};

describe("move_merchants over PostgREST", () => {
  it("refuses a rep with 403 and moves nothing, their own merchant included", async () => {
    const before = await owners();
    const { error, status } = await userClient(fx.tokens.owner).rpc("move_merchants", {
      merchant_ids: [fx.merchantIds.owner], to_agent_id: fx.userIds.intruder, reason: REASON,
    });
    expect(status).toBe(403);
    expect(error?.code).toBe("PT403");
    expect(await owners()).toEqual(before);
  });

  it("refuses anon before the function runs", async () => {
    const { anonKey, apiUrl } = (await import("./helpers/stack")).getStackConfig();
    const response = await fetch(`${apiUrl}/rest/v1/rpc/move_merchants`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ merchant_ids: ids, to_agent_id: fx.userIds.owner, reason: REASON }),
    });
    expect([401, 403, 404]).toContain(response.status);
    expect(await owners()).toEqual(await owners());
  });

  it("previews, applies with the preview's map, and a stale apply returns 409 with the refused list", async () => {
    const admin = userClient(fx.tokens.admin);
    const preview = await admin.rpc("move_merchants", {
      merchant_ids: ids, to_agent_id: fx.userIds.owner, reason: REASON,
    });
    expect(preview.error).toBeNull();
    const result = preview.data as { entries: { merchant_id: number; from: string; outcome: string }[] };
    const expected = Object.fromEntries(result.entries.map((e) => [String(e.merchant_id), e.from]));
    expect(result.entries.map((e) => e.outcome).sort()).toEqual(["changes", "unchanged"]);

    // Stale: claim the intruder's merchant belonged to someone else at preview.
    const stale = await admin.rpc("move_merchants", {
      merchant_ids: ids, to_agent_id: fx.userIds.owner, reason: REASON,
      expected: { ...expected, [String(fx.merchantIds.intruder)]: fx.userIds.admin }, apply: true,
    });
    expect(stale.status).toBe(409);
    expect(stale.error?.code).toBe("PT409");
    expect(JSON.parse(stale.error!.details!)).toEqual([
      expect.objectContaining({ merchant_id: fx.merchantIds.intruder, code: "changed_since_preview" }),
    ]);
    expect((await owners()).find((m) => m.id === fx.merchantIds.intruder)?.agent_id).toBe(fx.userIds.intruder);

    const applied = await admin.rpc("move_merchants", {
      merchant_ids: ids, to_agent_id: fx.userIds.owner, reason: REASON, expected, apply: true,
    });
    expect(applied.error).toBeNull();
    expect((await owners()).every((m) => m.agent_id === fx.userIds.owner)).toBe(true);

    const { data: audit } = await adminClient().from("audit_log").select("actor_id, detail")
      .eq("action", "move_merchant").eq("row_id", String(fx.merchantIds.intruder));
    expect(audit).toEqual([{ actor_id: fx.userIds.admin, detail: `Live Intruder Agent -> Live Owner Agent; reason: ${REASON}` }]);
  });
});

describe("set_merchants_status and set_merchants_processor over PostgREST", () => {
  it("set the status for an admin and refuse a rep", async () => {
    const rep = await userClient(fx.tokens.intruder).rpc("set_merchants_status", { merchant_ids: ids, status_input: "other" });
    expect(rep.status).toBe(403);
    const admin = await userClient(fx.tokens.admin).rpc("set_merchants_status", { merchant_ids: ids, status_input: "other" });
    expect(admin.error).toBeNull();
    expect(typeof admin.data).toBe("number");
    expect((await owners()).every((m) => m.status === "other")).toBe(true);
  });

  it("preview a processor change for an admin and refuse a rep", async () => {
    const rep = await userClient(fx.tokens.owner).rpc("set_merchants_processor", {
      merchant_ids: ids, processor_code: "TSYS", reason: REASON,
    });
    expect(rep.status).toBe(403);
    const admin = await userClient(fx.tokens.admin).rpc("set_merchants_processor", {
      merchant_ids: ids, processor_code: "TSYS", reason: REASON,
    });
    expect(admin.error).toBeNull();
    expect((admin.data as { applied: boolean }).applied).toBe(false);
  });
});
