import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PERSONA_EMAILS,
  adminClient,
  deleteUserCompletely,
  provisionFixtures,
  teardownFixtures,
  userClient,
  type Fixtures,
} from "./helpers/stack";

/**
 * The teardowns against a partner login (20261217163453), with agent_delegates
 * NON-EMPTY: the shape of tests/live/override-teardown.test.ts.
 *
 * agent_delegates.delegate_id and .principal_id both reference profiles(id)
 * with NO ACTION, so a delegation row -- live, or revoked history -- blocks
 * deleting either login. Here the OWNER persona is the principal of an ad-hoc
 * partner login, with one revoked row and one live row. This file proves the
 * obstacle is real, then that teardownFixtures() (which deletes the principal)
 * and deleteUserCompletely() (which deletes the partner) both succeed and
 * leave nothing behind.
 *
 * The delegation is made through the real RPC as the admin persona; the
 * service role cannot insert into agent_delegates (it holds SELECT and DELETE
 * only). No Edge Function is called, so no skipWhenFunctionsDown.
 */

const PARTNER_EMAIL = "live-partner@tapswipe.test";

let fx: Fixtures;
let partnerId: string;

async function removeStalePartner(): Promise<void> {
  const admin = adminClient();
  const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const stale = data?.users.find((u) => u.email === PARTNER_EMAIL);
  if (stale) await deleteUserCompletely(stale.id);
}

beforeAll(async () => {
  await removeStalePartner();
  fx = await provisionFixtures();
  const admin = adminClient();

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: PARTNER_EMAIL,
    password: "live-partner-password-1",
    email_confirm: true,
  });
  if (createError || !created.user) throw new Error(`createUser: ${createError?.message}`);
  partnerId = created.user.id;
  const { error: profileError } = await admin.from("profiles").insert({
    id: partnerId,
    full_name: "Live Partner",
    email: PARTNER_EMAIL,
    role: "agent",
    is_active: true,
  });
  if (profileError) throw new Error(`profile insert: ${profileError.message}`);

  const { error: directError } = await admin
    .from("agent_delegates")
    .insert({ delegate_id: partnerId, principal_id: fx.userIds.owner });
  if (!directError) throw new Error("service_role inserted into agent_delegates; it must not be able to");

  const asAdmin = userClient(fx.tokens.admin);
  const reason = "Live teardown fixture partner.";
  const first = await asAdmin.rpc("add_agent_delegate", {
    delegate_id_input: partnerId,
    principal_id_input: fx.userIds.owner,
    reason_input: reason,
  });
  if (first.error) throw new Error(`add_agent_delegate: ${first.error.message}`);
  const revoked = await asAdmin.rpc("revoke_agent_delegate", {
    delegation_id_input: first.data as number,
    reason_input: reason,
  });
  if (revoked.error) throw new Error(`revoke_agent_delegate: ${revoked.error.message}`);
  const second = await asAdmin.rpc("add_agent_delegate", {
    delegate_id_input: partnerId,
    principal_id_input: fx.userIds.owner,
    reason_input: reason,
  });
  if (second.error) throw new Error(`add_agent_delegate again: ${second.error.message}`);
});

afterAll(async () => {
  // Idempotent safety net when a test below failed part-way.
  await teardownFixtures();
  await removeStalePartner();
});

describe("teardowns with a partner login on a persona", () => {
  it("is a real obstacle: the partner's account cannot be deleted while a delegation names it", async () => {
    const admin = adminClient();
    const { data: rowsBefore } = await admin
      .from("agent_delegates")
      .select("id, revoked_at")
      .eq("delegate_id", partnerId);
    expect(rowsBefore?.length).toBe(2);

    const { error } = await admin.auth.admin.deleteUser(partnerId);
    expect(error).not.toBeNull();
    const { data: still } = await admin.from("profiles").select("id").eq("id", partnerId);
    expect(still).toEqual([{ id: partnerId }]);
  });

  it("teardownFixtures removes the principal and every delegation naming them", async () => {
    await expect(teardownFixtures()).resolves.toBeUndefined();
    const admin = adminClient();
    expect((await admin.from("agent_delegates").select("id").eq("principal_id", fx.userIds.owner)).data).toEqual([]);
    const { data: profiles } = await admin
      .from("profiles")
      .select("email")
      .in("email", Object.values(PERSONA_EMAILS));
    expect(profiles).toEqual([]);
  });

  it("deleteUserCompletely removes the partner login", async () => {
    await expect(deleteUserCompletely(partnerId)).resolves.toBeUndefined();
    const admin = adminClient();
    expect((await admin.from("agent_delegates").select("id").eq("delegate_id", partnerId)).data).toEqual([]);
    expect((await admin.from("profiles").select("id").eq("id", partnerId)).data).toEqual([]);
  });
});
