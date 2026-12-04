import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { anonClient, provisionFixtures, teardownFixtures, userClient, type Fixtures } from "./helpers/stack";

/**
 * Part C's KPI aggregates over PostgREST: callable by a signed-in user, scoped
 * by RLS (a rep naming another person gets nothing), refused to anon.
 * tests/rls/dashboard-kpis.test.ts owns the sums.
 */

let fx: Fixtures;

beforeAll(async () => {
  fx = await provisionFixtures();
});

afterAll(async () => {
  await teardownFixtures();
});

describe("the KPI functions over the Data API", () => {
  it("answer a rep, and give them nothing for someone else's id", async () => {
    const rep = userClient(fx.tokens.owner);
    for (const [fn, args] of [
      ["kpi_residual_months", { agent_id_input: fx.userIds.intruder, processor_input: null }],
      ["kpi_pre_app_months", { agent_id_input: fx.userIds.intruder, processor_input: null }],
      ["kpi_ticket_months", { agent_id_input: fx.userIds.intruder }],
    ] as const) {
      const r = await rep.rpc(fn, args);
      expect(r.error, `${fn}: ${r.error?.message}`).toBeNull();
      expect(r.data, fn).toEqual([]);
    }
    const own = await rep.rpc("kpi_ticket_months", { agent_id_input: null });
    expect(own.error).toBeNull();
  });

  it("refuse anon", async () => {
    for (const fn of ["kpi_residual_months", "kpi_pre_app_months", "kpi_ticket_months"]) {
      const r = await anonClient().rpc(fn, { agent_id_input: null });
      expect(r.error, fn).not.toBeNull();
    }
  });
});
