import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_ID,
  AGENT_ID,
  OTHER_AGENT_ID,
  asPlatform,
  asUser,
  createTestDb,
  resetData,
  rows,
  type TestDb,
} from "../helpers/db";

/**
 * move_lead_to_lost() (20261125180000, phase 3a of
 * docs/design/merchants-and-dashboard.md, §3.4): a lead's move to Lost and
 * its reason as a note, together or not at all, as the caller (security
 * invoker -- RLS decides both writes).
 */

type DbError = { code?: string; message: string };

let db: TestDb;
let leadA: number;
let otherLead: number;

beforeAll(async () => {
  db = await createTestDb();
});

beforeEach(async () => {
  await resetData(db);
  await asPlatform(db);
  await db.exec(`update leads set status = 'contacted' where dba = 'Agent Lead A'; delete from audit_log;`);
  [{ id: leadA }] = await rows<{ id: number }>(db, `select id from leads where dba = 'Agent Lead A'`);
  [{ id: otherLead }] = await rows<{ id: number }>(db, `select id from leads where dba = 'Other Agent Lead'`);
});

afterAll(async () => {
  await db?.close();
});

async function lose(who: string | null, id: number, from: string, reason: string | null): Promise<boolean | DbError> {
  await asUser(db, who);
  try {
    const [{ r }] = await rows<{ r: boolean }>(
      db,
      `select move_lead_to_lost(${id}, '${from}', ${reason === null ? "null" : `'${reason.replace(/'/g, "''")}'`}) as r`,
    );
    return r;
  } catch (error) {
    return error as DbError;
  } finally {
    await asPlatform(db);
  }
}

async function leadOf(id: number) {
  await asPlatform(db);
  const [lead] = await rows<{ status: string; lost_reason: string | null }>(
    db, `select status, lost_reason from leads where id = ${id}`);
  return lead;
}

async function lostNotes(id: number) {
  await asPlatform(db);
  return rows<{ agent_id: string; owner_type: string; body: string }>(
    db, `select agent_id, owner_type, body from notes where owner_type = 'lead' and owner_id = ${id} and body like 'Moved to Lost:%' order by id`);
}

describe("move_lead_to_lost", () => {
  it("is security invoker with search_path pinned, and no EXECUTE for anon or PUBLIC", async () => {
    await asPlatform(db);
    const [fn] = await rows<{ prosecdef: boolean; proconfig: string[]; anon: boolean; authn: boolean; acl: string }>(
      db,
      `select prosecdef, proconfig,
              has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as authn,
              proacl::text as acl
         from pg_proc where oid = 'public.move_lead_to_lost(int, text, text)'::regprocedure`,
    );
    expect(fn.prosecdef).toBe(false);
    expect(fn.proconfig).toContain("search_path=public, pg_temp");
    expect(fn).toMatchObject({ anon: false, authn: true });
    expect(fn.acl).not.toMatch(/(^|[{,])=X/);
  });

  it("moves a rep's own lead to Lost and leaves exactly one note by them", async () => {
    expect(await lose(AGENT_ID, leadA, "contacted", "  Went with Square.  ")).toBe(true);
    expect(await leadOf(leadA)).toEqual({ status: "lost", lost_reason: "Went with Square." });
    expect(await lostNotes(leadA)).toEqual([
      { agent_id: AGENT_ID, owner_type: "lead", body: "Moved to Lost: Went with Square." },
    ]);
  });

  it("returns false and writes nothing when the lead moved since the board loaded", async () => {
    expect(await lose(AGENT_ID, leadA, "new", "Went with Square.")).toBe(false);
    expect(await leadOf(leadA)).toEqual({ status: "contacted", lost_reason: null });
    expect(await lostNotes(leadA)).toEqual([]);
  });

  it("returns false and writes nothing on another rep's lead", async () => {
    expect(await lose(AGENT_ID, otherLead, "new", "Not mine but trying.")).toBe(false);
    expect((await leadOf(otherLead)).status).toBe("new");
    expect(await lostNotes(otherLead)).toEqual([]);
  });

  it("returns false for a deactivated rep, even on their own lead", async () => {
    await asPlatform(db);
    await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
    expect(await lose(AGENT_ID, leadA, "contacted", "Went with Square.")).toBe(false);
    expect((await leadOf(leadA)).status).toBe("contacted");
    expect(await lostNotes(leadA)).toEqual([]);
  });

  it("refuses a blank, missing or over-long reason, and a lead already lost (22023), writing nothing", async () => {
    for (const [from, reason] of [
      ["contacted", ""], ["contacted", "   "], ["contacted", null], ["contacted", "x".repeat(1001)], ["lost", "Already lost."],
    ] as const) {
      const result = await lose(AGENT_ID, leadA, from, reason);
      expect((result as DbError).code, `${from} / ${String(reason).slice(0, 10)}`).toBe("22023");
    }
    expect(await leadOf(leadA)).toEqual({ status: "contacted", lost_reason: null });
    expect(await lostNotes(leadA)).toEqual([]);
    expect(await lose(AGENT_ID, leadA, "contacted", "x".repeat(1000))).toBe(true);
  });

  it("lets an admin move a rep's lead: the note is in the rep's book, written by the admin, and both cross-agent rows are written", async () => {
    // Changed by 20261218150714 (partner login, step 2): the Lost note's
    // agent_id is the LEAD's owner and created_by the person, so an admin's
    // (or a partner login's) move writes into the rep's book. Until then the
    // note carried agent_id = the admin and the rep could not read it.
    expect(await lose(ADMIN_ID, otherLead, "new", "Merchant closed the shop.")).toBe(true);
    expect(await lostNotes(otherLead)).toEqual([
      { agent_id: OTHER_AGENT_ID, owner_type: "lead", body: "Moved to Lost: Merchant closed the shop." },
    ]);
    await asPlatform(db);
    const [{ created_by }] = await rows<{ created_by: string }>(
      db, `select created_by from notes where owner_type = 'lead' and owner_id = ${otherLead} and body like 'Moved to Lost:%'`);
    expect(created_by).toBe(ADMIN_ID);
    const audit = await rows<{ actor_id: string; action: string }>(
      db, `select actor_id, action from audit_log where table_name = 'leads' and row_id = '${otherLead}'`);
    expect(audit).toEqual(expect.arrayContaining([{ actor_id: ADMIN_ID, action: "cross_agent_update" }]));
    const noteAudit = await rows<{ actor_id: string; action: string }>(
      db, `select a.actor_id, a.action from audit_log a join notes n on a.row_id = n.id::text
            where a.table_name = 'notes' and n.owner_type = 'lead' and n.owner_id = ${otherLead} and n.body like 'Moved to Lost:%'`);
    expect(noteAudit).toEqual([{ actor_id: ADMIN_ID, action: "cross_agent_insert" }]);
    // The rep reads the reason on the lead, and now the note too.
    await asUser(db, OTHER_AGENT_ID);
    const [lead] = await rows<{ lost_reason: string }>(db, `select lost_reason from leads where id = ${otherLead}`);
    expect(lead.lost_reason).toBe("Merchant closed the shop.");
    const visible = await rows(db, `select id from notes where owner_type = 'lead' and owner_id = ${otherLead} and body like 'Moved to Lost:%'`);
    expect(visible).toHaveLength(1);
    await asPlatform(db);
  });

  it("is one transaction: when the note cannot be written, the lead is not lost either", async () => {
    await asPlatform(db);
    await db.exec(`
      create function refuse_lost_note() returns trigger language plpgsql as $$
      begin raise exception 'notes are down'; end $$;
      create trigger refuse_lost_note before insert on notes for each row execute function refuse_lost_note();`);
    try {
      const result = await lose(AGENT_ID, leadA, "contacted", "Went with Square.");
      expect((result as DbError).message).toContain("notes are down");
      expect(await leadOf(leadA)).toEqual({ status: "contacted", lost_reason: null });
    } finally {
      await asPlatform(db);
      await db.exec(`drop trigger refuse_lost_note on notes; drop function refuse_lost_note();`);
    }
  });
});
