import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  deleteUserCompletely,
  invoke,
  skipWhenFunctionsDown,
  userClient,
  warmFunctions,
} from "./helpers/stack";

/**
 * Partner login, step 2 (20261218150714), through the two secrets Edge
 * Functions over real HTTP. Neither function was changed: each authorizes
 * through the caller-scoped client, so the switched pre_apps policies are
 * what let a partner in, and the audit row names the JWT's user -- the
 * partner, never the principal.
 *
 *   - submit on the principal's draft: 200, audit actor = the partner;
 *   - read: 200 last-four on the principal's pre-app, 404 on another rep's,
 *     indistinguishable from a missing id;
 *   - reveal: 403 before any record is looked up (the partner is not admin);
 *   - principal deactivated: submit and read both 404 (the partner's book is
 *     empty), which is the same answer as "not yours".
 *
 * Its own personas, like tests/live/pre-app-secrets.test.ts: nothing else
 * wants a partner on a pre-app.
 */

const PASSWORD = "live-partner-secrets-123";
const EMAILS = {
  principal: "live-psec-principal@tapswipe.test",
  partner: "live-psec-partner@tapswipe.test",
  other: "live-psec-other@tapswipe.test",
  admin: "live-psec-admin@tapswipe.test",
};
const ROUTING = "021000021";
const ACCOUNT = "000123454321";

type Persona = { id: string; token: string };
let principal: Persona;
let partner: Persona;
let other: Persona;
let admin: Persona;
let principalPreApp: number;
let otherPreApp: number;

const FUNCTIONS_DOWN = skipWhenFunctionsDown();

async function removeStale(): Promise<void> {
  const service = adminClient();
  const { data } = await service.auth.admin.listUsers({ perPage: 1000 });
  const wanted = new Set(Object.values(EMAILS));
  const stale = (data?.users ?? []).filter((u) => u.email && wanted.has(u.email));
  // Delegations first (both columns NO ACTION), then each user's pre-apps
  // (and their audit rows), then the user with the shared helper.
  for (const user of stale) {
    await service.from("agent_delegates").delete().or(`delegate_id.eq.${user.id},principal_id.eq.${user.id}`);
  }
  for (const user of stale) {
    const { data: apps } = await service.from("pre_apps").select("id").eq("agent_id", user.id);
    const ids = (apps ?? []).map((a) => String(a.id));
    await service.from("pre_apps").delete().eq("agent_id", user.id);
    if (ids.length > 0) await service.from("audit_log").delete().in("row_id", ids).eq("table_name", "pre_apps");
    if (ids.length > 0) await service.from("audit_log").delete().in("row_id", ids).like("action", "%pre_app_secrets%");
  }
  for (const user of stale) await deleteUserCompletely(user.id);
}

async function makePersona(email: string, role: "agent" | "admin"): Promise<Persona> {
  const service = adminClient();
  const { data: created, error } = await service.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error || !created.user) throw new Error(`createUser ${email}: ${error?.message}`);
  const { error: profileError } = await service
    .from("profiles")
    .insert({ id: created.user.id, full_name: email, email, role, is_active: true });
  if (profileError) throw new Error(`profile ${email}: ${profileError.message}`);
  const { data: session, error: signInError } = await anonClient().auth.signInWithPassword({ email, password: PASSWORD });
  if (signInError) throw signInError;
  return { id: created.user.id, token: session.session!.access_token };
}

async function makeDraft(agentId: string, dba: string): Promise<number> {
  const { data, error } = await adminClient()
    .from("pre_apps")
    .insert({ agent_id: agentId, dba_name: dba, legal_business_name: `${dba} LLC` })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as number;
}

async function setActive(id: string, active: boolean): Promise<void> {
  const { error } = await adminClient().from("profiles").update({ is_active: active }).eq("id", id);
  if (error) throw error;
}

const submitBanking = (preAppId: number, token: string) =>
  invoke(
    "submit-pre-app-secrets",
    { secrets: [{ kind: "banking", pre_app_id: preAppId, aba_routing: ROUTING, account_number: ACCOUNT }] },
    token,
  );

const read = (preAppId: number, token: string) => invoke("read-pre-app-secrets", { pre_app_id: preAppId }, token);

beforeAll(async () => {
  if (FUNCTIONS_DOWN) return;
  await warmFunctions(["submit-pre-app-secrets", "read-pre-app-secrets"]);
  await removeStale();

  principal = await makePersona(EMAILS.principal, "agent");
  partner = await makePersona(EMAILS.partner, "agent");
  other = await makePersona(EMAILS.other, "agent");
  admin = await makePersona(EMAILS.admin, "admin");
  principalPreApp = await makeDraft(principal.id, "Partner Secrets Co");
  otherPreApp = await makeDraft(other.id, "Other Secrets Co");

  const { error } = await userClient(admin.token).rpc("add_agent_delegate", {
    delegate_id_input: partner.id,
    principal_id_input: principal.id,
    reason_input: "Live partner secrets fixture.",
  });
  if (error) throw new Error(`add_agent_delegate: ${error.message}`);
}, 120_000);

afterAll(async () => {
  if (FUNCTIONS_DOWN) return;
  await removeStale();
}, 120_000);

describe.skipIf(FUNCTIONS_DOWN)("the secrets functions for a partner login", () => {
  it("submit on the principal's draft succeeds, audited as the partner", async () => {
    const res = await submitBanking(principalPreApp, partner.token);
    expect(res.status, res.raw).toBe(200);

    const { data } = await adminClient()
      .from("audit_log")
      .select("actor_id, action")
      .eq("row_id", String(principalPreApp))
      .like("action", "submit_pre_app_secrets%");
    expect(data).toEqual([{ actor_id: partner.id, action: expect.stringMatching(/^submit_pre_app_secrets/) }]);
  });

  it("read gives the last four on the principal's pre-app, never the full value", async () => {
    const res = await read(principalPreApp, partner.token);
    expect(res.status, res.raw).toBe(200);
    expect(res.body.tier).toBe("last4");
    expect(res.raw).toContain("4321");
    expect(res.raw).not.toContain(ACCOUNT);
    expect(res.raw).not.toContain(ROUTING);

    const { data } = await adminClient()
      .from("audit_log")
      .select("actor_id")
      .eq("row_id", String(principalPreApp))
      .eq("action", "read_pre_app_secrets:last4");
    expect(data).toEqual([{ actor_id: partner.id }]);
  });

  it("another rep's pre-app is a 404, identical to a missing one, for read and for submit", async () => {
    const notYours = await read(otherPreApp, partner.token);
    const missing = await read(987654, partner.token);
    expect(notYours.status).toBe(404);
    expect(notYours.body).toEqual(missing.body);
    expect((await submitBanking(otherPreApp, partner.token)).status).toBe(404);
  });

  it("reveal is 403 before any lookup: the same answer for the principal's pre-app and a missing one", async () => {
    const mine = await invoke("read-pre-app-secrets", { pre_app_id: principalPreApp, reveal: { field: "account_number" } }, partner.token);
    const missing = await invoke("read-pre-app-secrets", { pre_app_id: 987654, reveal: { field: "account_number" } }, partner.token);
    expect(mine.status).toBe(403);
    expect(mine.body).toEqual(missing.body);
    expect(mine.raw).not.toContain(ACCOUNT);
  });

  it("with the principal deactivated, both are 404: the partner's book is empty", async () => {
    await setActive(principal.id, false);
    try {
      const r = await read(principalPreApp, partner.token);
      const s = await submitBanking(principalPreApp, partner.token);
      expect(r.status, r.raw).toBe(404);
      expect(s.status, s.raw).toBe(404);
      expect(r.body).toEqual((await read(987654, partner.token)).body);
    } finally {
      await setActive(principal.id, true);
    }
    // And back again once the principal is active.
    expect((await read(principalPreApp, partner.token)).status).toBe(200);
  });
});
