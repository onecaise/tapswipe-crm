/**
 * Partner login, step 2 (20261218150714): the seven definer functions that
 * decide ownership, and move_lead_to_lost, each as the partner, the
 * principal, the other rep, the admin and a partner whose principal is
 * deactivated. The owner test reads acting_agent_id(); the audit actor stays
 * auth.uid(), so a partner's delete is recorded as the partner's.
 *
 * Also pinned here: the invoker set stays invoker (prosecdef false), and a
 * deactivated rep with no delegation still gets "account is deactivated"
 * (PT403) from the pre-app functions, as before this migration.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_ID,
  AGENT_ID,
  OTHER_AGENT_ID,
  PARTNER_ID,
  asPlatform,
  asUser,
  createTestDb,
  resetData,
  rows,
  seedPartner,
  type TestDb,
} from "../helpers/db";
import { makeSubmittable } from "../helpers/pre-app-submittable";

const OFF_PARTNER_ID = "55555555-5555-5555-5555-555555555557";

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await resetData(db);
  await seedPartner(db, AGENT_ID, PARTNER_ID);
});

/** The partner-with-deactivated-principal persona: AGENT_ID switched off. */
async function principalOff(): Promise<void> {
  await seedPartner(db, AGENT_ID, OFF_PARTNER_ID);
  await asPlatform(db);
  await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
}

async function id(sql: string): Promise<number> {
  await asPlatform(db);
  const [r] = await rows<{ id: number }>(db, sql);
  return r.id;
}

async function call<T = Record<string, unknown>>(who: string, sql: string): Promise<T[]> {
  await asUser(db, who);
  try {
    return await rows<T>(db, sql);
  } finally {
    await asPlatform(db);
  }
}

async function error(who: string, sql: string): Promise<string> {
  await asUser(db, who);
  try {
    await db.exec(sql);
    return "no error";
  } catch (e) {
    const err = e as { code?: string; message?: string };
    return `${err.code}: ${err.message}`;
  } finally {
    await asPlatform(db);
  }
}

async function audit(): Promise<{ actor_id: string | null; action: string; table_name: string; row_id: string }[]> {
  await asPlatform(db);
  return rows(db, `select actor_id, action, table_name, row_id from audit_log order by id`);
}

const agentDraft = () => id(`select id from pre_apps where dba_name = 'Agent Draft App'`);
const otherDraft = () => id(`select id from pre_apps where dba_name = 'Other Draft App'`);

describe("check_duplicates(): own vs redacted against the acting id (it still only warns)", () => {
  beforeEach(async () => {
    await asPlatform(db);
    await db.exec(`
      insert into leads (agent_id, dba, contact_email) values
        ('${AGENT_ID}', 'Mine Dup Co', 'mine@dup.test'),
        ('${OTHER_AGENT_ID}', 'Theirs Dup Co', 'theirs@dup.test');`);
  });

  const vis = async (who: string, email: string) =>
    (
      await call<{ visibility: string; title: string | null }>(
        who,
        `select visibility, title from check_duplicates(contact_email_input => '${email}')`,
      )
    ).map((r) => `${r.visibility}:${r.title}`);

  it("the partner sees the principal's match in full and the other rep's redacted, like the principal", async () => {
    for (const who of [PARTNER_ID, AGENT_ID]) {
      expect(await vis(who, "mine@dup.test"), who).toEqual(["own:Mine Dup Co"]);
      expect(await vis(who, "theirs@dup.test"), who).toEqual(["redacted:null"]);
    }
  });

  it("the other rep and the admin are unchanged", async () => {
    expect(await vis(OTHER_AGENT_ID, "mine@dup.test")).toEqual(["redacted:null"]);
    expect(await vis(OTHER_AGENT_ID, "theirs@dup.test")).toEqual(["own:Theirs Dup Co"]);
    expect(await vis(ADMIN_ID, "mine@dup.test")).toEqual(["own:Mine Dup Co"]);
    expect(await vis(ADMIN_ID, "theirs@dup.test")).toEqual(["own:Theirs Dup Co"]);
  });

  it("a partner whose principal is off gets every match redacted, never own", async () => {
    await principalOff();
    expect(await vis(OFF_PARTNER_ID, "mine@dup.test")).toEqual(["redacted:null"]);
    expect(await vis(OFF_PARTNER_ID, "theirs@dup.test")).toEqual(["redacted:null"]);
  });
});

describe("pre_app_missing_fields() and pre_app_secrets_presence()", () => {
  for (const fn of ["pre_app_missing_fields", "pre_app_secrets_presence"]) {
    it(`${fn}: partner = principal = admin on the principal's pre-app; the other rep and an off partner get not found`, async () => {
      const mine = await agentDraft();
      const theirs = await otherDraft();
      for (const who of [PARTNER_ID, AGENT_ID, ADMIN_ID]) {
        expect((await call(who, `select * from ${fn}(${mine})`)).length, who).toBeGreaterThan(0);
      }
      expect(await error(PARTNER_ID, `select * from ${fn}(${theirs})`)).toMatch(/^PT404: pre-app not found/);
      expect(await error(OTHER_AGENT_ID, `select * from ${fn}(${mine})`)).toMatch(/^PT404: pre-app not found/);
      await principalOff();
      expect(await error(OFF_PARTNER_ID, `select * from ${fn}(${mine})`)).toMatch(/^PT404: pre-app not found/);
    });
  }

  it("the partner's answer equals the principal's", async () => {
    const mine = await agentDraft();
    expect(await call(PARTNER_ID, `select pre_app_missing_fields(${mine}) as m`)).toEqual(
      await call(AGENT_ID, `select pre_app_missing_fields(${mine}) as m`),
    );
    expect(await call(PARTNER_ID, `select * from pre_app_secrets_presence(${mine})`)).toEqual(
      await call(AGENT_ID, `select * from pre_app_secrets_presence(${mine})`),
    );
  });

  it("a deactivated rep (no delegation) still gets 'account is deactivated', as before", async () => {
    const mine = await agentDraft();
    await asPlatform(db);
    await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
    for (const fn of ["pre_app_missing_fields", "pre_app_secrets_presence", "submit_pre_app"]) {
      expect(await error(AGENT_ID, `select * from ${fn}(${mine})`), fn).toMatch(/^PT403: account is deactivated/);
    }
  });
});

describe("submit_pre_app()", () => {
  it("the partner submits the principal's draft; the snapshot is the principal's, the audit actor the partner", async () => {
    const mine = await agentDraft();
    await makeSubmittable(db, mine);
    await asPlatform(db);
    await db.exec(`update profiles set legal_name = 'Agent Legal', llc_legal_name = 'Agent LLC', split_rate_pct = 40 where id = '${AGENT_ID}';
                   update profiles set legal_name = 'Partner Legal', split_rate_pct = 10 where id = '${PARTNER_ID}';
                   delete from audit_log;`);
    expect(await call(PARTNER_ID, `select submit_pre_app(${mine}) as id`)).toEqual([{ id: mine }]);
    const [row] = await rows(db, `select status, rep_legal_name, rep_llc_legal_name, split_agent_pct::text from pre_apps where id = ${mine}`);
    expect(row).toEqual({ status: "submitted", rep_legal_name: "Agent Legal", rep_llc_legal_name: "Agent LLC", split_agent_pct: "40.00" });
    const submitted = (await audit()).filter((a) => a.action === "submit_pre_app");
    expect(submitted).toEqual([{ actor_id: PARTNER_ID, action: "submit_pre_app", table_name: "pre_apps", row_id: String(mine) }]);
  });

  it("refuses the other rep's draft (not found), and the principal's once the principal is off", async () => {
    const mine = await agentDraft();
    const theirs = await otherDraft();
    await makeSubmittable(db, theirs);
    expect(await error(PARTNER_ID, `select submit_pre_app(${theirs})`)).toMatch(/^PT404: pre-app not found/);
    await makeSubmittable(db, mine);
    await principalOff();
    expect(await error(OFF_PARTNER_ID, `select submit_pre_app(${mine})`)).toMatch(/^PT404: pre-app not found/);
  });

  it("the principal and the admin still submit; the other rep still cannot", async () => {
    const mine = await agentDraft();
    await makeSubmittable(db, mine);
    expect(await error(OTHER_AGENT_ID, `select submit_pre_app(${mine})`)).toMatch(/^PT404/);
    expect(await call(AGENT_ID, `select submit_pre_app(${mine}) as id`)).toEqual([{ id: mine }]);
    const theirs = await otherDraft();
    await makeSubmittable(db, theirs);
    expect(await call(ADMIN_ID, `select submit_pre_app(${theirs}) as id`)).toEqual([{ id: theirs }]);
  });
});

describe("reopen_pre_app()", () => {
  async function declined(owner: string): Promise<number> {
    await asPlatform(db);
    await db.exec(`select set_config('tapswipe.pre_app_transition', 'on', false)`);
    try {
      return await id(`insert into pre_apps (agent_id, status, dba_name, legal_business_name)
                       values ('${owner}', 'declined', 'Declined ${owner}', 'Declined LLC') returning id`);
    } finally {
      await db.exec(`select set_config('tapswipe.pre_app_transition', '', false)`);
    }
  }

  it("the partner reopens the principal's declined pre-app; audited as the partner", async () => {
    const mine = await declined(AGENT_ID);
    await db.exec(`delete from audit_log`);
    expect(await call(PARTNER_ID, `select reopen_pre_app(${mine}) as id`)).toEqual([{ id: mine }]);
    const [{ status }] = await rows<{ status: string }>(db, `select status from pre_apps where id = ${mine}`);
    expect(status).toBe("draft");
    expect((await audit()).filter((a) => a.action === "reopen_pre_app")).toEqual([
      { actor_id: PARTNER_ID, action: "reopen_pre_app", table_name: "pre_apps", row_id: String(mine) },
    ]);
  });

  it("refuses the other rep's, and the principal's when the principal is off; principal and admin unchanged", async () => {
    const mine = await declined(AGENT_ID);
    const theirs = await declined(OTHER_AGENT_ID);
    expect(await error(PARTNER_ID, `select reopen_pre_app(${theirs})`)).toMatch(/^PT404/);
    expect(await error(OTHER_AGENT_ID, `select reopen_pre_app(${mine})`)).toMatch(/^PT404/);
    expect(await call(ADMIN_ID, `select reopen_pre_app(${theirs}) as id`)).toEqual([{ id: theirs }]);
    await principalOff();
    expect(await error(OFF_PARTNER_ID, `select reopen_pre_app(${mine})`)).toMatch(/^PT404/);
    await db.exec(`update profiles set is_active = true where id = '${AGENT_ID}'`);
    expect(await call(AGENT_ID, `select reopen_pre_app(${mine}) as id`)).toEqual([{ id: mine }]);
  });
});

describe("delete_draft_pre_app() and delete_lost_lead(): the partner may delete, audited as the partner", () => {
  const draft = (owner: string) =>
    id(`insert into pre_apps (agent_id, dba_name, legal_business_name) values ('${owner}', 'Doomed ${owner}', 'Doomed LLC') returning id`);
  const lostLead = (owner: string) =>
    id(`insert into leads (agent_id, dba, status, lost_reason) values ('${owner}', 'Lost ${owner}', 'lost', 'gone') returning id`);

  it("delete_draft_pre_app: the partner previews and deletes the principal's draft; actor = partner", async () => {
    const mine = await draft(AGENT_ID);
    await asPlatform(db);
    await db.exec(`insert into notes (agent_id, owner_type, owner_id, body) values ('${AGENT_ID}', 'pre_app', ${mine}, 'n');
                   delete from audit_log;`);
    const [preview] = await call<{ r: { preview: boolean; notes: number } }>(PARTNER_ID, `select delete_draft_pre_app(${mine}, false) as r`);
    expect(preview.r).toMatchObject({ preview: true, notes: 1 });
    const [done] = await call<{ r: { deleted: boolean } }>(PARTNER_ID, `select delete_draft_pre_app(${mine}, true) as r`);
    expect(done.r).toMatchObject({ deleted: true });
    const trail = await audit();
    expect(trail.filter((a) => a.action === "pre_app_deleted")).toEqual([
      { actor_id: PARTNER_ID, action: "pre_app_deleted", table_name: "pre_apps", row_id: String(mine) },
    ]);
    // The row-level trail names the partner too, and as partner work.
    expect(trail.filter((a) => a.action !== "pre_app_deleted").map((a) => `${a.action} ${a.table_name}`).sort()).toEqual([
      "delegate_delete notes",
      "delegate_delete pre_apps",
    ]);
    expect(trail.every((a) => a.actor_id === PARTNER_ID)).toBe(true);
  });

  it("delete_draft_pre_app: other rep's draft and an off principal's draft are not found; principal and admin unchanged", async () => {
    const mine = await draft(AGENT_ID);
    const theirs = await draft(OTHER_AGENT_ID);
    expect(await error(PARTNER_ID, `select delete_draft_pre_app(${theirs}, true)`)).toMatch(/^P0002: Pre-app not found/);
    expect(await error(OTHER_AGENT_ID, `select delete_draft_pre_app(${mine}, true)`)).toMatch(/^P0002/);
    expect((await call<{ r: { deleted: boolean } }>(ADMIN_ID, `select delete_draft_pre_app(${theirs}, true) as r`))[0].r.deleted).toBe(true);
    await principalOff();
    expect(await error(OFF_PARTNER_ID, `select delete_draft_pre_app(${mine}, true)`)).toMatch(/^P0002/);
    await db.exec(`update profiles set is_active = true where id = '${AGENT_ID}'`);
    expect((await call<{ r: { deleted: boolean } }>(AGENT_ID, `select delete_draft_pre_app(${mine}, true) as r`))[0].r.deleted).toBe(true);
  });

  it("delete_lost_lead: the partner deletes the principal's lost lead; actor = partner", async () => {
    const mine = await lostLead(AGENT_ID);
    await db.exec(`delete from audit_log`);
    const [done] = await call<{ r: { deleted: boolean } }>(PARTNER_ID, `select delete_lost_lead(${mine}, true) as r`);
    expect(done.r).toMatchObject({ deleted: true });
    const trail = await audit();
    expect(trail).toEqual([
      { actor_id: PARTNER_ID, action: "lead_deleted", table_name: "leads", row_id: String(mine) },
      { actor_id: PARTNER_ID, action: "delegate_delete", table_name: "leads", row_id: String(mine) },
    ]);
  });

  it("delete_lost_lead: other rep's and an off principal's are not found; principal and admin unchanged", async () => {
    const mine = await lostLead(AGENT_ID);
    const theirs = await lostLead(OTHER_AGENT_ID);
    expect(await error(PARTNER_ID, `select delete_lost_lead(${theirs}, true)`)).toMatch(/^P0002: Lead not found/);
    expect(await error(OTHER_AGENT_ID, `select delete_lost_lead(${mine}, true)`)).toMatch(/^P0002/);
    expect((await call<{ r: { deleted: boolean } }>(ADMIN_ID, `select delete_lost_lead(${theirs}, true) as r`))[0].r.deleted).toBe(true);
    await principalOff();
    expect(await error(OFF_PARTNER_ID, `select delete_lost_lead(${mine}, true)`)).toMatch(/^P0002/);
    await db.exec(`update profiles set is_active = true where id = '${AGENT_ID}'`);
    expect((await call<{ r: { deleted: boolean } }>(AGENT_ID, `select delete_lost_lead(${mine}, true) as r`))[0].r.deleted).toBe(true);
  });
});

describe("move_lead_to_lost() (invoker): the Lost note in the lead's book, by the real author", () => {
  const leadOf = (owner: string) =>
    id(`insert into leads (agent_id, dba, status) values ('${owner}', 'Board ${owner}', 'new') returning id`);
  const lostNote = async (lead: number) =>
    rows(db, `select agent_id, created_by, body from notes where owner_type = 'lead' and owner_id = ${lead}`);

  it("the partner moves the principal's lead: note agent_id = principal, created_by = partner", async () => {
    const lead = await leadOf(AGENT_ID);
    await db.exec(`delete from audit_log`);
    expect(await call(PARTNER_ID, `select move_lead_to_lost(${lead}, 'new', 'Went elsewhere') as ok`)).toEqual([{ ok: true }]);
    await asPlatform(db);
    expect(await lostNote(lead)).toEqual([{ agent_id: AGENT_ID, created_by: PARTNER_ID, body: "Moved to Lost: Went elsewhere" }]);
    expect((await audit()).map((a) => `${a.actor_id === PARTNER_ID ? "partner" : a.actor_id} ${a.action} ${a.table_name}`)).toEqual([
      "partner delegate_update leads",
      "partner delegate_insert notes",
    ]);
  });

  it("the principal is unchanged (agent_id = created_by = principal, no audit row); the admin's note is now in the rep's book", async () => {
    const lead = await leadOf(AGENT_ID);
    await db.exec(`delete from audit_log`);
    expect(await call(AGENT_ID, `select move_lead_to_lost(${lead}, 'new', 'r') as ok`)).toEqual([{ ok: true }]);
    await asPlatform(db);
    expect(await lostNote(lead)).toEqual([{ agent_id: AGENT_ID, created_by: AGENT_ID, body: "Moved to Lost: r" }]);
    expect(await audit()).toEqual([]);

    const other = await leadOf(OTHER_AGENT_ID);
    expect(await call(ADMIN_ID, `select move_lead_to_lost(${other}, 'new', 'r') as ok`)).toEqual([{ ok: true }]);
    await asPlatform(db);
    expect(await lostNote(other)).toEqual([{ agent_id: OTHER_AGENT_ID, created_by: ADMIN_ID, body: "Moved to Lost: r" }]);
  });

  it("the other rep and an off partner move nothing (the lead is invisible to them)", async () => {
    const lead = await leadOf(AGENT_ID);
    expect(await call(OTHER_AGENT_ID, `select move_lead_to_lost(${lead}, 'new', 'r') as ok`)).toEqual([{ ok: false }]);
    expect(await call(PARTNER_ID, `select move_lead_to_lost(${await leadOf(OTHER_AGENT_ID)}, 'new', 'r') as ok`)).toEqual([{ ok: false }]);
    await principalOff();
    expect(await call(OFF_PARTNER_ID, `select move_lead_to_lost(${lead}, 'new', 'r') as ok`)).toEqual([{ ok: false }]);
    await asPlatform(db);
    expect(await lostNote(lead)).toEqual([]);
  });
});

describe("the invoker set stays invoker", () => {
  it("prosecdef is false for every one of them", async () => {
    await asPlatform(db);
    const got = await rows<{ proname: string; prosecdef: boolean }>(
      db,
      `select proname, prosecdef from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and proname in ('search_crm', 'dashboard_counts', 'rep_payout_summary',
                          'merchant_processor_summary', 'lead_board_counts', 'move_lead_to_lost',
                          'payout_period_summary', 'convert_ghost_sheet_to_lead')
        order by proname`,
    );
    expect(got.map((r) => r.proname)).toEqual([
      "convert_ghost_sheet_to_lead",
      "dashboard_counts",
      "lead_board_counts",
      "merchant_processor_summary",
      "move_lead_to_lost",
      "payout_period_summary",
      "rep_payout_summary",
      "search_crm",
    ]);
    expect(got.every((r) => r.prosecdef === false)).toBe(true);
  });
});
