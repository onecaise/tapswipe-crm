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
 * Part B: deleting a DRAFT pre-app or a LOST lead (20261204130000-132000).
 *
 *   1. The verb is closed at the grant: no client role, admin included, can
 *      DELETE a lead or a pre-app directly.
 *   2. delete_draft_pre_app() / delete_lost_lead(): definer, guard first,
 *      owner (active) or admin; anyone else "not found". Draft / lost only,
 *      for everyone. A linked merchant, a lead's pre-app, or legacy files
 *      refuse with a message.
 *   3. A preview (apply false) writes nothing and names what would go.
 *   4. Applying removes what the record owns -- children, all four secrets
 *      tables, notes, tasks, a lead's proposals -- and writes ONE audit row
 *      with kind, id, name, owner, status and counts, and nothing sensitive.
 */

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

beforeEach(async () => {
  await resetData(db);
});

afterAll(async () => {
  await db?.close();
});

type Result = Record<string, unknown>;

async function call(who: string, sql: string): Promise<{ data: Result | null; error: string | null; code: string | null }> {
  await asUser(db, who);
  try {
    const [r] = await rows<{ r: Result }>(db, `select ${sql} as r`);
    return { data: r.r, error: null, code: null };
  } catch (e) {
    const err = e as { message: string; code?: string };
    return { data: null, error: err.message, code: err.code ?? null };
  } finally {
    await asPlatform(db);
  }
}

async function idOf(sql: string): Promise<number> {
  await asPlatform(db);
  const [{ id }] = await rows<{ id: number }>(db, sql);
  return id;
}

const draftId = () => idOf(`select id from pre_apps where dba_name = 'Agent Draft App'`);
const otherDraftId = () => idOf(`select id from pre_apps where dba_name = 'Other Draft App'`);
const submittedId = () => idOf(`select id from pre_apps where dba_name = 'Agent Submitted App'`);

async function addNoteAndTask(ownerType: string, ownerId: number, author = AGENT_ID) {
  await asPlatform(db);
  await db.exec(`
    insert into notes (agent_id, owner_type, owner_id, body) values ('${author}', '${ownerType}', ${ownerId}, 'a note');
    insert into tasks (agent_id, owner_type, owner_id, title) values ('${author}', '${ownerType}', ${ownerId}, 'a task');
  `);
}

async function lostLead(owner = AGENT_ID, dba = 'Lost Lead X'): Promise<number> {
  await asPlatform(db);
  return idOf(`insert into leads (agent_id, dba, status, lost_reason)
                values ('${owner}', '${dba}', 'lost', 'went elsewhere') returning id`);
}

async function count(sql: string): Promise<number> {
  await asPlatform(db);
  const [{ n }] = await rows<{ n: number }>(db, `select (${sql})::int as n`);
  return n;
}

async function auditFor(action: string, id: number) {
  await asPlatform(db);
  return rows<{ actor_id: string; detail: string; table_name: string }>(
    db,
    `select actor_id, detail, table_name from audit_log where action = '${action}' and row_id = '${id}'`,
  );
}

describe("no client can DELETE a lead or a pre-app directly", () => {
  it("not a rep, not an admin, not even a lost lead or a draft", async () => {
    const lead = await lostLead();
    const draft = await draftId();
    for (const who of [AGENT_ID, ADMIN_ID]) {
      await asUser(db, who);
      await expect(db.exec(`delete from leads where id = ${lead}`)).rejects.toThrow(/permission denied/);
      await expect(db.exec(`delete from pre_apps where id = ${draft}`)).rejects.toThrow(/permission denied/);
      await asPlatform(db);
    }
    expect(await count(`select count(*) from leads where id = ${lead}`)).toBe(1);
    expect(await count(`select count(*) from pre_apps where id = ${draft}`)).toBe(1);
  });

  it("the grants and policies say so", async () => {
    await asPlatform(db);
    for (const t of ["leads", "pre_apps"]) {
      const [g] = await rows<{ d: boolean; s: boolean }>(
        db,
        `select has_table_privilege('authenticated', '${t}', 'delete') as d,
                has_table_privilege('authenticated', '${t}', 'select') as s`,
      );
      expect(g, t).toEqual({ d: false, s: true });
      const pols = await rows(db, `select 1 from pg_policies where tablename = '${t}' and cmd = 'DELETE'`);
      expect(pols, t).toEqual([]);
    }
  });
});

describe("delete_draft_pre_app", () => {
  it("previews without writing: names the record and what goes with it", async () => {
    const id = await draftId();
    await addNoteAndTask("pre_app", id);
    const notes = await count(`select count(*) from notes where owner_type = 'pre_app' and owner_id = ${id}`);
    const tasks = await count(`select count(*) from tasks where owner_type = 'pre_app' and owner_id = ${id}`);
    const r = await call(AGENT_ID, `delete_draft_pre_app(${id})`);
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ preview: true, id, name: "Agent Draft App", status: "draft", notes, tasks });
    expect(await count(`select count(*) from pre_apps where id = ${id}`)).toBe(1);
    expect(await auditFor("pre_app_deleted", id)).toEqual([]);
  });

  it("lets the owning rep delete their draft, and takes children, all secrets, notes and tasks", async () => {
    const id = await draftId();
    await addNoteAndTask("pre_app", id);
    // An admin's note on the rep's record goes too (the rep cannot even see it).
    await addNoteAndTask("pre_app", id, ADMIN_ID);
    const before = await count(`select count(*) from pre_app_owner_secrets s join pre_app_owners o on o.id = s.pre_app_owner_id where o.pre_app_id = ${id}`);
    expect(before).toBe(1);

    const notes = await count(`select count(*) from notes where owner_type = 'pre_app' and owner_id = ${id}`);
    const tasks = await count(`select count(*) from tasks where owner_type = 'pre_app' and owner_id = ${id}`);
    expect(notes).toBeGreaterThanOrEqual(2);
    const r = await call(AGENT_ID, `delete_draft_pre_app(${id}, true)`);
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ deleted: true, id, notes, tasks });

    for (const sql of [
      `select count(*) from pre_apps where id = ${id}`,
      `select count(*) from pre_app_owners where pre_app_id = ${id}`,
      `select count(*) from pre_app_terminal where pre_app_id = ${id}`,
      `select count(*) from pre_app_business_profile where pre_app_id = ${id}`,
      `select count(*) from pre_app_banking_secrets where pre_app_id = ${id}`,
      `select count(*) from pre_app_terminal_secrets where pre_app_id = ${id}`,
      `select count(*) from pre_app_tax_secrets where pre_app_id = ${id}`,
      `select count(*) from pre_app_owner_secrets`,
      `select count(*) from notes where owner_type = 'pre_app' and owner_id = ${id}`,
      `select count(*) from tasks where owner_type = 'pre_app' and owner_id = ${id}`,
    ]) {
      expect(await count(sql), sql).toBe(0);
    }
  });

  it("writes one audit row: who, kind, id, name, owner, status, counts -- and nothing sensitive", async () => {
    const id = await draftId();
    const notes = await count(`select count(*) from notes where owner_type = 'pre_app' and owner_id = ${id}`);
    const tasks = await count(`select count(*) from tasks where owner_type = 'pre_app' and owner_id = ${id}`);
    await call(AGENT_ID, `delete_draft_pre_app(${id}, true)`);
    const audit = await auditFor("pre_app_deleted", id);
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_id).toBe(AGENT_ID);
    expect(audit[0].table_name).toBe("pre_apps");
    expect(audit[0].detail).toBe(
      `kind=pre_app id=${id} name='Agent Draft App' owner='Agent User' (${AGENT_ID}) status=draft notes=${notes} tasks=${tasks}`,
    );
    // The owners' names, the address and the ciphertext stand-ins never reach the trail.
    for (const secret of ["Ada Owner", "Ben Minor", "100 Main St", "0011", "0022", "0033", "0055"]) {
      expect(audit[0].detail).not.toContain(secret);
    }
  });

  it("lets an admin delete a rep's draft", async () => {
    const id = await otherDraftId();
    const r = await call(ADMIN_ID, `delete_draft_pre_app(${id}, true)`);
    expect(r.error).toBeNull();
    expect(await count(`select count(*) from pre_apps where id = ${id}`)).toBe(0);
    const audit = await auditFor("pre_app_deleted", id);
    expect(audit[0].actor_id).toBe(ADMIN_ID);
    expect(audit[0].detail).toContain(`owner='Other Agent' (${OTHER_AGENT_ID})`);
  });

  it("answers another rep 'not found' and deletes nothing, preview or apply", async () => {
    const id = await otherDraftId();
    for (const sql of [`delete_draft_pre_app(${id})`, `delete_draft_pre_app(${id}, true)`]) {
      const r = await call(AGENT_ID, sql);
      expect(r.code).toBe("P0002");
      expect(r.error).toBe("Pre-app not found.");
    }
    // The same answer as an id that does not exist.
    expect((await call(AGENT_ID, `delete_draft_pre_app(987654, true)`)).error).toBe("Pre-app not found.");
    expect(await count(`select count(*) from pre_apps where id = ${id}`)).toBe(1);
  });

  it("refuses a deactivated rep their own draft", async () => {
    const id = await draftId();
    await asPlatform(db);
    await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
    const r = await call(AGENT_ID, `delete_draft_pre_app(${id}, true)`);
    expect(r.code).toBe("P0002");
    expect(await count(`select count(*) from pre_apps where id = ${id}`)).toBe(1);
  });

  it("never deletes a submitted, approved or declined pre-app -- not for an admin either", async () => {
    const id = await submittedId();
    for (const who of [AGENT_ID, ADMIN_ID]) {
      const r = await call(who, `delete_draft_pre_app(${id}, true)`);
      expect(r.code, who).toBe("PT409");
      expect(r.error).toBe("Only a draft pre-app can be deleted. This one is submitted.");
    }
    await asPlatform(db);
    for (const status of ["approved", "declined"]) {
      await db.exec(`
        select set_config('tapswipe.pre_app_transition', 'on', false);
        update pre_apps set status = '${status}' where id = ${id};
        select set_config('tapswipe.pre_app_transition', '', false);
      `);
      const r = await call(ADMIN_ID, `delete_draft_pre_app(${id}, true)`);
      expect(r.code, status).toBe("PT409");
      expect(r.error).toContain(`This one is ${status}.`);
    }
    expect(await count(`select count(*) from pre_apps where id = ${id}`)).toBe(1);
  });

  it("refuses a draft a merchant points at, with what to do", async () => {
    const id = await draftId();
    await asPlatform(db);
    await db.exec(`insert into merchants (agent_id, mid, dba, status, city, state, pre_app_id)
                   values ('${AGENT_ID}', 'LINKED0001', 'Linked Co', 'active', 'Nashville', 'TN', ${id})`);
    const r = await call(ADMIN_ID, `delete_draft_pre_app(${id}, true)`);
    expect(r.code).toBe("PT409");
    expect(r.error).toMatch(/linked to a merchant/);
    expect(await count(`select count(*) from pre_apps where id = ${id}`)).toBe(1);
  });

  it("refuses a draft with legacy Documents files, which SQL cannot remove from storage", async () => {
    const id = await draftId();
    await asPlatform(db);
    await db.exec(`insert into documents (agent_id, owner_type, owner_id, doc_type, file_name, file_key)
                   values ('${AGENT_ID}', 'pre_app', ${id}, 'other', 'old.pdf', '${AGENT_ID}/pre_app/${id}/old.pdf')`);
    const r = await call(AGENT_ID, `delete_draft_pre_app(${id}, true)`);
    expect(r.code).toBe("PT409");
    expect(r.error).toMatch(/1 file\(s\) from the retired Documents feature/);
  });
});

describe("delete_lost_lead", () => {
  it("lets the owning rep delete a lost lead with its notes, tasks and proposals; a ghost sheet survives unlinked", async () => {
    const id = await lostLead();
    await addNoteAndTask("lead", id);
    await asPlatform(db);
    await db.exec(`
      insert into quotes (lead_id, agent_id, title) values (${id}, '${AGENT_ID}', 'A proposal');
      insert into ghost_sheets (agent_id, dba, lead_id) values ('${AGENT_ID}', 'Sheet For Lost', ${id});
    `);

    const preview = await call(AGENT_ID, `delete_lost_lead(${id})`);
    expect(preview.data).toMatchObject({ preview: true, name: "Lost Lead X", status: "lost", notes: 1, tasks: 1, proposals: 1 });

    const r = await call(AGENT_ID, `delete_lost_lead(${id}, true)`);
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ deleted: true, notes: 1, tasks: 1, proposals: 1 });
    expect(await count(`select count(*) from leads where id = ${id}`)).toBe(0);
    expect(await count(`select count(*) from notes where owner_type = 'lead' and owner_id = ${id}`)).toBe(0);
    expect(await count(`select count(*) from tasks where owner_type = 'lead' and owner_id = ${id}`)).toBe(0);
    expect(await count(`select count(*) from quotes where title = 'A proposal'`)).toBe(0);
    expect(await count(`select count(*) from ghost_sheets where dba = 'Sheet For Lost' and lead_id is null`)).toBe(1);

    const audit = await auditFor("lead_deleted", id);
    expect(audit).toHaveLength(1);
    expect(audit[0].detail).toBe(
      `kind=lead id=${id} name='Lost Lead X' owner='Agent User' (${AGENT_ID}) status=lost notes=1 tasks=1 proposals=1`,
    );
    expect(audit[0].detail).not.toContain("went elsewhere");
  });

  it("lets an admin delete a rep's lost lead", async () => {
    const id = await lostLead(OTHER_AGENT_ID, "Other Lost");
    const r = await call(ADMIN_ID, `delete_lost_lead(${id}, true)`);
    expect(r.error).toBeNull();
    expect((await auditFor("lead_deleted", id))[0].actor_id).toBe(ADMIN_ID);
  });

  it("answers another rep 'not found' and deletes nothing", async () => {
    const id = await lostLead(OTHER_AGENT_ID, "Other Lost");
    for (const sql of [`delete_lost_lead(${id})`, `delete_lost_lead(${id}, true)`]) {
      const r = await call(AGENT_ID, sql);
      expect(r.code).toBe("P0002");
      expect(r.error).toBe("Lead not found.");
    }
    expect(await count(`select count(*) from leads where id = ${id}`)).toBe(1);
  });

  it("never deletes a lead that is not lost -- not for an admin either", async () => {
    const id = await idOf(`select id from leads where dba = 'Agent Lead A'`);
    for (const who of [AGENT_ID, ADMIN_ID]) {
      const r = await call(who, `delete_lost_lead(${id}, true)`);
      expect(r.code).toBe("PT409");
      expect(r.error).toBe("Only a lost lead can be deleted. Move it to Lost first.");
    }
    expect(await count(`select count(*) from leads where id = ${id}`)).toBe(1);
  });

  it("refuses a lost lead with a pre-app (any status), saying what to do first", async () => {
    const id = await lostLead();
    const draft = await draftId();
    await asPlatform(db);
    await db.exec(`update pre_apps set lead_id = ${id} where id = ${draft}`);
    const r = await call(ADMIN_ID, `delete_lost_lead(${id}, true)`);
    expect(r.code).toBe("PT409");
    expect(r.error).toMatch(/has a pre-app.*Delete the draft pre-app first/);
    expect(await count(`select count(*) from leads where id = ${id}`)).toBe(1);
  });
});

describe("the catalog", () => {
  it("both are definer with search_path pinned, executable by authenticated, not anon", async () => {
    await asPlatform(db);
    for (const sig of ["delete_draft_pre_app(int, boolean)", "delete_lost_lead(int, boolean)"]) {
      const [fn] = await rows<{ prosecdef: boolean; proconfig: string[]; anon: boolean; authn: boolean; service: boolean }>(
        db,
        `select prosecdef, proconfig,
                has_function_privilege('anon', oid, 'execute') as anon,
                has_function_privilege('authenticated', oid, 'execute') as authn,
                has_function_privilege('service_role', oid, 'execute') as service
           from pg_proc where oid = 'public.${sig}'::regprocedure`,
      );
      expect(fn, sig).toMatchObject({ prosecdef: true, anon: false, authn: true, service: true });
      expect(fn.proconfig).toContain("search_path=public, pg_temp");
    }
  });

  it("an unauthenticated caller is 'not found', never a delete", async () => {
    const id = await draftId();
    await asUser(db, null);
    await expect(db.query(`select delete_draft_pre_app(${id}, true)`)).rejects.toThrow(/not found/);
    await asPlatform(db);
    expect(await count(`select count(*) from pre_apps where id = ${id}`)).toBe(1);
  });
});
