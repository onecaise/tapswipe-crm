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
 * Part A: admins who also own accounts (docs/claude/features-decisions.md).
 *
 * "My accounts" is a NARROWING in application code (an owner id ANDed onto
 * reads RLS already scopes). What the database adds for it, pinned here:
 *   1. search_crm(text, int, uuid) (20261204120000): the owner argument only
 *      narrows; a rep naming anyone else gets nothing.
 *   2. search_users(text, int) (20261204121000): admins only; a rep finds
 *      nobody, not even themselves.
 *   3. agent_payout_summary(uuid) (20261204122000): one person's months, to
 *      the cent, past 1,000 ledger lines; a rep gets nothing for another id.
 * And the two-admin case the task names: each admin in My accounts sees only
 * their own merchants and leads, never the other's; in Everyone both see all.
 */

const ADMIN2_ID = "44444444-4444-4444-4444-444444444444";

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

beforeEach(async () => {
  await resetData(db);
  await asPlatform(db);
  await db.exec(`
    insert into auth.users (id, email) values ('${ADMIN2_ID}', 'wes@tapswipe.test')
      on conflict do nothing;
    insert into profiles (id, full_name, role, is_active, email, agent_number)
    values ('${ADMIN2_ID}', 'Second Admin', 'admin', true, 'wes@tapswipe.test', '122')
      on conflict (id) do update set role = 'admin', is_active = true, agent_number = '122';
    update profiles set agent_number = '100', email = 'admin@tapswipe.test' where id = '${ADMIN_ID}';

    insert into merchants (agent_id, mid, dba, status, city, state) values
      ('${ADMIN_ID}',  'ADM1000001', 'Zeta Owned By Admin One', 'active', 'Nashville', 'TN'),
      ('${ADMIN2_ID}', 'ADM2000001', 'Zeta Owned By Admin Two', 'active', 'Memphis', 'TN');
    insert into leads (agent_id, dba, status) values
      ('${ADMIN_ID}',  'Zeta Lead Admin One', 'new'),
      ('${ADMIN2_ID}', 'Zeta Lead Admin Two', 'contacted');
  `);
});

afterAll(async () => {
  await db?.close();
});

async function as<T>(who: string, sql: string): Promise<T[]> {
  await asUser(db, who);
  try {
    return await rows<T>(db, sql);
  } finally {
    await asPlatform(db);
  }
}

/** The app's "My accounts" read: the caller's RLS, plus agent_id = owner. */
const zetaMerchants = (owner: string | null) =>
  `select dba from merchants where dba like 'Zeta%' ${owner ? `and agent_id = '${owner}'` : ""} order by dba`;
const zetaLeads = (owner: string | null) =>
  `select dba from leads where dba like 'Zeta%' ${owner ? `and agent_id = '${owner}'` : ""} order by dba`;

describe("two admins who each own accounts", () => {
  it("in My accounts each sees only their own merchants and leads", async () => {
    expect(await as(ADMIN_ID, zetaMerchants(ADMIN_ID))).toEqual([{ dba: "Zeta Owned By Admin One" }]);
    expect(await as(ADMIN2_ID, zetaMerchants(ADMIN2_ID))).toEqual([{ dba: "Zeta Owned By Admin Two" }]);
    expect(await as(ADMIN_ID, zetaLeads(ADMIN_ID))).toEqual([{ dba: "Zeta Lead Admin One" }]);
    expect(await as(ADMIN2_ID, zetaLeads(ADMIN2_ID))).toEqual([{ dba: "Zeta Lead Admin Two" }]);
  });

  it("in Everyone both see everything", async () => {
    for (const who of [ADMIN_ID, ADMIN2_ID]) {
      expect(await as(who, zetaMerchants(null))).toHaveLength(2);
      expect(await as(who, zetaLeads(null))).toHaveLength(2);
    }
  });

  it("the lead board counts and dashboard figures narrow the same way", async () => {
    const counts = async (who: string, owner: string | null) =>
      as<{ status: string; n: string }>(
        who,
        `select status, n::text from lead_board_counts(${owner ? `'${owner}'` : "null"})
          where status in ('new', 'contacted')`,
      );
    const mine1 = await counts(ADMIN_ID, ADMIN_ID);
    const all1 = await counts(ADMIN_ID, null);
    const mine2 = await counts(ADMIN2_ID, ADMIN2_ID);
    expect(mine1.find((r) => r.status === "contacted")).toBeUndefined();
    expect(mine2.find((r) => r.status === "new")).toBeUndefined();
    expect(Number(all1.find((r) => r.status === "contacted")?.n)).toBeGreaterThanOrEqual(1);
  });

  it("search narrows to the owner's records; Everyone finds both", async () => {
    const hits = async (who: string, owner: string | null) =>
      (
        await as<{ kind: string; title: string }>(
          who,
          `select kind, title from search_crm('Zeta', 10, ${owner ? `'${owner}'` : "null"}) order by kind, title`,
        )
      ).map((h) => `${h.kind}:${h.title}`);
    expect(await hits(ADMIN_ID, ADMIN_ID)).toEqual(["lead:Zeta Lead Admin One", "merchant:Zeta Owned By Admin One"]);
    expect(await hits(ADMIN2_ID, ADMIN2_ID)).toEqual(["lead:Zeta Lead Admin Two", "merchant:Zeta Owned By Admin Two"]);
    expect(await hits(ADMIN_ID, null)).toHaveLength(4);
    // The two-argument call (an app deployed before the third argument) still works.
    const [{ n }] = await as<{ n: number }>(ADMIN_ID, `select count(*)::int as n from search_crm('Zeta', 10)`);
    expect(n).toBe(4);
  });
});

describe("search_crm's owner argument never widens", () => {
  it("a rep naming an admin (or another rep) as owner gets nothing", async () => {
    await asPlatform(db);
    await db.exec(`insert into leads (agent_id, dba) values ('${OTHER_AGENT_ID}', 'Zeta Other Rep Lead')`);
    for (const owner of [ADMIN_ID, OTHER_AGENT_ID]) {
      expect(await as(AGENT_ID, `select * from search_crm('Zeta', 10, '${owner}')`)).toEqual([]);
    }
  });

  it("is security invoker, search_path pinned, no anon or PUBLIC execute", async () => {
    const [fn] = await rows<{ prosecdef: boolean; proconfig: string[]; anon: boolean; authn: boolean }>(
      db,
      `select prosecdef, proconfig,
              has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as authn
         from pg_proc where oid = 'public.search_crm(text, int, uuid)'::regprocedure`,
    );
    expect(fn).toMatchObject({ prosecdef: false, anon: false, authn: true });
    expect(fn.proconfig).toContain("search_path=public, pg_temp");
    const old = await rows(db, `select 1 from pg_proc where proname = 'search_crm' and pronargs = 2`);
    expect(old).toEqual([]);
  });
});

describe("search_users: the Users group, admins only", () => {
  it("an admin finds people by name, email or agent number", async () => {
    const find = async (term: string) =>
      (await as<{ full_name: string }>(ADMIN_ID, `select full_name from search_users('${term}', 10)`)).map(
        (r) => r.full_name,
      );
    expect(await find("Second")).toEqual(["Second Admin"]);
    expect(await find("wes@")).toEqual(["Second Admin"]);
    expect(await find("122")).toEqual(["Second Admin"]);
    expect(await find("x")).toEqual([]); // under the two-character floor
  });

  it("a rep finds nobody, not even themselves", async () => {
    await asPlatform(db);
    await db.exec(`update profiles set agent_number = '4471' where id = '${AGENT_ID}'`);
    expect(await as(AGENT_ID, `select * from search_users('Agent', 10)`)).toEqual([]);
    expect(await as(AGENT_ID, `select * from search_users('Second', 10)`)).toEqual([]);
    expect(await as(AGENT_ID, `select * from search_users('4471', 10)`)).toEqual([]);
  });

  it("returns no split rate, territory, manager or legal names", async () => {
    const cols = await rows<{ name: string }>(
      db,
      `select unnest(proargnames) as name from pg_proc
        where oid = 'public.search_users(text, int)'::regprocedure`,
    );
    const names = cols.map((c) => c.name);
    for (const hidden of ["split_rate_pct", "territory", "manager_id", "legal_name", "llc_legal_name"]) {
      expect(names).not.toContain(hidden);
    }
  });

  it("is security invoker with no anon execute", async () => {
    const [fn] = await rows<{ prosecdef: boolean; anon: boolean; authn: boolean; service: boolean }>(
      db,
      `select prosecdef,
              has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as authn,
              has_function_privilege('service_role', oid, 'execute') as service
         from pg_proc where oid = 'public.search_users(text, int)'::regprocedure`,
    );
    expect(fn).toEqual({ prosecdef: false, anon: false, authn: true, service: true });
  });
});

describe("agent_payout_summary: one person's months, past 1,000 lines", () => {
  const BIG = "2026-03-01";
  const SMALL = "2026-02-01";

  async function seedLedger() {
    await asPlatform(db);
    // 1,200 lines across three people with odd cents, plus an adjustment.
    await db.exec(`
      insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name,
                                   volume, residual_income, rep_split_pct)
      select case g % 3 when 0 then '${ADMIN_ID}'::uuid
                        when 1 then '${ADMIN2_ID}'::uuid
                        else '${AGENT_ID}'::uuid end,
             '${BIG}', 'TSYS', 'APS' || lpad(g::text, 7, '0'), 'Line ' || g,
             1000 + g * 1.37,
             case when g % 11 = 0 then null else round((g * 0.73 + 0.01)::numeric, 2) end,
             case when g % 11 = 0 then null else 40 + (g % 4) * 5 end
        from generate_series(1, 1200) g;
      insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name,
                                   volume, residual_income, rep_split_pct)
      values ('${ADMIN2_ID}', '${SMALL}', 'TSYS', 'APS9000001', 'Only Two', 99.99, 10.01, 50);
      insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name, line_kind,
                                   adjustment_amount, adjusts_period, adjustment_note)
      values ('${ADMIN_ID}', '${BIG}', 'TSYS', 'APS0000003', 'Line 3', 'adjustment', -3.33, '${SMALL}', 'fix');
    `);
  }

  const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

  async function truth(agent: string) {
    await asPlatform(db);
    return rows<{ period: string; payout: string; volume: string; n: number }>(
      db,
      `select period::text,
              round(coalesce(sum(rep_payout), 0), 2)::text as payout,
              round(coalesce(sum(volume) filter (where line_kind not in ('adjustment', 'override')), 0), 2)::text as volume,
              (count(*) filter (where line_kind not in ('adjustment', 'override')))::int as n
         from rep_payout_rows where agent_id = '${agent}' group by period order by period desc`,
    );
  }

  it("the fixture is past the cap", async () => {
    await seedLedger();
    const [{ n }] = await rows<{ n: number }>(db, `select count(*)::int as n from rep_payout_rows`);
    expect(n).toBeGreaterThan(1000);
  });

  it("an admin reading another person's months gets the database's own sums to the cent", async () => {
    await seedLedger();
    for (const agent of [ADMIN_ID, ADMIN2_ID, AGENT_ID]) {
      const got = await as<{ period: string; rows: string; volume: string; rep_payout: string }>(
        ADMIN_ID,
        `select period::text, rows::text, volume::text, rep_payout::text from agent_payout_summary('${agent}')`,
      );
      const want = await truth(agent);
      expect(got.map((g) => g.period)).toEqual(want.map((w) => w.period));
      got.forEach((g, i) => {
        expect(cents(g.rep_payout)).toBe(cents(want[i].payout));
        expect(cents(g.volume)).toBe(cents(want[i].volume));
        expect(Number(g.rows)).toBe(want[i].n);
      });
    }
  });

  it("shows only months where that person has lines", async () => {
    await seedLedger();
    const one = await as<{ period: string }>(ADMIN_ID, `select period::text from agent_payout_summary('${ADMIN_ID}')`);
    expect(one.map((r) => r.period)).toEqual([BIG]);
    const two = await as<{ period: string }>(ADMIN_ID, `select period::text from agent_payout_summary('${ADMIN2_ID}')`);
    expect(two.map((r) => r.period)).toEqual([BIG, SMALL]);
  });

  it("a rep gets their own months for their own id and nothing for anyone else's", async () => {
    await seedLedger();
    const own = await as<{ rep_payout: string }>(AGENT_ID, `select rep_payout::text from agent_payout_summary('${AGENT_ID}')`);
    const [want] = await truth(AGENT_ID);
    expect(cents(own[0].rep_payout)).toBe(cents(want.payout));
    for (const other of [ADMIN_ID, ADMIN2_ID, OTHER_AGENT_ID]) {
      expect(await as(AGENT_ID, `select * from agent_payout_summary('${other}')`)).toEqual([]);
    }
    expect(await as(AGENT_ID, `select * from agent_payout_summary(null)`)).toEqual([]);
  });

  it("is security invoker, search_path pinned, no anon execute", async () => {
    const [fn] = await rows<{ prosecdef: boolean; proconfig: string[]; anon: boolean; authn: boolean }>(
      db,
      `select prosecdef, proconfig,
              has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as authn
         from pg_proc where oid = 'public.agent_payout_summary(uuid)'::regprocedure`,
    );
    expect(fn).toMatchObject({ prosecdef: false, anon: false, authn: true });
    expect(fn.proconfig).toContain("search_path=public, pg_temp");
  });
});

describe("My accounts on Pre-apps, Ghost sheets and Support tickets (follow-up)", () => {
  async function seedThree() {
    await asPlatform(db);
    await db.exec(`
      insert into pre_apps (agent_id, dba_name, legal_business_name) values
        ('${ADMIN_ID}',  'Zeta App Admin One', 'Zeta App Admin One LLC'),
        ('${ADMIN2_ID}', 'Zeta App Admin Two', 'Zeta App Admin Two LLC');
      insert into ghost_sheets (agent_id, dba) values
        ('${ADMIN_ID}',  'Zeta Sheet Admin One'),
        ('${ADMIN2_ID}', 'Zeta Sheet Admin Two');
      insert into support_tickets (agent_id, subject) values
        ('${ADMIN_ID}',  'Zeta Ticket Admin One'),
        ('${ADMIN2_ID}', 'Zeta Ticket Admin Two');
    `);
  }

  // The app's reads: the caller's RLS, plus agent_id = owner in My accounts.
  const reads: [string, (owner: string | null) => string][] = [
    ["pre_apps", (o) => `select dba_name as name from pre_apps where dba_name like 'Zeta%' ${o ? `and agent_id = '${o}'` : ""} order by 1`],
    ["ghost_sheets", (o) => `select dba as name from ghost_sheets where dba like 'Zeta%' ${o ? `and agent_id = '${o}'` : ""} order by 1`],
    ["support_tickets", (o) => `select subject as name from support_tickets where subject like 'Zeta%' ${o ? `and agent_id = '${o}'` : ""} order by 1`],
  ];

  it("in My accounts each admin sees only their own, never the other's", async () => {
    await seedThree();
    for (const [table, sql] of reads) {
      const one = (await as<{ name: string }>(ADMIN_ID, sql(ADMIN_ID))).map((r) => r.name);
      const two = (await as<{ name: string }>(ADMIN2_ID, sql(ADMIN2_ID))).map((r) => r.name);
      expect(one, table).toHaveLength(1);
      expect(one[0], table).toMatch(/Admin One$/);
      expect(two, table).toHaveLength(1);
      expect(two[0], table).toMatch(/Admin Two$/);
    }
  });

  it("in Everyone both admins see both", async () => {
    await seedThree();
    for (const [table, sql] of reads) {
      for (const who of [ADMIN_ID, ADMIN2_ID]) {
        expect(await as(who, sql(null)), `${table} ${who}`).toHaveLength(2);
      }
    }
  });

  it("a rep sees neither admin's records, owner filter or not", async () => {
    await seedThree();
    for (const [table, sql] of reads) {
      for (const owner of [null, ADMIN_ID, ADMIN2_ID]) {
        expect(await as(AGENT_ID, sql(owner)), `${table} ${owner}`).toEqual([]);
      }
    }
  });
});
