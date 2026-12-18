/**
 * Partner login, step 2 (20261218150714): audit and authorship.
 *
 *   - A partner's insert, update and delete in the principal's book each
 *     write ONE audit row, action delegate_*, actor = the partner (never the
 *     principal). Anything else crossing a book is still cross_agent_*.
 *   - log_cross_agent_change() still fails closed on the delegate branch.
 *   - notes/tasks.created_by is the real person: forced by set_created_by()
 *     for a client, never client-supplied, never client-updatable; for an
 *     insert with no JWT user it is the row's owner.
 *   - The backfill credits an admin's existing note on a rep's record to the
 *     admin (its cross_agent_insert actor), not to the rep, and writes no
 *     audit row of its own.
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
  migrationsBefore,
  readMigration,
  resetData,
  rows,
  seed,
  seedPartner,
  type TestDb,
} from "../helpers/db";

const STEP_2 = "20261218150714_partner_login_core.sql";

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
  await asPlatform(db);
  await db.exec(`delete from audit_log`);
});

type Audit = { actor_id: string | null; action: string; table_name: string; row_id: string };

async function trail(): Promise<Audit[]> {
  await asPlatform(db);
  return rows<Audit>(db, `select actor_id, action, table_name, row_id from audit_log order by id`);
}

async function as<T>(who: string, sql: string): Promise<T[]> {
  await asUser(db, who);
  try {
    return await rows<T>(db, sql);
  } finally {
    await asPlatform(db);
  }
}

describe("a partner's writes are delegate_*, by the partner", () => {
  it("insert, update and delete on leads: one row each", async () => {
    const [{ id }] = await as<{ id: number }>(PARTNER_ID, `insert into leads (agent_id, dba) values ('${AGENT_ID}', 'Partner lead') returning id`);
    await as(PARTNER_ID, `update leads set dba = 'Partner lead 2' where id = ${id} returning id`);
    // A client has no DELETE on leads: a lost lead goes through the definer.
    await as(PARTNER_ID, `update leads set status = 'lost', lost_reason = 'gone' where id = ${id} returning id`);
    await db.exec(`delete from audit_log`);
    await as(PARTNER_ID, `select delete_lost_lead(${id}, true)`);
    const all = await trail();
    expect(all.filter((a) => a.action.startsWith("delegate") || a.action.startsWith("cross"))).toEqual([
      { actor_id: PARTNER_ID, action: "delegate_delete", table_name: "leads", row_id: String(id) },
    ]);
  });

  it("each verb is exactly one delegate row, and the principal is never named as the actor", async () => {
    const [{ id }] = await as<{ id: number }>(PARTNER_ID, `insert into tasks (agent_id, owner_type, owner_id, title) values ('${AGENT_ID}', 'lead', 1, 'T') returning id`);
    expect(await trail()).toEqual([{ actor_id: PARTNER_ID, action: "delegate_insert", table_name: "tasks", row_id: String(id) }]);
    await db.exec(`delete from audit_log`);
    await as(PARTNER_ID, `update tasks set completed = true where id = ${id} returning id`);
    expect(await trail()).toEqual([{ actor_id: PARTNER_ID, action: "delegate_update", table_name: "tasks", row_id: String(id) }]);
  });

  it("a partner's reply on the principal's ticket is delegate_insert (log_cross_agent_reply)", async () => {
    const [{ id: ticket }] = await rows<{ id: number }>(db, `select id from support_tickets where agent_id = '${AGENT_ID}' order by id limit 1`);
    const [{ id }] = await as<{ id: number }>(
      PARTNER_ID,
      `insert into support_ticket_replies (ticket_id, author_id, body) values (${ticket}, '${PARTNER_ID}', 'On it.') returning id`,
    );
    expect(await trail()).toEqual([{ actor_id: PARTNER_ID, action: "delegate_insert", table_name: "support_ticket_replies", row_id: String(id) }]);
  });

  it("the principal's own work writes nothing, as before", async () => {
    await as(AGENT_ID, `insert into leads (agent_id, dba) values ('${AGENT_ID}', 'Own') returning id`);
    expect(await trail()).toEqual([]);
  });

  it("an unrelated cross-book write is still cross_agent_*: the admin's, and the platform's", async () => {
    const [{ id }] = await as<{ id: number }>(ADMIN_ID, `insert into leads (agent_id, dba) values ('${AGENT_ID}', 'Admin made') returning id`);
    await as(ADMIN_ID, `update leads set dba = 'Admin made 2' where id = ${id} returning id`);
    await asPlatform(db);
    await db.exec(`insert into notes (agent_id, owner_type, owner_id, body) values ('${OTHER_AGENT_ID}', 'lead', 4, 'platform')`);
    expect((await trail()).map((a) => `${a.actor_id} ${a.action} ${a.table_name}`)).toEqual([
      `${ADMIN_ID} cross_agent_insert leads`,
      `${ADMIN_ID} cross_agent_update leads`,
      `null cross_agent_insert notes`,
    ]);
  });

  it("once the partner's access is revoked the label is gone with the access: nothing to write", async () => {
    await asPlatform(db);
    await db.exec(`update agent_delegates set revoked_at = now() where delegate_id = '${PARTNER_ID}'`);
    await expect(
      as(PARTNER_ID, `insert into leads (agent_id, dba) values ('${AGENT_ID}', 'Too late') returning id`),
    ).rejects.toThrow(/row-level security/i);
    expect(await trail()).toEqual([]);
  });
});

describe("the audit triggers still fail closed", () => {
  it("a partner's insert is rolled back when its delegate_insert row cannot be written", async () => {
    await asPlatform(db);
    // Make the audit insert itself fail, on the delegate branch only.
    await db.exec(`alter table audit_log add constraint test_refuse_delegate check (action <> 'delegate_insert') not valid`);
    try {
      await expect(
        as(PARTNER_ID, `insert into leads (agent_id, dba) values ('${AGENT_ID}', 'Must not land') returning id`),
      ).rejects.toThrow(/test_refuse_delegate/);
      const landed = await rows(db, `select id from leads where dba = 'Must not land'`);
      expect(landed).toEqual([]);
    } finally {
      await asPlatform(db);
      await db.exec(`alter table audit_log drop constraint test_refuse_delegate`);
    }
  });

  it("neither trigger function has an exception handler", async () => {
    for (const fn of ["log_cross_agent_change", "log_cross_agent_reply"]) {
      const [{ def }] = await rows<{ def: string }>(db, `select pg_get_functiondef('public.${fn}()'::regprocedure) as def`);
      expect(def, fn).not.toMatch(/\bexception\b/i);
      expect(def, fn).toMatch(/actor\s+uuid := auth\.uid\(\);/);
    }
  });
});

describe("created_by is the real author", () => {
  it("a partner's note: agent_id = principal, created_by = partner", async () => {
    const [n] = await as<{ agent_id: string; created_by: string }>(
      PARTNER_ID,
      `insert into notes (agent_id, owner_type, owner_id, body) values ('${AGENT_ID}', 'lead', 1, 'by partner') returning agent_id, created_by`,
    );
    expect(n).toEqual({ agent_id: AGENT_ID, created_by: PARTNER_ID });
  });

  it("a client-supplied created_by is overwritten, for every client role", async () => {
    for (const [who, owner] of [[PARTNER_ID, AGENT_ID], [AGENT_ID, AGENT_ID], [ADMIN_ID, OTHER_AGENT_ID]]) {
      const [n] = await as<{ created_by: string }>(
        who,
        `insert into notes (agent_id, owner_type, owner_id, body, created_by)
         values ('${owner}', 'lead', 1, 'spoof', '${OTHER_AGENT_ID === who ? AGENT_ID : OTHER_AGENT_ID}') returning created_by`,
      );
      expect(n.created_by, who).toBe(who);
      const [t] = await as<{ created_by: string }>(
        who,
        `insert into tasks (agent_id, owner_type, owner_id, title, created_by)
         values ('${owner}', 'lead', 1, 'spoof', '${ADMIN_ID === who ? AGENT_ID : ADMIN_ID}') returning created_by`,
      );
      expect(t.created_by, who).toBe(who);
    }
  });

  it("cannot be updated by any client (no UPDATE grant on the column)", async () => {
    const [{ id: task }] = await as<{ id: number }>(AGENT_ID, `insert into tasks (agent_id, owner_type, owner_id, title) values ('${AGENT_ID}', 'lead', 1, 'mine') returning id`);
    for (const who of [AGENT_ID, PARTNER_ID, ADMIN_ID]) {
      await expect(as(who, `update tasks set created_by = '${OTHER_AGENT_ID}' where id = ${task}`), who).rejects.toThrow(/permission denied/i);
      await expect(as(who, `update notes set created_by = '${OTHER_AGENT_ID}' where agent_id = '${AGENT_ID}'`), who).rejects.toThrow(/permission denied/i);
    }
    // The rest of a task still updates as before.
    expect(await as(PARTNER_ID, `update tasks set completed = true, title = 'done' where id = ${task} returning id`)).toHaveLength(1);
  });

  it("an insert with no JWT user (service role, seeds, fixtures) is credited to the row's owner", async () => {
    await asPlatform(db);
    const [n] = await rows<{ created_by: string }>(
      db,
      `insert into notes (agent_id, owner_type, owner_id, body) values ('${OTHER_AGENT_ID}', 'lead', 4, 'seeded') returning created_by`,
    );
    expect(n.created_by).toBe(OTHER_AGENT_ID);
    // A value it supplies is not trusted either. (The real service role, which
    // bypasses RLS on the stack and has no stand-in for that here, is covered
    // by tests/live/partner-login-teardown.test.ts.)
    const [t] = await rows<{ created_by: string }>(
      db,
      `insert into tasks (agent_id, owner_type, owner_id, title, created_by) values ('${AGENT_ID}', 'lead', 1, 'svc', '${ADMIN_ID}') returning created_by`,
    );
    expect(t.created_by).toBe(AGENT_ID);
  });

  it("a client with no uid cannot insert at all (the not null refuses it)", async () => {
    await db.exec(`reset role; set request.jwt.claims = ''; set role authenticated;`);
    try {
      await expect(db.exec(`insert into notes (agent_id, owner_type, owner_id, body) values ('${AGENT_ID}', 'lead', 1, 'x')`)).rejects.toThrow();
    } finally {
      await asPlatform(db);
    }
  });
});

describe("the created_by backfill", () => {
  it("credits an audited cross-agent author, else the owner, and writes no audit row", async () => {
    const old = await createTestDb(await migrationsBefore(STEP_2));
    try {
      await seed(old);
      await asPlatform(old);
      await old.exec(`delete from audit_log`);
      // The admin writes on the rep's lead: audit_log records cross_agent_insert.
      await asUser(old, ADMIN_ID);
      await old.exec(`insert into notes (agent_id, owner_type, owner_id, body) values ('${AGENT_ID}', 'lead', 1, 'admin wrote this')`);
      await old.exec(`insert into tasks (agent_id, owner_type, owner_id, title) values ('${AGENT_ID}', 'lead', 1, 'admin task')`);
      // The rep writes their own: no audit row.
      await asUser(old, AGENT_ID);
      await old.exec(`insert into notes (agent_id, owner_type, owner_id, body) values ('${AGENT_ID}', 'lead', 1, 'rep wrote this')`);
      // The platform writes one: an audit row with no actor.
      await asPlatform(old);
      await old.exec(`insert into notes (agent_id, owner_type, owner_id, body) values ('${OTHER_AGENT_ID}', 'lead', 4, 'platform wrote this')`);
      const before = await rows<{ n: number }>(old, `select count(*)::int as n from audit_log`);

      await old.exec(await readMigration(STEP_2));

      const got = await rows<{ body: string; created_by: string }>(
        old,
        `select body, created_by from notes where body like '%wrote this' order by body`,
      );
      expect(got).toEqual([
        { body: "admin wrote this", created_by: ADMIN_ID },
        { body: "platform wrote this", created_by: OTHER_AGENT_ID },
        { body: "rep wrote this", created_by: AGENT_ID },
      ]);
      const [task] = await rows<{ created_by: string }>(old, `select created_by from tasks where title = 'admin task'`);
      expect(task.created_by).toBe(ADMIN_ID);
      // Every seeded note and task got one, from its owner.
      const [{ n }] = await rows<{ n: number }>(
        old,
        `select count(*)::int as n from (select created_by, agent_id, body from notes union all select created_by, agent_id, title from tasks) x
          where created_by is distinct from agent_id and body not like 'admin%'`,
      );
      expect(n).toBe(0);
      // No audit row was written by the backfill, and the triggers are on again.
      expect(await rows<{ n: number }>(old, `select count(*)::int as n from audit_log`)).toEqual(before);
      const [{ enabled }] = await rows<{ enabled: string }>(
        old,
        `select string_agg(tgenabled::text, '') as enabled from pg_trigger
          where tgname in ('notes_audit_cross_agent', 'tasks_audit_cross_agent')`,
      );
      expect(enabled).toBe("OO");
    } finally {
      await old.close();
    }
  });
});
