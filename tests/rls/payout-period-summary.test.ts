import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { payoutTotals, toPeriodSummaries, type PeriodSummaryRow } from "@/lib/payouts";
import {
  ADMIN_ID,
  AGENT_ID,
  OTHER_AGENT_ID,
  asPlatform,
  asUser,
  commitV3,
  createTestDb,
  insertBatch,
  resetData,
  rows,
  stageForCommit,
  type TestDb,
} from "../helpers/db";

/**
 * payout_period_summary() (20261201120000): the /payouts index's months,
 * summed in Postgres because PostgREST's 1,000-row cap cut the old read of
 * every ledger line short (docs/claude/row-cap-sweep.md).
 *
 * What this file pins:
 *   1. The catalog: invoker, search_path pinned, no anon or PUBLIC EXECUTE.
 *   2. Over 1,000 ledger lines -- import lines in four months, one of them
 *      holding nothing but an adjustment, plus a real override month through
 *      commit v3 -- every month is there and its rep_payout equals the
 *      database's own sum(rep_payout) to the cent, for the admin and for a rep.
 *   3. The function's figures equal lib/payouts.ts payoutTotals() over the
 *      same lines: the rules moved into SQL, not changed.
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

const BIG = "2026-03-01"; // 1,100 lines: past the cap on its own
const OLD = "2025-11-01"; // the month the old read dropped
const ONLY_ADJ = "2025-10-01"; // a month with no import line at all
const OVR = "2026-04-01"; // committed through v3, with an override

async function seedLedger(): Promise<void> {
  await asPlatform(db);
  // 1,100 import lines in BIG across two reps, every tenth one unfilled, and
  // figures with odd cents so a float sum would drift.
  await db.exec(`
    insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name,
                                 volume, residual_income, rep_split_pct)
    select case when g % 3 = 0 then '${OTHER_AGENT_ID}'::uuid else '${AGENT_ID}'::uuid end,
           '${BIG}', 'TSYS', 'BIG' || lpad(g::text, 6, '0'), 'Big ' || g,
           1000 + g * 1.37,
           case when g % 10 = 0 then null else round((g * 0.73 + 0.01)::numeric, 2) end,
           case when g % 10 = 0 then null else 40 + (g % 3) * 5 end
      from generate_series(1, 1100) g;
    insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name,
                                 volume, residual_income, rep_split_pct)
    values ('${AGENT_ID}', '${OLD}', 'TSYS', 'OLD000001', 'Old One', 500.00, 33.33, 50),
           ('${OTHER_AGENT_ID}', '${OLD}', 'TSYS', 'OLD000002', 'Old Two', 250.50, 12.34, 45);
    insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name, line_kind,
                                 adjustment_amount, adjusts_period, adjustment_note)
    values ('${AGENT_ID}', '${ONLY_ADJ}', 'TSYS', 'OLD000001', 'Old One', 'adjustment',
            -7.77, '2025-09-01', 'A correction'),
           ('${AGENT_ID}', '${BIG}', 'TSYS', 'BIG000001', 'Big 1', 'adjustment',
            2.50, '${OLD}', 'Another');
  `);

  // A real override month: the owner's import line, the owner's debit and
  // the recipient's credit, all written by commit v3.
  const [{ id: merchantId }] = await rows<{ id: number }>(db, `
    insert into merchants (agent_id, mid, dba, status, split_agent_pct, split_company_pct, city, state)
    values ('${AGENT_ID}', 'OVR000001', 'Override Co', 'active', 50, 50, 'Nashville', 'TN')
    returning id`);
  await db.exec(`
    insert into merchant_overrides (merchant_id, recipient_id, override_pct, effective_from, funded_by)
    values (${merchantId}, '${OTHER_AGENT_ID}', 10, '${OVR}', 'owner')`);
  const batch = await insertBatch(db, { extra: { processor: "'TSYS'", period: `'${OVR}'` } });
  await stageForCommit(db, batch, [{ mid: "OVR000001", residual: "123.45" }]);
  await commitV3(db, batch, ["bad_numbers", "processor_mismatch", "inactive_merchant"]);
  await asPlatform(db);
}

type Fn = PeriodSummaryRow;

async function summary(who: string): Promise<Fn[]> {
  await asUser(db, who);
  try {
    return await rows<Fn>(db, `select period::text, rows, adjustments, overrides, volume, residual_income,
                                      rep_payout, unfilled from payout_period_summary()`);
  } finally {
    await asPlatform(db);
  }
}

/** The database's own figures, as the platform, scoped by hand to `who`. */
async function truth(who: string | null): Promise<Map<string, string>> {
  await asPlatform(db);
  const scoped = who === null ? "" : `where agent_id = '${who}'`;
  const found = await rows<{ period: string; total: string }>(db, `
    select period::text, round(coalesce(sum(rep_payout), 0), 2)::text as total
      from rep_payout_rows ${scoped} group by period`);
  return new Map(found.map((r) => [r.period, r.total]));
}

const cents = (value: number | string | null) => Math.round(Number(value ?? 0) * 100);

describe("payout_period_summary: the catalog", () => {
  it("is security invoker with search_path pinned, and no EXECUTE for anon or PUBLIC", async () => {
    await asPlatform(db);
    const [fn] = await rows<{ prosecdef: boolean; provolatile: string; proconfig: string[]; anon: boolean; authn: boolean; service: boolean; acl: string }>(
      db,
      `select prosecdef, provolatile, proconfig,
              has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as authn,
              has_function_privilege('service_role', oid, 'execute') as service,
              proacl::text as acl
         from pg_proc where oid = 'public.payout_period_summary()'::regprocedure`,
    );
    expect(fn.prosecdef).toBe(false);
    expect(fn.provolatile).toBe("s");
    expect(fn.proconfig).toContain("search_path=public, pg_temp");
    expect(fn).toMatchObject({ anon: false, authn: true, service: true });
    expect(fn.acl).not.toMatch(/(^|[{,])=X/);
  });

  it("answers anon with a permission error, not rows", async () => {
    await seedLedger();
    await db.exec(`set role anon`);
    try {
      await expect(db.query(`select * from payout_period_summary()`)).rejects.toThrow(/permission denied/);
    } finally {
      await asPlatform(db);
    }
  });
});

describe("payout_period_summary: over 1,000 ledger lines", () => {
  it("the fixture is past the cap", async () => {
    await seedLedger();
    const [{ n }] = await rows<{ n: number }>(db, `select count(*)::int as n from rep_payout_rows`);
    expect(n).toBeGreaterThan(1000);
  });

  it("lists every month for the admin, each total equal to the database's sum to the cent", async () => {
    await seedLedger();
    const expected = await truth(null);
    const got = await summary(ADMIN_ID);
    // Every month, newest first, the adjustment-only month included.
    expect(got.map((r) => r.period)).toEqual([...expected.keys()].sort().reverse());
    expect(got.map((r) => r.period)).toEqual(expect.arrayContaining([BIG, OLD, ONLY_ADJ, OVR]));
    for (const row of got) {
      expect(cents(row.rep_payout), row.period).toBe(cents(expected.get(row.period)!));
    }
    // And after the page's mapping, which only rounds for display.
    for (const month of toPeriodSummaries(got)) {
      expect(Math.round(month.repPayout * 100), month.period).toBe(cents(expected.get(month.period)!));
    }
  });

  it("a rep's months are their own lines only, each equal to the database's sum of them", async () => {
    await seedLedger();
    for (const who of [AGENT_ID, OTHER_AGENT_ID]) {
      const expected = await truth(who);
      const got = await summary(who);
      expect(got.map((r) => r.period), who).toEqual([...expected.keys()].sort().reverse());
      for (const row of got) {
        expect(cents(row.rep_payout), `${who} ${row.period}`).toBe(cents(expected.get(row.period)!));
      }
    }
    // OTHER_AGENT_ID has no line in the adjustment-only month: absent, not zero.
    expect((await summary(OTHER_AGENT_ID)).map((r) => r.period)).not.toContain(ONLY_ADJ);
  });

  it("applies payoutTotals()'s rules: counts, volume, residual and unfilled per month", async () => {
    await seedLedger();
    await asPlatform(db);
    const lines = await rows<{ period: string; volume: string | null; residual_income: string | null;
      rep_split_pct: string | null; rep_payout: string | null; line_kind: "import" | "adjustment" | "override" }>(
      db,
      `select period::text, volume, residual_income, rep_split_pct, rep_payout, line_kind from rep_payout_rows`,
    );
    const byPeriod = new Map<string, typeof lines>();
    for (const line of lines) byPeriod.set(line.period, [...(byPeriod.get(line.period) ?? []), line]);

    const got = toPeriodSummaries(await summary(ADMIN_ID));
    expect(got).toHaveLength(byPeriod.size);
    for (const month of got) {
      const reference = payoutTotals(
        byPeriod.get(month.period)!.map((l) => ({
          ...l,
          volume: l.volume === null ? null : Number(l.volume),
          residual_income: l.residual_income === null ? null : Number(l.residual_income),
          rep_split_pct: l.rep_split_pct === null ? null : Number(l.rep_split_pct),
          rep_payout: l.rep_payout === null ? null : Number(l.rep_payout),
        })),
      );
      expect(month, month.period).toEqual({ period: month.period, ...reference });
    }

    // Not vacuous: each rule has lines that exercise it.
    const big = got.find((m) => m.period === BIG)!;
    expect(big).toMatchObject({ rows: 1100, adjustments: 1, overrides: 0, unfilled: 110 });
    expect(got.find((m) => m.period === ONLY_ADJ)).toMatchObject({ rows: 0, adjustments: 1, repPayout: -7.77 });
    expect(got.find((m) => m.period === OVR)).toMatchObject({ rows: 1, overrides: 2 });
  });
});
