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
 * Part C's KPI functions (20261204140000-142000), docs/design/dashboard-kpis.md.
 *
 *   1. All three are invoker and executable by no anon: RLS is their scope.
 *   2. Over 1,000 ledger lines, every month's volume and ISO net equal the
 *      database's own sums to the cent -- for the admin, for a rep (own lines
 *      only), with the Agent and Processor filters.
 *   3. A rep naming another rep gets nothing.
 *   4. Active, new-live and revenue-at-risk follow the stated rules on a
 *      hand-built case, and a shared account is one merchant.
 *   5. Approval rate's and open tickets' counts.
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

async function as<T>(who: string, sql: string): Promise<T[]> {
  await asUser(db, who);
  try {
    return await rows<T>(db, sql);
  } finally {
    await asPlatform(db);
  }
}

const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

type Month = {
  period: string;
  volume: string;
  iso_net: string;
  net_yield_bps: string | null;
  active_merchants: string;
  new_live_merchants: string;
  at_risk_merchants: string;
  at_risk_amount: string;
};
const kpis = (who: string, agent: string | null = null, processor: string | null = null) =>
  as<Month>(
    who,
    `select period::text, volume::text, iso_net::text, net_yield_bps::text, active_merchants::text,
            new_live_merchants::text, at_risk_merchants::text, at_risk_amount::text
       from kpi_residual_months(${agent ? `'${agent}'` : "null"}, ${processor ? `'${processor}'` : "null"})`,
  );

async function line(agent: string, period: string, mid: string, volume: number | null, residual: number | null, processor = "TSYS", kind = "import") {
  await asPlatform(db);
  await db.exec(`
    insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name, volume, residual_income, rep_split_pct, line_kind,
                                 adjustment_amount, adjusts_period, adjustment_note)
    values ('${agent}', '${period}', '${processor}', '${mid}', '${mid}', ${volume ?? "null"}, ${residual ?? "null"}, 50, '${kind}',
            ${kind === "adjustment" ? "1.00, '2025-01-01', 'x'" : "null, null, null"})`);
}

describe("the catalog", () => {
  it("all three are invoker, search_path pinned, no anon execute", async () => {
    await asPlatform(db);
    for (const sig of ["kpi_residual_months(uuid, text)", "kpi_pre_app_months(uuid, text)", "kpi_ticket_months(uuid)"]) {
      const [fn] = await rows<{ prosecdef: boolean; proconfig: string[]; anon: boolean; authn: boolean }>(
        db,
        `select prosecdef, proconfig,
                has_function_privilege('anon', oid, 'execute') as anon,
                has_function_privilege('authenticated', oid, 'execute') as authn
           from pg_proc where oid = 'public.${sig}'::regprocedure`,
      );
      expect(fn, sig).toMatchObject({ prosecdef: false, anon: false, authn: true });
      expect(fn.proconfig).toContain("search_path=public, pg_temp");
    }
  });
});

describe("kpi_residual_months over 1,000 ledger lines", () => {
  async function seedBig() {
    await asPlatform(db);
    await db.exec(`
      insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name, volume, residual_income, rep_split_pct)
      select case when g % 3 = 0 then '${OTHER_AGENT_ID}'::uuid else '${AGENT_ID}'::uuid end,
             case when g % 2 = 0 then '2026-05-01'::date else '2026-06-01'::date end,
             case when g % 5 = 0 then 'Square' else 'TSYS' end,
             'K' || lpad(g::text, 6, '0'), 'M' || g,
             1000 + g * 1.37,
             case when g % 13 = 0 then null else round((g * 0.73 + 0.01)::numeric, 2) end,
             50
        from generate_series(1, 1300) g;
      insert into rep_payout_rows (agent_id, period, processor, mid, merchant_name, line_kind,
                                   adjustment_amount, adjusts_period, adjustment_note)
      values ('${AGENT_ID}', '2026-06-01', 'TSYS', 'K000001', 'adj', 'adjustment', 99.99, '2026-05-01', 'not volume');
    `);
  }

  async function truth(agent: string | null, processor: string | null) {
    await asPlatform(db);
    const where = [
      `line_kind not in ('adjustment', 'override')`,
      agent ? `agent_id = '${agent}'` : null,
      processor ? `processor = '${processor}'` : null,
    ].filter(Boolean).join(" and ");
    return rows<{ period: string; volume: string; iso_net: string }>(
      db,
      `select period::text, round(sum(coalesce(volume, 0)), 2)::text as volume,
              round(sum(coalesce(residual_income, 0)), 2)::text as iso_net
         from rep_payout_rows where ${where} group by period order by period desc`,
    );
  }

  it("the fixture is past the cap", async () => {
    await seedBig();
    const [{ n }] = await rows<{ n: number }>(db, `select count(*)::int as n from rep_payout_rows`);
    expect(n).toBeGreaterThan(1000);
  });

  it("each month equals the database's own sums to the cent, for every scope and filter", async () => {
    await seedBig();
    const cases: [string, string, string | null, string | null][] = [
      ["admin", ADMIN_ID, null, null],
      ["admin, agent filter", ADMIN_ID, AGENT_ID, null],
      ["admin, processor filter", ADMIN_ID, null, "Square"],
      ["rep (own lines only)", AGENT_ID, null, null],
      ["rep, processor filter", AGENT_ID, null, "TSYS"],
    ];
    for (const [label, who, agent, processor] of cases) {
      const got = await kpis(who, agent, processor);
      // A rep's truth is their own lines, whatever they pass.
      const want = await truth(who === AGENT_ID ? AGENT_ID : agent, processor);
      expect(got.map((g) => g.period), label).toEqual(want.map((w) => w.period));
      got.forEach((g, i) => {
        expect(cents(g.volume), `${label} ${g.period} volume`).toBe(cents(want[i].volume));
        expect(cents(g.iso_net), `${label} ${g.period} iso_net`).toBe(cents(want[i].iso_net));
        expect(Number(g.net_yield_bps)).toBeCloseTo((Number(want[i].iso_net) / Number(want[i].volume)) * 10000, 6);
      });
    }
  });

  it("gives a rep naming another rep nothing", async () => {
    await seedBig();
    expect(await kpis(AGENT_ID, OTHER_AGENT_ID)).toEqual([]);
    expect(await kpis(AGENT_ID, ADMIN_ID)).toEqual([]);
  });
});

describe("kpi_residual_months: the merchant rules", () => {
  it("active, new live, and revenue at risk as stated", async () => {
    // A: 100, 100, 100, then 50 -> at risk (50 < 70), amount 50.
    // B: 100, 100, 100, then 80 -> fine.
    // C: 90 in Jul only, then nothing in Oct at the same processor -> its one
    //    prior month averages 90 (not 90/3), at risk, amount 90.
    // D: Square, 300 in Sep; Square has no line in Oct -> not judged.
    // E: new in Oct (first active month), volume only.
    // S: a shared account -- signer volume, partner residual -- is ONE merchant.
    for (const p of ["2026-07-01", "2026-08-01", "2026-09-01"]) {
      await line(AGENT_ID, p, "MIDA0001", 1000, 100);
      await line(AGENT_ID, p, "MIDB0001", 1000, 100);
    }
    await line(AGENT_ID, "2026-07-01", "MIDC0001", 500, 90);
    await line(AGENT_ID, "2026-09-01", "MIDD0001", 3000, 300, "Square");
    await line(AGENT_ID, "2026-10-01", "MIDA0001", 1000, 50);
    await line(AGENT_ID, "2026-10-01", "MIDB0001", 1000, 80);
    await line(AGENT_ID, "2026-10-01", "MIDE0001", 700, 0);
    await line(AGENT_ID, "2026-10-01", "MIDS0001", 2000, 20);
    await line(OTHER_AGENT_ID, "2026-10-01", "MIDS0001", 0, 20);

    const [oct] = (await kpis(ADMIN_ID)).filter((m) => m.period === "2026-10-01");
    expect(Number(oct.active_merchants)).toBe(4); // A, B, E, S
    expect(Number(oct.new_live_merchants)).toBe(2); // E, S
    expect(Number(oct.at_risk_merchants)).toBe(2); // A, C
    expect(cents(oct.at_risk_amount)).toBe(5000 + 9000);
    expect(cents(oct.volume)).toBe(cents(1000 + 1000 + 700 + 2000));
    expect(cents(oct.iso_net)).toBe(cents(50 + 80 + 0 + 20 + 20));

    // The partner sees the shared account as theirs, alone.
    const [partnerOct] = await kpis(OTHER_AGENT_ID);
    expect(partnerOct.period).toBe("2026-10-01");
    expect(Number(partnerOct.active_merchants)).toBe(1);
  });

  it("the baseline month (earliest on the system) counts no new live merchants", async () => {
    await line(AGENT_ID, "2026-07-01", "MIDA0001", 1000, 100);
    await line(AGENT_ID, "2026-07-01", "MIDB0001", 1000, 100);
    await line(AGENT_ID, "2026-08-01", "MIDA0001", 1000, 100);
    await line(AGENT_ID, "2026-08-01", "MIDN0001", 500, 5);
    const months = await kpis(ADMIN_ID);
    const jul = months.find((m) => m.period === "2026-07-01")!;
    const aug = months.find((m) => m.period === "2026-08-01")!;
    expect(Number(jul.active_merchants)).toBe(2);
    expect(Number(jul.new_live_merchants)).toBe(0); // baseline: live before the CRM, not new
    expect(Number(aug.new_live_merchants)).toBe(1); // N
  });

  it("the baseline is the SYSTEM's earliest month, not the caller's", async () => {
    // The other rep's book starts in July; this rep's first line is in September.
    await line(OTHER_AGENT_ID, "2026-07-01", "MIDO0001", 1000, 100);
    await line(AGENT_ID, "2026-09-01", "MIDR0001", 1000, 50);
    const [sep] = await kpis(AGENT_ID);
    expect(sep.period).toBe("2026-09-01");
    expect(Number(sep.new_live_merchants)).toBe(1);
    // The rep learns only the date, through the helper: no figure of the other book.
    const [{ d }] = await as<{ d: string }>(AGENT_ID, `select ledger_baseline_month()::text as d`);
    expect(d).toBe("2026-07-01");
  });

  it("revenue at risk: no prior month never flags; one or two prior months average those that exist", async () => {
    // P: one prior month (Sep 100) -> avg 100; Oct 60 -> flagged, amount 40.
    // Q: two prior months (Aug 100, Sep 50) -> avg 75; Oct 60 -> not flagged (60 >= 52.5).
    // R: Oct only (no prior month) at 1 -> never flagged.
    // An anchor in June (outside October's window) so the baseline is not September.
    await line(AGENT_ID, "2026-06-01", "MIDX0001", 10, 1);
    await line(AGENT_ID, "2026-09-01", "MIDP0001", 1000, 100);
    await line(AGENT_ID, "2026-10-01", "MIDP0001", 1000, 60);
    await line(AGENT_ID, "2026-08-01", "MIDQ0001", 1000, 100);
    await line(AGENT_ID, "2026-09-01", "MIDQ0001", 1000, 50);
    await line(AGENT_ID, "2026-10-01", "MIDQ0001", 1000, 60);
    await line(AGENT_ID, "2026-10-01", "MIDR0001", 1000, 1);
    const oct = (await kpis(AGENT_ID)).find((m) => m.period === "2026-10-01")!;
    expect(Number(oct.at_risk_merchants)).toBe(1);
    expect(cents(oct.at_risk_amount)).toBe(4000);
  });

  it("ledger_baseline_month is definer, guarded, null for no session, no anon execute", async () => {
    await line(AGENT_ID, "2026-07-01", "MIDA0001", 1000, 100);
    await asPlatform(db);
    const [fn] = await rows<{ prosecdef: boolean; anon: boolean; authn: boolean }>(
      db,
      `select prosecdef, has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as authn
         from pg_proc where oid = 'public.ledger_baseline_month()'::regprocedure`,
    );
    expect(fn).toEqual({ prosecdef: true, anon: false, authn: true });
    await asUser(db, null);
    const [{ d }] = await rows<{ d: string | null }>(db, `select ledger_baseline_month()::text as d`);
    await asPlatform(db);
    expect(d).toBeNull();
  });

  it("net yield is null, not a division error, when volume is zero", async () => {
    await line(AGENT_ID, "2026-10-01", "MIDZ0001", 0, 5);
    const [m] = await kpis(AGENT_ID);
    expect(m.net_yield_bps).toBeNull();
  });
});

describe("kpi_pre_app_months", () => {
  it("counts submitted, approved and declined by submission month, scoped", async () => {
    await asPlatform(db);
    await db.exec(`
      select set_config('tapswipe.pre_app_transition', 'on', false);
      insert into pre_apps (agent_id, status, dba_name, legal_business_name, date_submitted, processor) values
        ('${AGENT_ID}', 'approved', 'KA1', 'KA1 LLC', '2026-10-03', 'TSYS'),
        ('${AGENT_ID}', 'approved', 'KA2', 'KA2 LLC', '2026-10-09', 'TSYS'),
        ('${AGENT_ID}', 'declined', 'KA3', 'KA3 LLC', '2026-10-20', 'Square'),
        ('${AGENT_ID}', 'submitted', 'KA4', 'KA4 LLC', '2026-10-21', 'TSYS'),
        ('${OTHER_AGENT_ID}', 'approved', 'KO1', 'KO1 LLC', '2026-10-05', 'TSYS');
      select set_config('tapswipe.pre_app_transition', '', false);
    `);
    const oct = async (who: string, agent: string | null = null, processor: string | null = null) =>
      (
        await as<{ month: string; submitted: string; approved: string; declined: string }>(
          who,
          `select month::text, submitted::text, approved::text, declined::text
             from kpi_pre_app_months(${agent ? `'${agent}'` : "null"}, ${processor ? `'${processor}'` : "null"})
            where month = '2026-10-01'`,
        )
      )[0];
    expect(await oct(AGENT_ID)).toMatchObject({ approved: "2", declined: "1" });
    expect(await oct(ADMIN_ID)).toMatchObject({ approved: "3", declined: "1" });
    expect(await oct(ADMIN_ID, OTHER_AGENT_ID)).toMatchObject({ approved: "1", declined: "0" });
    expect(await oct(ADMIN_ID, null, "Square")).toMatchObject({ approved: "0", declined: "1" });
    expect(await oct(AGENT_ID, OTHER_AGENT_ID)).toBeUndefined();
  });
});

describe("kpi_ticket_months", () => {
  it("open and high-priority open match the strip's rule, scoped", async () => {
    const sum = async (who: string, agent: string | null = null) => {
      const r = await as<{ open_now: string; high_open_now: string }>(
        who,
        `select open_now::text, high_open_now::text from kpi_ticket_months(${agent ? `'${agent}'` : "null"})`,
      );
      return { open: r.reduce((a, x) => a + Number(x.open_now), 0), high: r.reduce((a, x) => a + Number(x.high_open_now), 0) };
    };
    await asPlatform(db);
    const truth = async (agent: string | null) =>
      (
        await rows<{ open: number; high: number }>(
          db,
          `select count(*) filter (where status = 'open')::int as open,
                  count(*) filter (where status = 'open' and priority in ('High', 'Urgent'))::int as high
             from support_tickets ${agent ? `where agent_id = '${agent}'` : ""}`,
        )
      )[0];
    expect(await sum(ADMIN_ID)).toEqual(await truth(null));
    expect(await sum(AGENT_ID)).toEqual(await truth(AGENT_ID));
    expect((await sum(AGENT_ID)).high).toBeGreaterThanOrEqual(1);
    expect(await sum(AGENT_ID, OTHER_AGENT_ID)).toEqual({ open: 0, high: 0 });
  });
});
