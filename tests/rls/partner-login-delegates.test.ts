import { readFile } from "node:fs/promises";
import path from "node:path";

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
 * Partner login, step 1 (20261217163453; docs/design/partner-login.md and
 * docs/design/partner-login-build-prompts.md, Prompt 1).
 *
 * What this file pins:
 *   1. agent_delegates: RLS on IN THE MIGRATION TEXT (ensure_rls is not
 *      relied on), one admin SELECT policy, SELECT the only client grant,
 *      nobody INSERT or UPDATE, nothing for anon; the self CHECK and one live
 *      row per partner; history kept.
 *   2. add_agent_delegate(): admin only, then every refusal with its own
 *      message, the audit row (the admin as actor), several partners per rep.
 *   3. revoke_agent_delegate(): admin only, the refusals, revoked_at set and
 *      the row kept, the audit row.
 *   4. acting_agent_id() for every kind of caller, and that a live but broken
 *      delegation is null, never the caller's own id.
 *   5. my_acting_context(): keys absent, not null.
 *   6. Equivalence: for every non-delegate, acting_agent_id() = auth.uid().
 *
 * Every call runs as `authenticated` through asUser(), never as the owner.
 */

const MIGRATION = "20261217163453_partner_login_delegates.sql";

/** The partner login: an active agent with no number and no records. */
const PARTNER_ID = "5b5b5b5b-0000-4000-8000-000000000001";
/** A second partner login, for "several partners per rep" and chains. */
const PARTNER2_ID = "5b5b5b5b-0000-4000-8000-000000000002";
/** A deactivated agent. */
const GONE_ID = "5b5b5b5b-0000-4000-8000-000000000003";
const MISSING_ID = "5b5b5b5b-0000-4000-8000-0000000000ff";

const REASON = "Spouse works the same book.";

type DbError = { code?: string; message: string };

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

beforeEach(async () => {
  // resetData truncates profiles with CASCADE, which reaches agent_delegates.
  await resetData(db);
  await asPlatform(db);
  await db.exec(`
    insert into auth.users (id, email) values
      ('${PARTNER_ID}', 'partner@tapswipe.test'),
      ('${PARTNER2_ID}', 'partner2@tapswipe.test'),
      ('${GONE_ID}', 'gone@tapswipe.test');
    insert into profiles (id, full_name, email, role, is_active) values
      ('${PARTNER_ID}', 'Pat Partner', 'partner@tapswipe.test', 'agent', true),
      ('${PARTNER2_ID}', 'Sam Second', 'partner2@tapswipe.test', 'agent', true),
      ('${GONE_ID}', 'Gone Agent', 'gone@tapswipe.test', 'agent', false);
    delete from audit_log;`);
});

afterAll(async () => {
  await db?.close();
});

async function attempt(who: string | null, sql: string): Promise<DbError | null> {
  await asUser(db, who);
  try {
    await db.query(sql);
    return null;
  } catch (error) {
    return error as DbError;
  } finally {
    await asPlatform(db);
  }
}

async function one<T>(who: string | null, sql: string): Promise<T> {
  await asUser(db, who);
  try {
    const [row] = await rows<{ r: T }>(db, sql);
    return row.r;
  } finally {
    await asPlatform(db);
  }
}

const quote = (value: string | null) => (value === null ? "null" : `'${value.replace(/'/g, "''")}'`);
const addSql = (partner: string | null, principal: string | null, reason: string | null = REASON) =>
  `select add_agent_delegate(${quote(partner)}::uuid, ${quote(principal)}::uuid, ${quote(reason)}) as r`;
const revokeSql = (id: number | null, reason: string | null = REASON) =>
  `select revoke_agent_delegate(${id === null ? "null" : id}::bigint, ${quote(reason)}) as r`;

/** add_agent_delegate as the admin; fails the test if refused. */
async function add(partner = PARTNER_ID, principal = AGENT_ID): Promise<number> {
  return Number(await one<number>(ADMIN_ID, addSql(partner, principal)));
}

async function delegations() {
  await asPlatform(db);
  return rows<{ id: number; delegate_id: string; principal_id: string; revoked: boolean }>(
    db,
    `select id::int as id, delegate_id, principal_id, revoked_at is not null as revoked
       from agent_delegates order by id`,
  );
}

async function audit() {
  await asPlatform(db);
  return rows<{ actor_id: string | null; action: string; table_name: string; row_id: string; detail: string | null }>(
    db,
    `select actor_id, action, table_name, row_id, detail from audit_log order by id`,
  );
}

const acting = (who: string | null) => one<string | null>(who, `select acting_agent_id() as r`);
const context = (who: string | null) => one<Record<string, unknown>>(who, `select my_acting_context() as r`);

describe("agent_delegates: RLS, policy, grants, constraints", () => {
  it("enables RLS in the migration's own text, not by ensure_rls", async () => {
    const text = (await readFile(path.join(process.cwd(), "supabase", "migrations", MIGRATION), "utf8"))
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(text).toMatch(/alter table agent_delegates enable row level security;/);
    const [{ on }] = await rows<{ on: boolean }>(
      db,
      `select relrowsecurity as on from pg_class where oid = 'public.agent_delegates'::regclass`,
    );
    expect(on).toBe(true);
  });

  it("has exactly one policy: admin SELECT", async () => {
    expect(
      await rows(
        db,
        `select policyname, cmd, qual, with_check from pg_policies
          where schemaname = 'public' and tablename = 'agent_delegates'`,
      ),
    ).toEqual([{ policyname: "admin only select", cmd: "SELECT", qual: "is_admin()", with_check: null }]);
  });

  it("grants authenticated SELECT only, service_role SELECT and DELETE, anon nothing; no sequence use", async () => {
    const privileges = async (role: string) =>
      (
        await rows<{ p: string }>(
          db,
          `select p from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
            where has_table_privilege('${role}', 'public.agent_delegates', p) order by p`,
        )
      ).map((r) => r.p);
    expect(await privileges("anon")).toEqual([]);
    expect(await privileges("authenticated")).toEqual(["SELECT"]);
    expect(await privileges("service_role")).toEqual(["DELETE", "SELECT"]);
    for (const role of ["anon", "authenticated", "service_role"]) {
      const [{ ok }] = await rows<{ ok: boolean }>(
        db,
        `select has_sequence_privilege('${role}', 'public.agent_delegates_id_seq', 'usage') as ok`,
      );
      expect(ok, role).toBe(false);
    }
  });

  it("shows rows to an admin and to nobody else", async () => {
    await add();
    await asUser(db, ADMIN_ID);
    expect((await rows(db, `select id from agent_delegates`)).length).toBe(1);
    for (const who of [AGENT_ID, OTHER_AGENT_ID, PARTNER_ID]) {
      await asUser(db, who);
      expect(await rows(db, `select id from agent_delegates`), who).toEqual([]);
    }
    await asPlatform(db);
  });

  it("refuses a direct INSERT, UPDATE and DELETE to the rep, the partner and the admin alike", async () => {
    const id = await add();
    for (const who of [AGENT_ID, PARTNER_ID, ADMIN_ID]) {
      for (const sql of [
        `insert into agent_delegates (delegate_id, principal_id) values ('${PARTNER2_ID}', '${OTHER_AGENT_ID}')`,
        `update agent_delegates set revoked_at = now() where id = ${id}`,
        `delete from agent_delegates where id = ${id}`,
      ]) {
        expect((await attempt(who, sql))?.message, `${who}: ${sql}`).toMatch(
          /permission denied for table agent_delegates/,
        );
      }
    }
    expect(await delegations()).toEqual([
      { id, delegate_id: PARTNER_ID, principal_id: AGENT_ID, revoked: false },
    ]);
  });

  it("gives anon nothing: no read, no function", async () => {
    // Signed in with no uid: the grant lets the query run, the policy shows nothing.
    await db.exec(`insert into agent_delegates (delegate_id, principal_id) values ('${PARTNER_ID}', '${AGENT_ID}')`);
    expect(await attempt(null, `select * from agent_delegates`)).toBeNull();
    await asUser(db, null);
    expect(await rows(db, `select * from agent_delegates`)).toEqual([]);
    await db.exec(`set role anon`);
    for (const sql of [`select * from agent_delegates`, `select acting_agent_id()`, `select my_acting_context()`]) {
      await expect(db.query(sql), sql).rejects.toThrow(/permission denied/);
    }
    await asPlatform(db);
  });

  it("refuses a self-delegation and a second live row for one partner, and keeps history", async () => {
    await expect(
      db.exec(`insert into agent_delegates (delegate_id, principal_id) values ('${AGENT_ID}', '${AGENT_ID}')`),
    ).rejects.toThrow(/agent_delegates_not_self/);
    await db.exec(`insert into agent_delegates (delegate_id, principal_id) values ('${PARTNER_ID}', '${AGENT_ID}')`);
    await expect(
      db.exec(`insert into agent_delegates (delegate_id, principal_id) values ('${PARTNER_ID}', '${OTHER_AGENT_ID}')`),
    ).rejects.toThrow(/agent_delegates_one_live_per_delegate/);
    // A revoked row is history: a new live row for the same partner is fine.
    await db.exec(`update agent_delegates set revoked_at = now() where delegate_id = '${PARTNER_ID}'`);
    await db.exec(`insert into agent_delegates (delegate_id, principal_id) values ('${PARTNER_ID}', '${OTHER_AGENT_ID}')`);
    expect((await delegations()).map((d) => [d.principal_id, d.revoked])).toEqual([
      [AGENT_ID, true],
      [OTHER_AGENT_ID, false],
    ]);
  });

  it("references profiles twice, both NO ACTION, and indexes the live principal", async () => {
    expect(
      await rows(
        db,
        `select a.attname as col, c.confdeltype as on_delete
           from pg_constraint c
           join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
          where c.contype = 'f' and c.conrelid = 'public.agent_delegates'::regclass
          order by a.attname`,
      ),
    ).toEqual([
      { col: "delegate_id", on_delete: "a" },
      { col: "principal_id", on_delete: "a" },
    ]);
    const indexes = (
      await rows<{ def: string }>(db, `select indexdef as def from pg_indexes where tablename = 'agent_delegates' order by indexname`)
    ).map((r) => r.def);
    expect(indexes).toContain(
      "CREATE INDEX agent_delegates_live_principal_idx ON public.agent_delegates USING btree (principal_id) WHERE (revoked_at IS NULL)",
    );
    expect(indexes).toContain(
      "CREATE UNIQUE INDEX agent_delegates_one_live_per_delegate ON public.agent_delegates USING btree (delegate_id) WHERE (revoked_at IS NULL)",
    );
  });
});

describe("the four functions' kind and privileges", () => {
  const SIGNATURES = [
    "acting_agent_id()",
    "my_acting_context()",
    "add_agent_delegate(uuid, uuid, text)",
    "revoke_agent_delegate(bigint, text)",
  ];

  it("are security definer with a pinned search_path", async () => {
    for (const signature of SIGNATURES) {
      const [row] = await rows<{ definer: boolean; config: string[] | null }>(
        db,
        `select prosecdef as definer, proconfig as config from pg_proc where oid = 'public.${signature}'::regprocedure`,
      );
      expect(row.definer, signature).toBe(true);
      expect(row.config?.some((c) => c.startsWith("search_path=public")), signature).toBe(true);
    }
  });

  it("are executable by authenticated and service_role, and by nobody else", async () => {
    for (const signature of SIGNATURES) {
      for (const [role, ok] of [
        ["anon", false],
        ["public", false],
        ["authenticated", true],
        ["service_role", true],
      ] as const) {
        const [row] = await rows<{ ok: boolean }>(
          db,
          role === "public"
            ? `select coalesce(bool_or(a.grantee = 0), false) as ok
                 from pg_proc p, aclexplode(p.proacl) a
                where p.oid = 'public.${signature}'::regprocedure and a.privilege_type = 'EXECUTE'`
            : `select has_function_privilege('${role}', 'public.${signature}', 'execute') as ok`,
        );
        expect(row.ok, `${role} on ${signature}`).toBe(ok);
      }
    }
  });
});

describe("add_agent_delegate", () => {
  it("is admin only: PT403 for a rep, the partner-to-be, a deactivated admin and no JWT", async () => {
    for (const who of [AGENT_ID, OTHER_AGENT_ID, PARTNER_ID, null]) {
      const error = await attempt(who, addSql(PARTNER_ID, AGENT_ID));
      expect([error?.code, error?.message], String(who)).toEqual(["PT403", "admin only"]);
    }
    await db.exec(`
      insert into auth.users (id, email) values ('${MISSING_ID}', 'old-admin@tapswipe.test');
      insert into profiles (id, full_name, role, is_active) values ('${MISSING_ID}', 'Old Admin', 'admin', false);`);
    expect((await attempt(MISSING_ID, addSql(PARTNER_ID, AGENT_ID)))?.code).toBe("PT403");
    expect(await delegations()).toEqual([]);
    expect(await audit()).toEqual([]);
  });

  it("links a partner login, writes one audit row with the admin as actor and the reason", async () => {
    const id = await add();
    expect(await delegations()).toEqual([{ id, delegate_id: PARTNER_ID, principal_id: AGENT_ID, revoked: false }]);
    expect(await audit()).toEqual([
      {
        actor_id: ADMIN_ID,
        action: "add_agent_delegate",
        table_name: "agent_delegates",
        row_id: String(id),
        detail: `Pat Partner -> Agent User; reason: ${REASON}`,
      },
    ]);
  });

  it("allows several partner logins for one rep", async () => {
    await add(PARTNER_ID, AGENT_ID);
    await add(PARTNER2_ID, AGENT_ID);
    expect((await delegations()).map((d) => [d.delegate_id, d.principal_id])).toEqual([
      [PARTNER_ID, AGENT_ID],
      [PARTNER2_ID, AGENT_ID],
    ]);
  });

  describe("refuses bad input (22023 / PT404), writing nothing", () => {
    it.each([
      ["no partner", addSql(null, AGENT_ID), "22023", /Choose the partner login and the rep/],
      ["no rep", addSql(PARTNER_ID, null), "22023", /Choose the partner login and the rep/],
      ["no reason", addSql(PARTNER_ID, AGENT_ID, null), "22023", /reason of 10 to 500 characters/],
      ["a short reason", addSql(PARTNER_ID, AGENT_ID, "  too short "), "22023", /reason of 10 to 500/],
      ["a long reason", addSql(PARTNER_ID, AGENT_ID, "x".repeat(501)), "22023", /reason of 10 to 500/],
      ["the same login twice", addSql(AGENT_ID, AGENT_ID), "22023", /cannot be a partner of its own book/],
      ["a partner that does not exist", addSql(MISSING_ID, AGENT_ID), "PT404", /That partner login does not exist/],
      ["a rep that does not exist", addSql(PARTNER_ID, MISSING_ID), "PT404", /That rep does not exist/],
    ])("%s", async (_label, sql, code, message) => {
      const error = await attempt(ADMIN_ID, sql);
      expect(error?.code).toBe(code);
      expect(error?.message).toMatch(message);
      expect(await delegations()).toEqual([]);
      expect(await audit()).toEqual([]);
    });

    it("accepts a reason of exactly 10 and of exactly 500 characters", async () => {
      expect(await attempt(ADMIN_ID, addSql(PARTNER_ID, AGENT_ID, "x".repeat(10)))).toBeNull();
      expect(await attempt(ADMIN_ID, addSql(PARTNER2_ID, AGENT_ID, "y".repeat(500)))).toBeNull();
    });
  });

  describe("refuses a partner login that cannot be one (PT409)", () => {
    async function refused(partner: string, principal: string, message: RegExp) {
      const before = await delegations();
      const error = await attempt(ADMIN_ID, addSql(partner, principal));
      expect(error?.code).toBe("PT409");
      expect(error?.message).toMatch(message);
      expect(await delegations()).toEqual(before);
      expect((await audit()).filter((a) => a.action === "add_agent_delegate").length).toBe(
        before.length,
      );
    }

    it("an admin", async () => {
      await refused(ADMIN_ID, AGENT_ID, /Admin User is an admin\. An admin can never be a partner login\./);
    });

    it("a deactivated login", async () => {
      await refused(GONE_ID, AGENT_ID, /Gone Agent is deactivated/);
    });

    it("a login that is already a live partner login", async () => {
      await add(PARTNER_ID, AGENT_ID);
      await refused(PARTNER_ID, OTHER_AGENT_ID, /Pat Partner is already a partner login for Agent User/);
    });

    it("a rep who has partner logins of their own", async () => {
      await add(PARTNER_ID, OTHER_AGENT_ID);
      // OTHER_AGENT_ID owns records too; the chain check comes first.
      await refused(OTHER_AGENT_ID, AGENT_ID, /Other Agent has partner logins of their own/);
    });

    it("a login holding an agent number", async () => {
      await db.exec(`update profiles set agent_number = 'P-77' where id = '${PARTNER_ID}'`);
      await refused(PARTNER_ID, AGENT_ID, /Pat Partner has agent number P-77/);
    });

    it.each([
      ["merchants", `insert into merchants (agent_id, dba, city, state) values ('${PARTNER_ID}', 'Own M', 'Nashville', 'TN')`],
      ["leads", `insert into leads (agent_id, dba) values ('${PARTNER_ID}', 'Own lead')`],
      ["ghost_sheets", `insert into ghost_sheets (agent_id, dba) values ('${PARTNER_ID}', 'Own sheet')`],
      ["pre_apps", `insert into pre_apps (agent_id, dba_name, legal_business_name) values ('${PARTNER_ID}', 'Own', 'Own LLC')`],
      ["support_tickets", `insert into support_tickets (agent_id, subject) values ('${PARTNER_ID}', 'Own ticket')`],
      ["notes", `insert into notes (agent_id, owner_type, owner_id, body) select '${PARTNER_ID}', 'lead', id, 'n' from leads limit 1`],
      ["tasks", `insert into tasks (agent_id, owner_type, owner_id, title) select '${PARTNER_ID}', 'lead', id, 't' from leads limit 1`],
      ["quotes", `insert into quotes (agent_id, lead_id, customer_name) select '${PARTNER_ID}', id, 'q' from leads limit 1`],
      [
        "marketing_material_events",
        `insert into marketing_materials (category, title, uploaded_by) values ('Flyers', 'F', '${ADMIN_ID}');
         insert into marketing_material_events (material_id, agent_id, event_type)
           select id, '${PARTNER_ID}', 'viewed' from marketing_materials limit 1`,
      ],
      ["rep_payout_rows", `insert into rep_payout_rows (agent_id, period, mid) values ('${PARTNER_ID}', '2026-08-01', 'OWN-MID-1')`],
    ])("a login owning a row in %s", async (table, sql) => {
      await db.exec(sql);
      await refused(PARTNER_ID, AGENT_ID, new RegExp(`Pat Partner already owns records \\(${table}\\)`));
    });

    it("a live override recipient (an ended one is fine)", async () => {
      const [{ id: merchant }] = await rows<{ id: number }>(
        db,
        `select id from merchants where agent_id = '${AGENT_ID}' order by id limit 1`,
      );
      await db.exec(`
        update merchants set mid = 'OVR-MID-1', split_agent_pct = 50, split_company_pct = 50 where id = ${merchant};
        insert into merchant_overrides (merchant_id, recipient_id, override_pct, effective_from, funded_by)
        values (${merchant}, '${PARTNER_ID}', 5, '2030-01-01', 'owner');`);
      await refused(PARTNER_ID, OTHER_AGENT_ID, /Pat Partner receives a live override/);
      // Ended, with no month committed after: still "live" until a month passes it,
      // so close it in the past instead.
      await db.exec(`update merchant_overrides set effective_from = '2020-01-01', effective_to = '2020-02-01'`);
      await db.exec(`insert into rep_payout_rows (agent_id, period, mid, merchant_id, line_kind)
                     values ('${AGENT_ID}', '2020-03-01', 'OVR-MID-1', ${merchant}, 'import')`);
      expect(await attempt(ADMIN_ID, addSql(PARTNER_ID, OTHER_AGENT_ID))).toBeNull();
    });

    it("a live shared-account party", async () => {
      const [{ id: merchant }] = await rows<{ id: number }>(
        db,
        `select id from merchants where agent_id = '${AGENT_ID}' order by id limit 1`,
      );
      await db.exec(`
        update merchants set mid = 'SHR-MID-1', split_agent_pct = 50, split_company_pct = 50 where id = ${merchant};
        insert into merchant_rep_shares (merchant_id, primary_agent_id, secondary_agent_id,
                                         primary_rep_pct, secondary_rep_pct, effective_from)
        values (${merchant}, '${AGENT_ID}', '${PARTNER_ID}', 25, 25, '2030-01-01');`);
      await refused(PARTNER_ID, OTHER_AGENT_ID, /Pat Partner is a party to a live shared account/);
    });
  });

  describe("refuses a rep who cannot have partner logins (PT409)", () => {
    it("an inactive rep", async () => {
      const error = await attempt(ADMIN_ID, addSql(PARTNER_ID, GONE_ID));
      expect([error?.code, error?.message]).toEqual([
        "PT409",
        "Gone Agent is not an active rep. A partner login works an active rep's book.",
      ]);
    });

    it("an admin", async () => {
      const error = await attempt(ADMIN_ID, addSql(PARTNER_ID, ADMIN_ID));
      expect([error?.code, error?.message]).toEqual([
        "PT409",
        "Admin User is not an active rep. A partner login works an active rep's book.",
      ]);
    });

    it("a rep who is a live partner login themselves (one hop only)", async () => {
      await add(PARTNER2_ID, AGENT_ID);
      const error = await attempt(ADMIN_ID, addSql(PARTNER_ID, PARTNER2_ID));
      expect([error?.code, error?.message]).toEqual([
        "PT409",
        "Sam Second is a partner login themselves, so they cannot have partner logins.",
      ]);
      expect((await delegations()).length).toBe(1);
    });
  });

  it("takes the two profiles rows FOR UPDATE before deciding", async () => {
    const [{ src }] = await rows<{ src: string }>(
      db,
      `select prosrc as src from pg_proc where oid = 'public.add_agent_delegate(uuid, uuid, text)'::regprocedure`,
    );
    const lock = src.search(/from profiles\s+where id in \(delegate_id_input, principal_id_input\)\s+order by id\s+for update/);
    expect(lock).toBeGreaterThan(-1);
    expect(src.indexOf("is an admin")).toBeGreaterThan(lock);
    // No exception handler anywhere: the audit insert fails closed.
    expect(src).not.toMatch(/\bexception\s+when\b/i);
  });
});

describe("revoke_agent_delegate", () => {
  it("is admin only: PT403 for a rep, the partner and no JWT", async () => {
    const id = await add();
    for (const who of [AGENT_ID, PARTNER_ID, OTHER_AGENT_ID, null]) {
      const error = await attempt(who, revokeSql(id));
      expect([error?.code, error?.message], String(who)).toEqual(["PT403", "admin only"]);
    }
    expect((await delegations())[0].revoked).toBe(false);
  });

  it.each([
    ["no id", () => revokeSql(null), "22023", /Choose the partner access to remove/],
    ["a short reason", () => revokeSql(1, "nope"), "22023", /reason of 10 to 500/],
    ["a long reason", () => revokeSql(1, "z".repeat(501)), "22023", /reason of 10 to 500/],
    ["an id that does not exist", () => revokeSql(999999), "PT404", /That partner access does not exist/],
  ])("refuses %s", async (_label, sql, code, message) => {
    await add();
    const before = await audit();
    const error = await attempt(ADMIN_ID, sql());
    expect(error?.code).toBe(code);
    expect(error?.message).toMatch(message);
    expect((await delegations())[0].revoked).toBe(false);
    expect(await audit()).toEqual(before);
  });

  it("sets revoked_at, keeps the row, audits once; refuses a second revoke; the partner can be added again", async () => {
    const id = await add();
    expect(await attempt(ADMIN_ID, revokeSql(id, "Partnership ended today."))).toBeNull();
    expect(await delegations()).toEqual([{ id, delegate_id: PARTNER_ID, principal_id: AGENT_ID, revoked: true }]);
    expect((await audit()).at(-1)).toEqual({
      actor_id: ADMIN_ID,
      action: "revoke_agent_delegate",
      table_name: "agent_delegates",
      row_id: String(id),
      detail: "reason: Partnership ended today.",
    });

    const again = await attempt(ADMIN_ID, revokeSql(id));
    expect([again?.code, again?.message]).toEqual(["PT409", "This partner access was already removed."]);
    expect((await audit()).filter((a) => a.action === "revoke_agent_delegate").length).toBe(1);

    const second = await add(PARTNER_ID, AGENT_ID);
    expect((await delegations()).map((d) => [d.id, d.revoked])).toEqual([
      [id, true],
      [second, false],
    ]);
  });
});

describe("acting_agent_id()", () => {
  it("is the caller for an admin, a rep and another rep", async () => {
    expect(await acting(ADMIN_ID)).toBe(ADMIN_ID);
    expect(await acting(AGENT_ID)).toBe(AGENT_ID);
    expect(await acting(OTHER_AGENT_ID)).toBe(OTHER_AGENT_ID);
  });

  it("is auth.uid() for a caller with no live delegation, active or not; null with no JWT", async () => {
    // Step 2 (20261218150714) made this the fast path: no delegation row means
    // auth.uid() back after one index probe, whatever the caller's profile
    // says. A deactivated rep is still refused everywhere: every policy pairs
    // the helper with is_active_agent(), and the definers that read it keep
    // their own "account is deactivated" refusal. That refusal is the reason
    // for the change: a null here turned it into "not found"
    // (tests/rls/partner-login-equivalence.test.ts).
    expect(await acting(GONE_ID)).toBe(GONE_ID);
    expect(await acting(MISSING_ID)).toBe(MISSING_ID);
    expect(await acting(null)).toBeNull();
  });

  it("is the principal for a live partner login", async () => {
    await add(PARTNER_ID, AGENT_ID);
    expect(await acting(PARTNER_ID)).toBe(AGENT_ID);
    // The principal and everyone else are unaffected.
    expect(await acting(AGENT_ID)).toBe(AGENT_ID);
    expect(await acting(OTHER_AGENT_ID)).toBe(OTHER_AGENT_ID);
    expect(await acting(ADMIN_ID)).toBe(ADMIN_ID);
  });

  it("is null, never the partner's own id, when the principal is deactivated; back when reactivated", async () => {
    await add(PARTNER_ID, AGENT_ID);
    await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
    expect(await acting(PARTNER_ID)).toBeNull();
    await db.exec(`update profiles set is_active = true where id = '${AGENT_ID}'`);
    expect(await acting(PARTNER_ID)).toBe(AGENT_ID);
  });

  it("is null when the principal is made an admin by a raw platform update", async () => {
    await add(PARTNER_ID, AGENT_ID);
    await db.exec(`update profiles set role = 'admin' where id = '${AGENT_ID}'`);
    expect(await acting(PARTNER_ID)).toBeNull();
  });

  it("is null when the partner login itself is made an admin by a raw update, or deactivated", async () => {
    await add(PARTNER_ID, AGENT_ID);
    await db.exec(`update profiles set role = 'admin' where id = '${PARTNER_ID}'`);
    expect(await acting(PARTNER_ID)).toBeNull();
    await db.exec(`update profiles set role = 'agent', is_active = false where id = '${PARTNER_ID}'`);
    expect(await acting(PARTNER_ID)).toBeNull();
  });

  it("is the partner's own id once the access is revoked (an empty book: they own nothing)", async () => {
    const id = await add(PARTNER_ID, AGENT_ID);
    await one(ADMIN_ID, revokeSql(id));
    expect(await acting(PARTNER_ID)).toBe(PARTNER_ID);
  });

  it("is stable and the same for a partner as for the principal while live", async () => {
    await add(PARTNER2_ID, AGENT_ID);
    await add(PARTNER_ID, AGENT_ID);
    expect(await acting(PARTNER_ID)).toBe(await acting(AGENT_ID));
    expect(await acting(PARTNER2_ID)).toBe(await acting(AGENT_ID));
    const [{ volatility }] = await rows<{ volatility: string }>(
      db,
      `select provolatile as volatility from pg_proc where oid = 'public.acting_agent_id()'::regprocedure`,
    );
    expect(volatility).toBe("s");
  });
});

describe("my_acting_context()", () => {
  it("for a non-delegate: acting id and is_delegate only, the principal key ABSENT", async () => {
    for (const who of [ADMIN_ID, AGENT_ID, OTHER_AGENT_ID]) {
      expect(await context(who), who).toStrictEqual({ acting_agent_id: who, is_delegate: false });
    }
    // A deactivated non-delegate: the fast path (20261218150714) gives its own id.
    expect(await context(GONE_ID)).toStrictEqual({ acting_agent_id: GONE_ID, is_delegate: false });
  });

  it("for a partner: the principal's id, name, number and active flag, and nothing else", async () => {
    await db.exec(`
      update profiles set agent_number = '4471', territory = 'East', manager_id = '${ADMIN_ID}',
             legal_name = 'Agent Legal', llc_legal_name = 'Agent LLC', split_rate_pct = 40,
             email = 'agent@tapswipe.test'
       where id = '${AGENT_ID}';`);
    await add(PARTNER_ID, AGENT_ID);
    const ctx = await context(PARTNER_ID);
    expect(ctx).toStrictEqual({
      acting_agent_id: AGENT_ID,
      is_delegate: true,
      principal: { id: AGENT_ID, full_name: "Agent User", agent_number: "4471", is_active: true },
    });
    const text = JSON.stringify(ctx);
    for (const hidden of ["East", "Agent Legal", "Agent LLC", "40", "agent@tapswipe.test", ADMIN_ID]) {
      expect(text, hidden).not.toContain(hidden);
    }
  });

  it("for a partner whose principal is deactivated: acting id null, principal shown inactive", async () => {
    await add(PARTNER_ID, AGENT_ID);
    await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
    expect(await context(PARTNER_ID)).toStrictEqual({
      acting_agent_id: null,
      is_delegate: true,
      principal: { id: AGENT_ID, full_name: "Agent User", agent_number: null, is_active: false },
    });
  });

  it("for a deactivated partner login: no principal key at all", async () => {
    await add(PARTNER_ID, AGENT_ID);
    await db.exec(`update profiles set is_active = false where id = '${PARTNER_ID}'`);
    expect(await context(PARTNER_ID)).toStrictEqual({ acting_agent_id: null, is_delegate: true });
  });

  it("for a revoked partner: an ordinary agent again", async () => {
    const id = await add(PARTNER_ID, AGENT_ID);
    await one(ADMIN_ID, revokeSql(id));
    expect(await context(PARTNER_ID)).toStrictEqual({ acting_agent_id: PARTNER_ID, is_delegate: false });
  });
});

describe("equivalence: without a delegation, the helper is auth.uid()", () => {
  it("holds for every seeded persona, with and without an unrelated live delegation", async () => {
    const personas = (await rows<{ id: string }>(db, `select id from profiles where is_active order by id`)).map(
      (r) => r.id,
    );
    expect(personas.length).toBeGreaterThanOrEqual(4);
    const check = async () => {
      for (const who of personas) {
        if (who === PARTNER_ID) continue;
        const [row] = await (async () => {
          await asUser(db, who);
          try {
            return await rows<{ same: boolean }>(db, `select acting_agent_id() is not distinct from auth.uid() as same`);
          } finally {
            await asPlatform(db);
          }
        })();
        expect(row.same, who).toBe(true);
      }
    };
    await check();
    await add(PARTNER_ID, OTHER_AGENT_ID);
    await check();
  });
});
