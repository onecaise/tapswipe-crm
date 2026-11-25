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
 * The merchants columns the list page reads (MERCHANT_LIST_COLUMNS in
 * lib/merchants.ts, less the view's agent_name — the page reads them through
 * the merchant_list view since 20261124120000, whose own visibility is
 * tests/rls/merchant-list-view.test.ts). Kept literal here so the test exercises
 * the real columns rather than `select *`, which would hide a column the page
 * can't actually see.
 */
const LIST_COLUMNS =
  "id, agent_id, mid, dba, legal_business_name, status, processor, split_agent_pct, date_added";

const listQuery = (statusFilter?: string) => `
  select ${LIST_COLUMNS}
  from merchants
  ${statusFilter ? `where status = '${statusFilter}'` : ""}
  order by date_added desc, id desc
`;

type MerchantRow = {
  id: number;
  agent_id: string;
  dba: string;
  status: string;
};

type CountRow = { n: number };

// One database for the file, data reset before each test. Several of these
// mutate rows or deactivate the agent, so without the reset the suite would be
// order-dependent.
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

describe("merchants list scoping", () => {
  it("returns only the agent's own merchants", async () => {
    await asUser(db, AGENT_ID);

    const result = await rows<MerchantRow>(db, listQuery());

    expect(result).toHaveLength(2);
    expect(result.every((m) => m.agent_id === AGENT_ID)).toBe(true);
    expect(result.map((m) => m.dba).sort()).toEqual([
      "Agent Active Co",
      "Agent Inactive Co",
    ]);

    // The assertion that catches a leak: nothing belonging to the other agent.
    expect(result.map((m) => m.agent_id)).not.toContain(OTHER_AGENT_ID);
  });

  it("returns every merchant to an admin", async () => {
    await asUser(db, ADMIN_ID);

    const result = await rows<MerchantRow>(db, listQuery());

    // Without this the test above could pass against an empty table or a
    // deny-everyone policy.
    expect(result).toHaveLength(4);
    expect(new Set(result.map((m) => m.agent_id))).toEqual(
      new Set([AGENT_ID, OTHER_AGENT_ID]),
    );
  });

  it("returns nothing to an unauthenticated caller", async () => {
    await asUser(db, null);

    expect(await rows<MerchantRow>(db, listQuery())).toHaveLength(0);
  });
});

describe("merchants status filter", () => {
  it("intersects the status filter with the agent's own rows", async () => {
    await asUser(db, AGENT_ID);

    const active = await rows<MerchantRow>(db, listQuery("active"));

    // One of the four seeded merchants is both active and theirs. If the filter
    // ignored ownership this would be 2; if ownership ignored the filter, 2 also.
    expect(active).toHaveLength(1);
    expect(active[0].dba).toBe("Agent Active Co");
  });

  it("gives an admin every active merchant across agents", async () => {
    await asUser(db, ADMIN_ID);

    const active = await rows<MerchantRow>(db, listQuery("active"));

    expect(active).toHaveLength(2);
    expect(active.map((m) => m.dba).sort()).toEqual([
      "Agent Active Co",
      "Other Active Co",
    ]);
  });

  it("scopes the inactive and other filters the same way", async () => {
    await asUser(db, AGENT_ID);

    expect(await rows<MerchantRow>(db, listQuery("inactive"))).toHaveLength(1);
    // 'Other Other Co' is status 'other' but belongs to the other agent.
    expect(await rows<MerchantRow>(db, listQuery("other"))).toHaveLength(0);
  });
});

describe("merchants and deactivation", () => {
  it("hides all merchants from a deactivated agent", async () => {
    await asPlatform(db);
    await db.exec(
      `update profiles set is_active = false where id = '${AGENT_ID}';`,
    );

    await asUser(db, AGENT_ID);

    // Covered by the is_active_agent() gating in 20260805103000.
    expect(await rows<MerchantRow>(db, listQuery())).toHaveLength(0);
  });
});

describe("merchants write scoping", () => {
  it("does not let an agent update another agent's merchant", async () => {
    await asUser(db, AGENT_ID);

    // Filtered, not refused: the USING clause hides the row, so this matches
    // nothing. This is why the edit form checks the affected row count.
    await db.exec(
      `update merchants set dba = 'Hijacked' where dba = 'Other Active Co';`,
    );

    await asPlatform(db);
    const [{ n }] = await rows<CountRow>(
      db,
      `select count(*)::int as n from merchants where dba = 'Other Active Co'`,
    );
    expect(n).toBe(1);
  });

  it("does not let an agent reassign their own merchant to someone else", async () => {
    await asUser(db, AGENT_ID);

    // Since 20261125160000 authenticated holds no UPDATE on agent_id at all
    // (move_merchants() is the only way to change an owner), so the attempt
    // is refused outright -- before 20261021120000's is_admin() USING clause
    // would even have filtered it to a silent no-op.
    await expect(
      db.query(`update merchants set agent_id = '${OTHER_AGENT_ID}' where dba = 'Agent Active Co';`),
    ).rejects.toThrow(/permission denied for table merchants/);

    await asPlatform(db);
    const [m] = await rows<MerchantRow>(
      db,
      `select ${LIST_COLUMNS} from merchants where dba = 'Agent Active Co'`,
    );
    expect(m.agent_id).toBe(AGENT_ID);
  });

  it("does not let an agent insert a merchant owned by someone else", async () => {
    await asUser(db, AGENT_ID);

    await expect(
      db.exec(
        `insert into merchants (agent_id, dba, city, state) values ('${OTHER_AGENT_ID}', 'Planted Co', 'Nashville', 'TN');`,
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it("does not let an agent insert a merchant even in their own book", async () => {
    // Merchants are admin-only to create (20261021120000). A rep's merchants
    // come from approve_pre_app(), which is security definer behind is_admin().
    await asUser(db, AGENT_ID);

    await expect(
      db.exec(
        `insert into merchants (agent_id, dba, city, state) values ('${AGENT_ID}', 'My New Co', 'Nashville', 'TN');`,
      ),
    ).rejects.toThrow(/row-level security/i);

    const result = await rows<MerchantRow>(db, listQuery());
    expect(result).toHaveLength(2);
  });

  it("lets an admin insert a merchant into a rep's book", async () => {
    await asUser(db, ADMIN_ID);
    await db.exec(
      `insert into merchants (agent_id, dba, city, state) values ('${AGENT_ID}', 'Admin Made Co', 'Nashville', 'TN');`,
    );

    await asUser(db, AGENT_ID);
    const result = await rows<MerchantRow>(db, listQuery());
    expect(result).toHaveLength(3);
    expect(result.map((m) => m.dba)).toContain("Admin Made Co");
  });

  it("bumps updated_at when a merchant is edited", async () => {
    await asPlatform(db);
    const [before] = await rows<{ updated_at: string; created_at: string }>(
      db,
      `select updated_at, created_at from merchants where dba = 'Agent Active Co'`,
    );

    // status, a column authenticated may still update (20261125160000).
    await asUser(db, ADMIN_ID);
    await db.exec(
      `update merchants set status = 'other' where dba = 'Agent Active Co';`,
    );

    await asPlatform(db);
    const [after] = await rows<{ updated_at: string }>(
      db,
      `select updated_at from merchants where dba = 'Agent Active Co'`,
    );

    // set_updated_at() fires on update. Before the trigger existed, updated_at
    // kept its insert-time default forever, so the detail page's "Last updated"
    // was really showing the creation time.
    expect(new Date(after.updated_at).getTime()).toBeGreaterThan(
      new Date(before.updated_at).getTime(),
    );
  });

  it("does not let the client dictate updated_at", async () => {
    // Two layers now. Since 20261125160000 a client cannot even NAME
    // updated_at in an UPDATE (it is outside authenticated's column grant),
    // an admin's included:
    await asUser(db, ADMIN_ID);
    await expect(
      db.exec(`update merchants set status = 'other', updated_at = '2000-01-01T00:00:00Z'
               where dba = 'Agent Active Co'`),
    ).rejects.toThrow(/permission denied for table merchants/);

    // And the trigger still overwrites whatever is supplied, for the one
    // writer the grant does not stop -- the owner role the definer functions
    // run as -- so a wrong clock cannot backdate a row either.
    await asPlatform(db);
    await db.exec(`
      update merchants
      set status = 'other', updated_at = '2000-01-01T00:00:00Z'
      where dba = 'Agent Active Co';
    `);
    const [after] = await rows<{ updated_at: string; status: string }>(
      db,
      `select updated_at, status from merchants where dba = 'Agent Active Co'`,
    );

    expect(after.status).toBe("other");
    expect(new Date(after.updated_at).getUTCFullYear()).toBeGreaterThan(2000);
  });

  it("does not let an agent update even their own merchant", async () => {
    // Merchants are admin-only to change (20261021120000). Filtered, not
    // refused: the rep's update matches no row.
    await asUser(db, AGENT_ID);

    // A column the grant still covers: filtered by the policy, no row.
    const result = await db.query(
      `update merchants set status = 'inactive' where dba = 'Agent Active Co';`,
    );
    expect(result.affectedRows).toBe(0);
    // A column it does not (20261125160000): refused outright.
    await expect(
      db.query(`update merchants set processor = 'Square' where dba = 'Agent Active Co';`),
    ).rejects.toThrow(/permission denied for table merchants/);

    await asPlatform(db);
    const [{ n }] = await rows<CountRow>(
      db,
      `select count(*)::int as n from merchants where dba = 'Agent Active Co' and processor = 'TSYS' and status = 'active'`,
    );
    expect(n).toBe(1);
  });

  it("lets an admin update a rep's merchant", async () => {
    await asUser(db, ADMIN_ID);

    // Every column the edit form still sends (20261125160000)...
    const result = await db.query(
      `update merchants set dba = 'Agent Active Co', legal_business_name = 'Renamed LLC', mid = 'MID-AGENT-1',
              status = 'other', street = '1 Main St', city = 'Nashville', state = 'TN', zip = '37201',
              date_added = current_date
        where dba = 'Agent Active Co';`,
    );
    expect(result.affectedRows).toBe(1);
    // ...but not the owner or the processor: those go through the audited
    // move_merchants() / set_merchants_processor() (tests/rls/merchant-bulk.test.ts).
    for (const set of [`agent_id = '${OTHER_AGENT_ID}'`, "processor = 'Square'"]) {
      await expect(
        db.query(`update merchants set ${set} where dba = 'Agent Active Co';`),
      ).rejects.toThrow(/permission denied for table merchants/);
    }
  });

  it("does not let an agent delete even their own merchant", async () => {
    await asUser(db, AGENT_ID);

    await db.exec(`delete from merchants where dba = 'Agent Active Co';`);

    await asPlatform(db);
    const [{ n }] = await rows<CountRow>(
      db,
      `select count(*)::int as n from merchants where dba = 'Agent Active Co'`,
    );
    // Deletes are admin-only across the board (§5), and since 20261021120000
    // so is every other merchant write.
    expect(n).toBe(1);
  });

  it("lets an admin delete a merchant", async () => {
    await asUser(db, ADMIN_ID);

    await db.exec(`delete from merchants where dba = 'Agent Active Co';`);

    await asPlatform(db);
    const [{ n }] = await rows<CountRow>(
      db,
      `select count(*)::int as n from merchants where dba = 'Agent Active Co'`,
    );
    expect(n).toBe(0);
  });
});

describe("regression: what the trigger migration changes", () => {
  const BEFORE_TRIGGERS = [
    "20260804201300_initial_schema.sql",
    "20260805103000_add_is_active_agent_and_profile_self_service.sql",
  ];

  it("without the trigger migration, updated_at never advances", async () => {
    const old = await createTestDb(BEFORE_TRIGGERS);
    await resetData(old);

    const [before] = await rows<{ updated_at: string }>(
      old,
      `select updated_at from merchants where dba = 'Agent Active Co'`,
    );

    await asUser(old, AGENT_ID);
    await old.exec(
      `update merchants set processor = 'Square' where dba = 'Agent Active Co';`,
    );

    await asPlatform(old);
    const [after] = await rows<{ updated_at: string }>(
      old,
      `select updated_at from merchants where dba = 'Agent Active Co'`,
    );

    // The bug the trigger fixes: the column keeps its insert-time default, so
    // "last updated" was really "created". Asserted here so the fix above is
    // demonstrably load-bearing rather than assumed.
    expect(after.updated_at).toEqual(before.updated_at);

    await old.close();
  });
});

describe("merchants scoping test is load-bearing", () => {
  it("would catch a fail-open select policy", async () => {
    // Break the policy on a throwaway database and confirm the leak assertion in
    // "returns only the agent's own merchants" actually trips. Without this, that
    // test could be passing for an unrelated reason and we'd never know.
    const broken = await createTestDb();
    await resetData(broken);
    await asPlatform(broken);
    await broken.exec(`
      drop policy "select own or admin" on merchants;
      create policy "select own or admin" on merchants for select using (true);
    `);

    await asUser(broken, AGENT_ID);
    const leaked = await rows<MerchantRow>(broken, listQuery());

    expect(leaked).toHaveLength(4);
    expect(leaked.map((m) => m.agent_id)).toContain(OTHER_AGENT_ID);

    await broken.close();
  });
});

describe("merchants detail lookup", () => {
  it("cannot see another agent's merchant by id", async () => {
    await asPlatform(db);
    const [other] = await rows<{ id: number }>(
      db,
      `select id from merchants where dba = 'Other Active Co'`,
    );

    await asUser(db, AGENT_ID);
    const result = await rows<MerchantRow>(
      db,
      `select ${LIST_COLUMNS} from merchants where id = ${other.id}`,
    );

    // Zero rows, exactly as if the id didn't exist — which is why the detail
    // page 404s both cases instead of distinguishing them.
    expect(result).toHaveLength(0);
  });
});

/**
 * The split constraint added by 20260813162634.
 *
 * pre_apps has enforced agent + company = 100 since 20260806140000 and the
 * wizard derives the company half from the agent half, so an approved merchant
 * was always consistent. A hand-edited one was not — the merchant form takes
 * both numbers as free input, and 60/45 saved without complaint.
 *
 * Declared `not valid`, so these assert the half that is actually enforced:
 * every insert and update from here on. Pre-existing rows are deliberately
 * unchecked, and the last test pins that rather than leaving it to chance.
 */
describe("merchant split must total 100", () => {
  const insertSplit = (agent: string, company: string) => `
    insert into merchants (agent_id, dba, split_agent_pct, split_company_pct, city, state)
    values ('${AGENT_ID}', 'Split Test', ${agent}, ${company}, 'Nashville', 'TN')
  `;

  it("accepts a pair totalling 100", async () => {
    await asUser(db, ADMIN_ID);
    // 45, not the 55 this used: an agent rate above 50 is refused since
    // 20261030160000 (merchants_split_zero_to_fifty).
    await db.exec(insertSplit("45", "55"));

    await asPlatform(db);
    const [m] = await rows<{ a: string; c: string }>(
      db,
      `select split_agent_pct::text as a, split_company_pct::text as c
         from merchants where dba = 'Split Test'`,
    );
    expect([m.a, m.c]).toEqual(["45.00", "55.00"]);
  });

  it("rejects a pair that does not total 100", async () => {
    await asUser(db, ADMIN_ID);
    await expect(db.exec(insertSplit("60", "45"))).rejects.toThrow(
      /merchants_split_totals_100/,
    );
  });

  it("rejects one half on its own, which would read as the other being zero", async () => {
    await asUser(db, ADMIN_ID);
    await expect(db.exec(insertSplit("55", "null"))).rejects.toThrow(
      /merchants_split_totals_100/,
    );
  });

  it("allows both halves null — a split simply not recorded yet (a merchant made before 20261030180000)", async () => {
    // Since 20261030180000 an insert with both halves null takes the owner's
    // profile rate (tests/rls/merchant-default-rate.test.ts), so the null pair
    // is now only the shape of an older row. The CHECKs still admit it: the
    // insert below runs with triggers off, as such a row was written, and
    // CHECK constraints are not triggers -- they still apply.
    await asPlatform(db);
    await db.exec(`set session_replication_role = replica`);
    try {
      await db.exec(insertSplit("null", "null"));
    } finally {
      await db.exec(`set session_replication_role = origin`);
    }
    const [m] = await rows<{ a: string | null }>(
      db,
      `select split_agent_pct::text as a from merchants where dba = 'Split Test'`,
    );
    expect(m.a).toBeNull();
  });

  it("catches an UPDATE that breaks the total, not just an INSERT", async () => {
    // The form path that produced the 105% row in the first place.
    await asPlatform(db);
    const [m] = await rows<{ id: number }>(
      db,
      `select id from merchants where dba = 'Agent Active Co'`,
    );

    // Seeded 50/50, so raising the agent half alone takes it to 90. NOT VALID
    // skips the initial scan but still binds every later write, including
    // writes to rows that predate the constraint — which is the whole point.
    //
    // Since 20261030160000 a direct split UPDATE is refused before any CHECK
    // runs (guard_merchant_split_and_owner; set_merchant_split is the only
    // write path), so this runs under the flag that function sets, to reach
    // the constraint this test is about. The guard is pinned in
    // tests/rls/commit-residual-import-v3.test.ts.
    //
    // As the owner role since 20261125160000: authenticated holds no UPDATE on
    // the split columns at all, so a client write is refused before the guard
    // or the CHECK. The owner is the role set_merchant_split() writes as, and
    // a CHECK binds it like anyone.
    await asPlatform(db);
    await expect(
      db.exec(`select set_config('tapswipe.merchant_split_write', 'on', false);
               update merchants set split_agent_pct = 40 where id = ${m.id}`),
    ).rejects.toThrow(/merchants_split_totals_100/);
    await db.exec(`select set_config('tapswipe.merchant_split_write', '', false)`);
  });

  it("is NOT VALID, so rows written before it are left alone", async () => {
    // The reason the migration does not normalise: nothing there can tell a
    // typo from a deal someone struck. Pinned so a later `validate constraint`
    // is a deliberate decision rather than an accident.
    await asPlatform(db);
    const [c] = await rows<{ convalidated: boolean }>(
      db,
      `select convalidated from pg_constraint
        where conname = 'merchants_split_totals_100'`,
    );
    expect(c.convalidated).toBe(false);
  });
});
