import { readFile } from "node:fs/promises";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AGENT_ID,
  asPlatform,
  createTestDb,
  migrationsBefore,
  migrationsThrough,
  rows,
  seed,
  type TestDb,
} from "../helpers/db";

/**
 * scripts/partner-login-rollback-1.sql undoes 20261217163453 exactly.
 *
 * Two databases: one replayed to just before the migration, one through it
 * and then the rollback file. They must have the same policies, the same
 * function text and privileges for the five guarded functions, the same set
 * of public functions and tables, and nothing of agent_delegates left. The
 * rollback must also refuse while a live delegation exists.
 *
 * migrationsThrough, not every migration: a later step's migration is not
 * this file's to undo.
 */

const MIGRATION = "20261217163453_partner_login_delegates.sql";
const ROLLBACK = "scripts/partner-login-rollback-1.sql";
const GUARDED = [
  "set_user_role(uuid, text)",
  "set_agent_number(uuid, text)",
  "move_merchants(int[], uuid, text, jsonb, boolean)",
  "set_merchant_override(int, uuid, numeric, date, text)",
  "set_merchant_rep_share(int, uuid, uuid, numeric, numeric, date)",
];
const PARTNER = "5c5c5c5c-0000-4000-8000-000000000001";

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
    `select tablename, policyname, cmd, roles::text as roles, qual, with_check
       from pg_policies where schemaname = 'public' order by tablename, policyname`,
  );

const functionText = (db: TestDb) =>
  Promise.all(
    GUARDED.map(async (signature) => {
      const [row] = await rows<{ def: string; acl: string | null }>(
        db,
        `select pg_get_functiondef(p.oid) as def, p.proacl::text as acl
           from pg_proc p where p.oid = 'public.${signature}'::regprocedure`,
      );
      return { signature, ...row };
    }),
  );

const functions = (db: TestDb) =>
  rows(
    db,
    `select p.oid::regprocedure::text as signature, p.prosecdef as definer, p.proacl::text as acl
       from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`,
  );

const tables = (db: TestDb) =>
  rows(db, `select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1`);

describe("scripts/partner-login-rollback-1.sql", () => {
  it("refuses while a live delegation exists, and changes nothing", async () => {
    await seed(after);
    await after.exec(`
      insert into auth.users (id, email) values ('${PARTNER}', 'rb-partner@tapswipe.test');
      insert into profiles (id, full_name, role, is_active) values ('${PARTNER}', 'Rb Partner', 'agent', true);
      insert into agent_delegates (delegate_id, principal_id) values ('${PARTNER}', '${AGENT_ID}');`);
    const sql = await readFile(ROLLBACK, "utf8");
    // One transaction, as a migration would run it.
    await expect(after.exec(`begin;\n${sql}\ncommit;`)).rejects.toThrow(
      /partner-login-rollback-1: 1 live partner login\(s\)\. Remove partner access first\./,
    );
    await after.exec(`rollback`).catch(() => undefined);
    const [{ n }] = await rows<{ n: number }>(after, `select count(*)::int as n from agent_delegates`);
    expect(n).toBe(1);
    // Revoked rows are history and do not block it.
    await after.exec(`update agent_delegates set revoked_at = now()`);
  });

  it("then restores the schema before the migration exactly", async () => {
    await after.exec(await readFile(ROLLBACK, "utf8"));

    expect(await policies(after)).toEqual(await policies(before));
    expect(await functionText(after)).toEqual(await functionText(before));
    expect(await functions(after)).toEqual(await functions(before));
    expect(await tables(after)).toEqual(await tables(before));

    const [left] = await rows<{ table: string | null; seq: string | null; fns: number; policies: number }>(
      after,
      `select to_regclass('public.agent_delegates')::text as table,
              to_regclass('public.agent_delegates_id_seq')::text as seq,
              (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace
                 and proname in ('acting_agent_id', 'my_acting_context', 'add_agent_delegate', 'revoke_agent_delegate')) as fns,
              (select count(*)::int from pg_policies where tablename = 'agent_delegates') as policies`,
    );
    expect(left).toEqual({ table: null, seq: null, fns: 0, policies: 0 });
  });

  it("the migration really did change all five functions (so the comparison is not vacuous)", async () => {
    const fresh = await createTestDb(await migrationsThrough(MIGRATION));
    try {
      await asPlatform(fresh);
      const changed = await functionText(fresh);
      const original = await functionText(before);
      for (const [i, signature] of GUARDED.entries()) {
        expect(changed[i].def, signature).not.toBe(original[i].def);
        expect(changed[i].def, signature).toMatch(/agent_delegates/);
        expect(changed[i].acl, signature).toBe(original[i].acl);
      }
    } finally {
      await fresh.close();
    }
  });
});
