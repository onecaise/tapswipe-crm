import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PERSONA_EMAILS,
  adminClient,
  anonClient,
  clearAgentDelegates,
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
 *
 * Step 2 (20261218150714) adds notes.created_by and tasks.created_by, NO
 * ACTION too: the partner writes a note in the principal's book through
 * PostgREST, so the row carries the PRINCIPAL's agent_id and the PARTNER's
 * created_by. With the delegations gone it still blocks deleting the partner,
 * and deleteUserCompletely() clears it by created_by while the principal --
 * and the principal's own notes -- stay.
 */

const PARTNER_EMAIL = "live-partner@tapswipe.test";
const PARTNER_PASSWORD = "live-partner-password-1";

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
    password: PARTNER_PASSWORD,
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

  it("a note the partner wrote in the principal's book is the principal's, authored by the partner", async () => {
    const { data: session, error: signInError } = await anonClient().auth.signInWithPassword({
      email: PARTNER_EMAIL,
      password: PARTNER_PASSWORD,
    });
    if (signInError) throw signInError;
    const asPartner = userClient(session.session!.access_token);
    const { data: note, error } = await asPartner
      .from("notes")
      .insert({ agent_id: fx.userIds.owner, owner_type: "lead", owner_id: fx.ownerIds.owner.lead, body: "Partner wrote this" })
      .select("agent_id, created_by")
      .single();
    expect(error).toBeNull();
    expect(note).toEqual({ agent_id: fx.userIds.owner, created_by: partnerId });

    // Audited as the partner's delegate work, not as cross-agent.
    const admin = adminClient();
    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id, action")
      .eq("table_name", "notes")
      .eq("actor_id", partnerId);
    expect(audit).toEqual([{ actor_id: partnerId, action: "delegate_insert" }]);
  });

  it("the service role (seeds, fixtures, Edge Functions: no JWT user) is credited as the row's owner, whatever it sends", async () => {
    const admin = adminClient();
    const base = { agent_id: fx.userIds.owner, owner_type: "lead", owner_id: fx.ownerIds.owner.lead };
    const { data: plain, error: plainError } = await admin
      .from("notes")
      .insert({ ...base, body: "Service note" })
      .select("created_by")
      .single();
    expect(plainError).toBeNull();
    expect(plain).toEqual({ created_by: fx.userIds.owner });
    const { data: spoofed, error: spoofError } = await admin
      .from("tasks")
      .insert({ ...base, title: "Service task", created_by: partnerId })
      .select("created_by")
      .single();
    expect(spoofError).toBeNull();
    expect(spoofed).toEqual({ created_by: fx.userIds.owner });
  });

  it("that note alone blocks deleting the partner once the delegations are gone", async () => {
    const admin = adminClient();
    await clearAgentDelegates(admin, partnerId);
    // The delegate_insert row names the partner as actor and would block too
    // (audit_log.actor_id, NO ACTION): cleared, so the note is the only obstacle.
    await admin.from("audit_log").delete().eq("actor_id", partnerId);
    await admin.from("audit_log").delete().eq("row_id", partnerId);
    const { error } = await admin.auth.admin.deleteUser(partnerId);
    expect(error).not.toBeNull();
    const { data: still } = await admin.from("profiles").select("id").eq("id", partnerId);
    expect(still).toEqual([{ id: partnerId }]);
  });

  it("deleteUserCompletely removes the partner and their note, and leaves the principal's own notes", async () => {
    const admin = adminClient();
    const { count: ownBefore } = await admin
      .from("notes")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", fx.userIds.owner)
      .neq("created_by", partnerId);
    await expect(deleteUserCompletely(partnerId)).resolves.toBeUndefined();
    expect((await admin.from("profiles").select("id").eq("id", partnerId)).data).toEqual([]);
    expect((await admin.from("notes").select("id").eq("created_by", partnerId)).data).toEqual([]);
    const { count: ownAfter } = await admin
      .from("notes")
      .select("id", { count: "exact", head: true })
      .eq("agent_id", fx.userIds.owner);
    expect(ownAfter).toBe(ownBefore);
    expect((await admin.from("profiles").select("id").eq("id", fx.userIds.owner)).data).toEqual([{ id: fx.userIds.owner }]);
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

  it("left no delegation naming the partner either", async () => {
    const admin = adminClient();
    expect((await admin.from("agent_delegates").select("id").eq("delegate_id", partnerId)).data).toEqual([]);
    expect((await admin.from("profiles").select("id").eq("id", partnerId)).data).toEqual([]);
  });
});
