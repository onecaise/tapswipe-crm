import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  provisionFixtures,
  teardownFixtures,
  userClient,
  type Fixtures,
} from "./helpers/stack";

/**
 * Part B over PostgREST: the direct DELETE is refused for every signed-in
 * caller, and the two audited functions are the path, with their refusals
 * arriving as readable messages (tests/rls/delete-drafts-lost.test.ts owns
 * the rules).
 */

let fx: Fixtures;
const service = () => adminClient();

async function lostLead(owner: string, dba: string): Promise<number> {
  const { data, error } = await service()
    .from("leads")
    .insert({ agent_id: owner, dba, status: "lost", lost_reason: "went elsewhere" })
    .select("id")
    .single();
  if (error || !data) throw new Error(`lost lead: ${error?.message}`);
  return data.id as number;
}

async function draft(owner: string, name: string): Promise<number> {
  const { data, error } = await service()
    .from("pre_apps")
    .insert({ agent_id: owner, dba_name: name, legal_business_name: `${name} LLC` })
    .select("id")
    .single();
  if (error || !data) throw new Error(`draft: ${error?.message}`);
  return data.id as number;
}

beforeAll(async () => {
  fx = await provisionFixtures();
});

afterAll(async () => {
  await service().from("audit_log").delete().in("action", ["lead_deleted", "pre_app_deleted"]);
  await service().from("leads").delete().like("dba", "Live Delete %");
  await service().from("pre_apps").delete().like("dba_name", "Live Delete %");
  await teardownFixtures();
});

describe("no direct DELETE over the Data API", () => {
  it("refuses a rep and an admin alike, even for a lost lead", async () => {
    const id = await lostLead(fx.userIds.owner, "Live Delete Direct");
    for (const who of ["owner", "admin"] as const) {
      const r = await userClient(fx.tokens[who]).from("leads").delete().eq("id", id);
      expect(r.error?.code, who).toBe("42501");
    }
    const { count } = await service().from("leads").select("id", { count: "exact", head: true }).eq("id", id);
    expect(count).toBe(1);
  });
});

describe("delete_lost_lead / delete_draft_pre_app over the Data API", () => {
  it("previews, then deletes the owner's lost lead and audits it", async () => {
    const id = await lostLead(fx.userIds.owner, "Live Delete Lead");
    const rep = userClient(fx.tokens.owner);
    const preview = await rep.rpc("delete_lost_lead", { lead_id_input: id, apply_input: false });
    expect(preview.error, preview.error?.message).toBeNull();
    expect(preview.data).toMatchObject({ preview: true, id, name: "Live Delete Lead", status: "lost" });

    const done = await rep.rpc("delete_lost_lead", { lead_id_input: id, apply_input: true });
    expect(done.error, done.error?.message).toBeNull();
    expect(done.data).toMatchObject({ deleted: true, id });
    const audit = await service().from("audit_log").select("actor_id, detail").eq("action", "lead_deleted").eq("row_id", String(id));
    expect(audit.data).toHaveLength(1);
    expect(audit.data![0].actor_id).toBe(fx.userIds.owner);
  });

  it("answers another rep 'not found' with nothing deleted", async () => {
    const id = await draft(fx.userIds.owner, "Live Delete Draft");
    const r = await userClient(fx.tokens.intruder).rpc("delete_draft_pre_app", { pre_app_id_input: id, apply_input: true });
    expect(r.error?.code).toBe("P0002");
    expect(r.error?.message).toBe("Pre-app not found.");
    const { count } = await service().from("pre_apps").select("id", { count: "exact", head: true }).eq("id", id);
    expect(count).toBe(1);
  });

  it("refuses a lead that is not lost with a readable message, for an admin too", async () => {
    const { data } = await service()
      .from("leads")
      .insert({ agent_id: fx.userIds.owner, dba: "Live Delete Open", status: "new" })
      .select("id")
      .single();
    const r = await userClient(fx.tokens.admin).rpc("delete_lost_lead", { lead_id_input: data!.id, apply_input: true });
    expect(r.error?.code).toBe("PT409");
    expect(r.error?.message).toBe("Only a lost lead can be deleted. Move it to Lost first.");
  });
});
