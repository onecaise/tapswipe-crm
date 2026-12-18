import { readFile } from "node:fs/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AGENT_ID,
  PARTNER_ID,
  asPlatform,
  asUser,
  createTestDb,
  migrationsBefore,
  migrationsThrough,
  rows,
  seed,
  seedPartner,
  type TestDb,
} from "../helpers/db";

/**
 * scripts/partner-login-rollback-2.sql undoes 20261218150714 exactly.
 *
 * Two databases: one replayed to just before the migration, one through it,
 * with data in it (a partner's note and task, so created_by holds a real
 * value), and then the rollback file. They must have the same policies, the
 * same text, privileges and security of EVERY public function, the same
 * triggers, the same columns and the same table and column privileges.
 *
 * migrationsThrough, not every migration: a later step's migration is not
 * this file's to undo.
 */

const MIGRATION = "20261218150714_partner_login_core.sql";
const ROLLBACK = "scripts/partner-login-rollback-2.sql";

let before: TestDb;
let after: TestDb;

beforeAll(async () => {
  [before, after] = await Promise.all([
    createTestDb(await migrationsBefore(MIGRATION)),
    createTestDb(await migrationsThrough(MIGRATION)),
  ]);
  await asPlatform(before);
  await asPlatform(after);
});

afterAll(async () => {
  await Promise.all([before?.close(), after?.close()]);
});

const policies = (db: TestDb) =>
  rows(
    db,
    `select tablename, policyname, cmd, roles::text as roles, permissive, qual, with_check
       from pg_policies where schemaname = 'public' order by tablename, policyname`,
  );

const functions = (db: TestDb) =>
  rows(
    db,
    `select p.oid::regprocedure::text as signature, p.prosecdef as definer, p.provolatile as volatility,
            p.proacl::text as acl, pg_get_functiondef(p.oid) as def
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' order by 1`,
  );

const triggers = (db: TestDb) =>
  rows(
    db,
    `select c.relname, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) as def
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = 'public'::regnamespace and not t.tgisinternal order by 1, 2`,
  );

const columns = (db: TestDb) =>
  rows(
    db,
    `select table_name, column_name, data_type, is_nullable, column_default
       from information_schema.columns where table_schema = 'public' and table_name in ('notes', 'tasks')
      order by table_name, ordinal_position`,
  );

const privileges = (db: TestDb) =>
  rows(
    db,
    `select table_name, column_name, grantee, privilege_type
       from information_schema.column_privileges
      where table_schema = 'public' and table_name in ('notes', 'tasks')
        and grantee in ('anon', 'authenticated', 'service_role')
      order by 1, 2, 3, 4`,
  );

const tablePrivileges = (db: TestDb) =>
  rows(
    db,
    `select table_name, grantee, privilege_type from information_schema.table_privileges
      where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role')
      order by 1, 2, 3`,
  );

const constraints = (db: TestDb) =>
  rows(
    db,
    `select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def
       from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2`,
  );

describe("scripts/partner-login-rollback-2.sql", () => {
  it("the migration really changed what the rollback restores (so the comparison is not vacuous)", async () => {
    expect(await policies(after)).not.toEqual(await policies(before));
    expect(await functions(after)).not.toEqual(await functions(before));
    expect(await columns(after)).not.toEqual(await columns(before));
    expect(await privileges(after)).not.toEqual(await privileges(before));
  });

  it("runs over real data (a partner's note and task) and restores the schema before the migration exactly", async () => {
    await seed(after);
    await seedPartner(after, AGENT_ID, PARTNER_ID);
    await asUser(after, PARTNER_ID);
    await after.exec(`insert into notes (agent_id, owner_type, owner_id, body) values ('${AGENT_ID}', 'lead', 1, 'by partner');
                      insert into tasks (agent_id, owner_type, owner_id, title) values ('${AGENT_ID}', 'lead', 1, 'by partner');`);
    await asPlatform(after);
    // Revoke first, as the file's header says.
    await after.exec(`update agent_delegates set revoked_at = now()`);

    await after.exec(await readFile(ROLLBACK, "utf8"));

    expect(await policies(after)).toEqual(await policies(before));
    expect(await functions(after)).toEqual(await functions(before));
    expect(await triggers(after)).toEqual(await triggers(before));
    expect(await columns(after)).toEqual(await columns(before));
    expect(await privileges(after)).toEqual(await privileges(before));
    expect(await tablePrivileges(after)).toEqual(await tablePrivileges(before));
    expect(await constraints(after)).toEqual(await constraints(before));

    // The rows survive; only the authorship column went.
    const kept = await rows(after, `select agent_id, body from notes where body = 'by partner'`);
    expect(kept).toEqual([{ agent_id: AGENT_ID, body: "by partner" }]);
  });
});
