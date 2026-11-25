import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  getStackConfig,
  provisionFixtures,
  teardownFixtures,
  userClient,
  type Fixtures,
} from "./helpers/stack";

/**
 * The dashboard lead board's two functions through PostgREST on the local
 * stack (phase 3a of docs/design/merchants-and-dashboard.md): the real grants
 * and the real auth schema, which the hermetic shim only imitates --
 * move_lead_to_lost() is security invoker and calls auth.uid() as the caller.
 * tests/rls/lead-board.test.ts and move-lead-to-lost.test.ts carry the matrix.
 */

let fx: Fixtures;

beforeAll(async () => {
  fx = await provisionFixtures();
});

afterAll(async () => {
  // The note this suite writes is authored by a persona, and notes.agent_id
  // (no ON DELETE) would block teardownFixtures() deleting that persona.
  await adminClient().from("notes").delete().like("body", "Moved to Lost: Live:%");
  await teardownFixtures();
});

const leadOf = async (id: number) =>
  (await adminClient().from("leads").select("status, lost_reason").eq("id", id).single()).data;

describe("lead_board_counts over PostgREST", () => {
  it("counts a rep's own leads, and nothing when the rep names another rep", async () => {
    const owner = userClient(fx.tokens.owner);
    const own = await owner.rpc("lead_board_counts", { agent_id_input: null });
    expect(own.error).toBeNull();
    const total = (own.data as { n: number | string }[]).reduce((sum, row) => sum + Number(row.n), 0);
    const { count } = await adminClient().from("leads").select("id", { count: "exact", head: true }).eq("agent_id", fx.userIds.owner);
    expect(total).toBe(count);

    const theirs = await owner.rpc("lead_board_counts", { agent_id_input: fx.userIds.intruder });
    expect(theirs.data).toEqual([]);
  });

  it("refuses anon before the function runs", async () => {
    const { apiUrl, anonKey } = getStackConfig();
    const response = await fetch(`${apiUrl}/rest/v1/rpc/lead_board_counts`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id_input: null }),
    });
    expect([401, 403, 404]).toContain(response.status);
  });
});

describe("move_lead_to_lost over PostgREST", () => {
  it("moves the owner's lead and writes their note, as the caller", async () => {
    const lead = fx.ownerIds.owner.lead;
    const { status: from } = (await leadOf(lead))!;
    const { data, error } = await userClient(fx.tokens.owner).rpc("move_lead_to_lost", {
      lead_id_input: lead, from_status_input: from, reason_input: "Live: went with another processor.",
    });
    expect(error).toBeNull();
    expect(data).toBe(true);
    expect(await leadOf(lead)).toEqual({ status: "lost", lost_reason: "Live: went with another processor." });
    const { data: notes } = await adminClient().from("notes").select("agent_id, body")
      .eq("owner_type", "lead").eq("owner_id", lead).like("body", "Moved to Lost:%");
    expect(notes).toEqual([{ agent_id: fx.userIds.owner, body: "Moved to Lost: Live: went with another processor." }]);
  });

  it("answers false to a rep aiming at another rep's lead, and to a deactivated rep, writing nothing", async () => {
    const lead = fx.ownerIds.intruder.lead;
    const before = await leadOf(lead);
    for (const persona of ["owner", "deactivated"] as const) {
      const target = persona === "owner" ? lead : fx.ownerIds.deactivated.lead;
      const { status: from } = (await leadOf(target))!;
      const { data, error } = await userClient(fx.tokens[persona]).rpc("move_lead_to_lost", {
        lead_id_input: target, from_status_input: from, reason_input: "Live: should not land.",
      });
      expect(error, persona).toBeNull();
      expect(data, persona).toBe(false);
    }
    expect(await leadOf(lead)).toEqual(before);
  });

  it("shows a blank reason's own message (22023 -> 400)", async () => {
    const { error, status } = await userClient(fx.tokens.owner).rpc("move_lead_to_lost", {
      lead_id_input: fx.ownerIds.owner.lead, from_status_input: "new", reason_input: "   ",
    });
    expect(status).toBe(400);
    expect(error?.message).toBe("Say why the lead was lost.");
  });
});
