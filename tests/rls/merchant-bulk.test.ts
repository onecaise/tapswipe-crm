import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_ID,
  AGENT_ID,
  OTHER_AGENT_ID,
  asPlatform,
  asUser,
  commitV3,
  createTestDb,
  freeBatchMonth,
  insertBatch,
  resetData,
  rows,
  seedPartner,
  stageForCommit,
  type TestDb,
} from "../helpers/db";

/**
 * The merchants list's admin bulk actions (phases 1b and 1c of
 * docs/design/merchants-and-dashboard.md, §1.5): set_merchants_status()
 * (20261125130000), move_merchants() (20261125140000) and
 * set_merchants_processor() (20261125150000).
 *
 * All three are security definer, so every guard in them is hand-written and
 * a deleted guard fails open silently: one test per guard. Every call is made
 * as `authenticated` through asUser(), never as the owner. The seed gives
 * AGENT_ID merchants 1 (MID-AGENT-1, TSYS) and 2 (MID-AGENT-2, Square), and
 * OTHER_AGENT_ID merchants 3 (MID-OTHER-1, TSYS) and 4 (MID-OTHER-2,
 * PayBright), each at rate 50.
 */

type DbError = { code?: string; message: string; detail?: string };
type Entry = {
  merchant_id: number;
  dba: string | null;
  mid: string | null;
  from: string | null;
  from_name?: string | null;
  to: string | null;
  to_name?: string | null;
  outcome: "changes" | "unchanged" | "refused";
  code: string | null;
  message: string | null;
  awaiting_commit: boolean;
};
type Result = {
  applied: boolean;
  to: string | null;
  to_name?: string | null;
  changes: number;
  unchanged: number;
  refused: number;
  entries: Entry[];
  awaiting: { batch_id: number; processor: string; period: string }[];
};

const REASON = "Rep left; book handed over.";
const NEW_REP = "44444444-4444-4444-4444-444444444444";
const MISSING_REP = "55555555-5555-5555-5555-555555555555";

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

beforeEach(async () => {
  await resetData(db);
  await asPlatform(db);
  // payout_period_closures has no profiles FK, so resetData leaves it.
  await db.exec(`
    truncate payout_period_closures;
    insert into auth.users (id, email) values ('${NEW_REP}', 'new@tapswipe.test');
    insert into profiles (id, full_name, role, is_active, email)
    values ('${NEW_REP}', 'New Rep', 'agent', true, 'new@tapswipe.test');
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

async function call<T>(who: string, sql: string): Promise<T> {
  await asUser(db, who);
  try {
    const [row] = await rows<{ r: T }>(db, sql);
    return row.r;
  } finally {
    await asPlatform(db);
  }
}

const ids = (list: number[]) => `array[${list.join(", ")}]::int[]`;
const text = (value: string | null) => (value === null ? "null" : `'${value.replace(/'/g, "''")}'`);
const jsonb = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;

const moveSql = (list: number[], to: string, reason = REASON, expected: unknown = null, apply = false) =>
  `select move_merchants(${ids(list)}, '${to}', ${text(reason)}, ${expected === null ? "null" : jsonb(expected)}, ${apply}) as r`;

const processorSql = (list: number[], code: string | null, reason = REASON, expected: unknown = null, apply = false) =>
  `select set_merchants_processor(${ids(list)}, ${text(code)}, ${text(reason)}, ${expected === null ? "null" : jsonb(expected)}, ${apply}) as r`;

/** The preview's `expected` map: {id: from}. */
const expectedOf = (result: Result) =>
  Object.fromEntries(result.entries.map((e) => [String(e.merchant_id), e.from]));

async function merchants(): Promise<{ id: number; agent_id: string; processor: string | null; status: string }[]> {
  await asPlatform(db);
  return rows(db, `select id, agent_id, processor, status from merchants order by id`);
}

async function audits(action?: string): Promise<{ actor_id: string | null; action: string; table_name: string; row_id: string; detail: string | null }[]> {
  await asPlatform(db);
  return rows(
    db,
    `select actor_id, action, table_name, row_id, detail from audit_log
      ${action ? `where action = '${action}'` : ""} order by id`,
  );
}

async function plantOverride(merchantId: number, funded: "owner" | "company", recipient = OTHER_AGENT_ID) {
  await asPlatform(db);
  await db.exec(`
    insert into merchant_overrides (merchant_id, recipient_id, override_pct, effective_from, funded_by)
    values (${merchantId}, '${recipient}', 5, '2026-01-01', '${funded}')`);
}

async function plantShare(merchantId: number) {
  await asPlatform(db);
  await db.exec(`
    insert into merchant_rep_shares (merchant_id, primary_agent_id, secondary_agent_id,
                                     primary_rep_pct, secondary_rep_pct, effective_from)
    values (${merchantId}, '${AGENT_ID}', '${OTHER_AGENT_ID}', 40, 10, '2026-01-01')`);
}

describe("the three functions' privileges", () => {
  const SIGNATURES = [
    "public.set_merchants_status(int[], text)",
    "public.move_merchants(int[], uuid, text, jsonb, boolean)",
    "public.set_merchants_processor(int[], text, text, jsonb, boolean)",
  ];

  it("are security definer with search_path pinned", async () => {
    await asPlatform(db);
    for (const signature of SIGNATURES) {
      const [fn] = await rows<{ prosecdef: boolean; proconfig: string[] | null }>(
        db,
        `select prosecdef, proconfig from pg_proc where oid = '${signature}'::regprocedure`,
      );
      expect(fn.prosecdef, signature).toBe(true);
      expect(fn.proconfig, signature).toContain("search_path=public, pg_temp");
    }
  });

  it("are executable by authenticated and service_role, never anon or PUBLIC", async () => {
    await asPlatform(db);
    for (const signature of SIGNATURES) {
      const [p] = await rows<{ anon: boolean; authn: boolean; service: boolean; acl: string }>(
        db,
        `select has_function_privilege('anon', '${signature}', 'execute') as anon,
                has_function_privilege('authenticated', '${signature}', 'execute') as authn,
                has_function_privilege('service_role', '${signature}', 'execute') as service,
                (select proacl::text from pg_proc where oid = '${signature}'::regprocedure) as acl`,
      );
      expect(p, signature).toMatchObject({ anon: false, authn: true, service: true });
      // No "=X/" entry: PUBLIC holds nothing.
      expect(p.acl, signature).not.toMatch(/(^|[{,])=X/);
    }
  });

  it("refuse a rep (PT403) and change nothing, own merchants included", async () => {
    const before = await merchants();
    const calls = [
      `select set_merchants_status(${ids([1, 3])}, 'inactive')`,
      moveSql([1, 3], AGENT_ID),
      moveSql([3], AGENT_ID, REASON, { "3": OTHER_AGENT_ID }, true),
      processorSql([1, 3], "Square"),
      processorSql([1], "Square", REASON, { "1": "TSYS" }, true),
    ];
    for (const sql of calls) {
      for (const who of [AGENT_ID, OTHER_AGENT_ID]) {
        const error = await attempt(who, sql);
        expect(error?.code, `${who}: ${sql}`).toBe("PT403");
      }
    }
    expect(await merchants()).toEqual(before);
    expect(await audits()).toEqual([]);
  });

  it("refuse a caller with no session (PT403)", async () => {
    // anon has no EXECUTE at all; as authenticated without a uid, is_admin() is false.
    const error = await attempt(null, `select set_merchants_status(${ids([1])}, 'inactive')`);
    expect(error?.code).toBe("PT403");
  });

  it("refuse a deactivated admin (PT403)", async () => {
    await asPlatform(db);
    await db.exec(`update profiles set is_active = false where id = '${ADMIN_ID}'`);
    expect((await attempt(ADMIN_ID, moveSql([1], NEW_REP)))?.code).toBe("PT403");
    expect((await attempt(ADMIN_ID, `select set_merchants_status(${ids([1])}, 'other')`))?.code).toBe("PT403");
  });
});

describe("argument rules (22023, nothing written)", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it("refuses no ids, 201 ids, a duplicate and a null id", async () => {
    for (const list of ["array[]::int[]", ids(many(201)), ids([1, 1]), "array[1, null]::int[]", "null"]) {
      for (const sql of [
        `select set_merchants_status(${list}, 'inactive')`,
        `select move_merchants(${list}, '${NEW_REP}', '${REASON}')`,
        `select set_merchants_processor(${list}, 'Square', '${REASON}')`,
      ]) {
        expect((await attempt(ADMIN_ID, sql))?.code, sql.slice(0, 80)).toBe("22023");
      }
    }
    expect(await audits()).toEqual([]);
  });

  it("accepts exactly 200 ids", async () => {
    // Ids that name no merchant change nothing; the limit is what is under test.
    const result = await call<number>(ADMIN_ID, `select set_merchants_status(${ids(many(200))}, 'inactive') as r`);
    expect(result).toBe(3); // merchants 1, 3 (active) and 4 (other) were not inactive
  });

  it("refuses a reason under 10 or over 500 characters, after trimming", async () => {
    for (const reason of ["", "   short   ", "x".repeat(501), null]) {
      expect((await attempt(ADMIN_ID, moveSql([1], NEW_REP, reason as string)))?.code).toBe("22023");
      expect((await attempt(ADMIN_ID, processorSql([1], "Square", reason as string)))?.code).toBe("22023");
    }
    expect(await attempt(ADMIN_ID, moveSql([1], NEW_REP, "x".repeat(500)))).toBeNull();
  });

  it("refuses an apply with no preview map, and a move with no target", async () => {
    expect((await attempt(ADMIN_ID, moveSql([1], NEW_REP, REASON, null, true)))?.code).toBe("22023");
    expect((await attempt(ADMIN_ID, processorSql([1], "Square", REASON, null, true)))?.code).toBe("22023");
    expect((await attempt(ADMIN_ID, `select move_merchants(${ids([1])}, null, '${REASON}')`))?.code).toBe("22023");
    expect(await merchants()).toEqual(await merchants());
    expect(await audits()).toEqual([]);
  });

  it("refuses a status outside the vocabulary", async () => {
    for (const status of ["closed", "", "ACTIVE"]) {
      expect((await attempt(ADMIN_ID, `select set_merchants_status(${ids([1])}, '${status}')`))?.code).toBe("22023");
    }
    expect((await attempt(ADMIN_ID, `select set_merchants_status(${ids([1])}, null)`))?.code).toBe("22023");
  });
});

describe("set_merchants_status", () => {
  it("changes every merchant not already at the status, one audit row each, and returns the count", async () => {
    const changed = await call<number>(ADMIN_ID, `select set_merchants_status(${ids([1, 2, 3, 4])}, 'inactive') as r`);
    expect(changed).toBe(3);
    expect((await merchants()).map((m) => m.status)).toEqual(["inactive", "inactive", "inactive", "inactive"]);

    const rows = await audits("set_merchant_status");
    expect(rows).toEqual([
      { actor_id: ADMIN_ID, action: "set_merchant_status", table_name: "merchants", row_id: "1", detail: "active -> inactive" },
      { actor_id: ADMIN_ID, action: "set_merchant_status", table_name: "merchants", row_id: "3", detail: "active -> inactive" },
      { actor_id: ADMIN_ID, action: "set_merchant_status", table_name: "merchants", row_id: "4", detail: "other -> inactive" },
    ].sort((a, b) => Number(a.row_id) - Number(b.row_id)));
  });

  it("writes nothing when every merchant is already at the status", async () => {
    expect(await call<number>(ADMIN_ID, `select set_merchants_status(${ids([2])}, 'inactive') as r`)).toBe(0);
    expect(await audits()).toEqual([]);
  });

  it("fails closed: no audit row, no status change", async () => {
    // A trigger that refuses this function's audit rows stands in for an
    // audit write that cannot happen.
    await asPlatform(db);
    await db.exec(`
      create function refuse_status_audit() returns trigger language plpgsql as $$
      begin
        if new.action = 'set_merchant_status' then raise exception 'audit down'; end if;
        return new;
      end $$;
      create trigger refuse_status_audit before insert on audit_log
        for each row execute function refuse_status_audit();`);
    try {
      const error = await attempt(ADMIN_ID, `select set_merchants_status(${ids([1, 3])}, 'other')`);
      expect(error?.message).toContain("audit down");
      expect((await merchants()).map((m) => m.status)).toEqual(["active", "inactive", "active", "other"]);
    } finally {
      await asPlatform(db);
      await db.exec(`drop trigger refuse_status_audit on audit_log; drop function refuse_status_audit();`);
    }
  });
});

describe("move_merchants: preview", () => {
  it("decides every merchant and writes nothing", async () => {
    await plantOverride(3, "company", AGENT_ID);
    const before = await merchants();
    const result = await call<Result>(ADMIN_ID, moveSql([1, 2, 3], NEW_REP));

    expect(result).toMatchObject({ applied: false, to: NEW_REP, to_name: "New Rep", changes: 2, unchanged: 0, refused: 1 });
    expect(result.entries.map((e) => [e.merchant_id, e.outcome, e.code, e.from, e.from_name])).toEqual([
      [1, "changes", null, AGENT_ID, "Agent User"],
      [2, "changes", null, AGENT_ID, "Agent User"],
      [3, "refused", "live_override", OTHER_AGENT_ID, "Other Agent"],
    ]);
    expect(result.entries[2].message).toBe("This merchant has an override. End it before moving the merchant.");
    expect(await merchants()).toEqual(before);
    expect(await audits()).toEqual([]);
  });

  it("names every refusal: not found, live share, owner- and company-funded overrides, already there", async () => {
    await plantShare(1);
    await plantOverride(2, "owner", OTHER_AGENT_ID);
    await plantOverride(4, "company", AGENT_ID);
    const result = await call<Result>(ADMIN_ID, moveSql([1, 2, 3, 4, 999], OTHER_AGENT_ID));
    expect(result.entries.map((e) => [e.merchant_id, e.outcome, e.code])).toEqual([
      [1, "refused", "live_share"],
      [2, "refused", "live_override"],
      [3, "unchanged", null],
      [4, "unchanged", null],
      [999, "refused", "not_found"],
    ]);
    expect(result).toMatchObject({ changes: 0, unchanged: 2, refused: 3 });
  });

  it("refuses an inactive or missing target for every merchant that would move", async () => {
    await asPlatform(db);
    await db.exec(`update profiles set is_active = false where id = '${NEW_REP}'`);
    const inactive = await call<Result>(ADMIN_ID, moveSql([1, 3], NEW_REP));
    expect(inactive.entries.map((e) => e.code)).toEqual(["target_inactive", "target_inactive"]);
    expect(inactive.entries[0].message).toBe("New Rep is deactivated. Choose an active rep.");

    const missing = await call<Result>(ADMIN_ID, moveSql([1], MISSING_REP));
    expect(missing.entries.map((e) => e.code)).toEqual(["target_not_found"]);
  });

  it("flags a merchant on a residual batch still in review", async () => {
    await asPlatform(db);
    const batch = await insertBatch(db);
    await stageForCommit(db, batch, [{ mid: "MID-AGENT-1" }]);
    const result = await call<Result>(ADMIN_ID, moveSql([1, 2], NEW_REP));
    expect(result.entries.map((e) => [e.merchant_id, e.awaiting_commit])).toEqual([[1, true], [2, false]]);
    expect(result.awaiting.map((a) => a.batch_id)).toEqual([batch]);
    expect(result.awaiting[0].processor).toBe("TSYS");
  });
});

describe("move_merchants: apply", () => {
  it("moves the previewed merchants, one audit row each with the reason", async () => {
    const preview = await call<Result>(ADMIN_ID, moveSql([1, 2, 3], NEW_REP));
    const applied = await call<Result>(ADMIN_ID, moveSql([1, 2, 3], NEW_REP, REASON, expectedOf(preview), true));
    expect(applied).toMatchObject({ applied: true, changes: 3, refused: 0 });
    expect((await merchants()).map((m) => [m.id, m.agent_id])).toEqual([
      [1, NEW_REP], [2, NEW_REP], [3, NEW_REP], [4, OTHER_AGENT_ID],
    ]);

    const moves = await audits("move_merchant");
    expect(moves.map((a) => [a.row_id, a.actor_id, a.table_name, a.detail])).toEqual([
      ["1", ADMIN_ID, "merchants", `Agent User -> New Rep; reason: ${REASON}`],
      ["2", ADMIN_ID, "merchants", `Agent User -> New Rep; reason: ${REASON}`],
      ["3", ADMIN_ID, "merchants", `Other Agent -> New Rep; reason: ${REASON}`],
    ]);
    // The coarser reassignment rows fire too (the documented duplication).
    expect((await audits("record_reassigned")).map((a) => a.row_id)).toEqual(["1", "2", "3"]);
  });

  it("is all or nothing: one refused merchant moves none and writes no audit row", async () => {
    const preview = await call<Result>(ADMIN_ID, moveSql([1, 3], NEW_REP));
    await plantOverride(3, "company", AGENT_ID); // appears between preview and apply
    const before = await merchants();

    const error = await attempt(ADMIN_ID, moveSql([1, 3], NEW_REP, REASON, expectedOf(preview), true));
    expect(error?.code).toBe("PT409");
    expect(error?.message).toContain("1 of these merchants cannot be moved");
    expect(JSON.parse(error!.detail!)).toEqual([
      { merchant_id: 3, code: "live_override", message: "This merchant has an override. End it before moving the merchant." },
    ]);
    expect(await merchants()).toEqual(before);
    expect(await audits()).toEqual([]);
  });

  it("refuses a merchant whose owner changed since the preview", async () => {
    const preview = await call<Result>(ADMIN_ID, moveSql([1, 2], NEW_REP));
    await asPlatform(db);
    await db.exec(`update merchants set agent_id = '${OTHER_AGENT_ID}' where id = 2`);
    await db.exec(`delete from audit_log`);

    const error = await attempt(ADMIN_ID, moveSql([1, 2], NEW_REP, REASON, expectedOf(preview), true));
    expect(error?.code).toBe("PT409");
    expect(JSON.parse(error!.detail!)).toEqual([
      expect.objectContaining({ merchant_id: 2, code: "changed_since_preview" }),
    ]);
    expect((await merchants()).find((m) => m.id === 1)?.agent_id).toBe(AGENT_ID);
    expect(await audits()).toEqual([]);
  });

  it("refuses an id the preview map does not hold", async () => {
    const error = await attempt(ADMIN_ID, moveSql([1, 3], NEW_REP, REASON, { "1": AGENT_ID }, true));
    expect(error?.code).toBe("PT409");
    expect(JSON.parse(error!.detail!)).toEqual([expect.objectContaining({ merchant_id: 3, code: "changed_since_preview" })]);
  });

  it("skips a merchant already in the target's book, writing nothing for it", async () => {
    const preview = await call<Result>(ADMIN_ID, moveSql([1, 3], OTHER_AGENT_ID));
    const applied = await call<Result>(ADMIN_ID, moveSql([1, 3], OTHER_AGENT_ID, REASON, expectedOf(preview), true));
    expect(applied).toMatchObject({ changes: 1, unchanged: 1 });
    expect((await audits("move_merchant")).map((a) => a.row_id)).toEqual(["1"]);
  });

  it("never touches a paid month: its ledger lines keep their payee, and a replace of it is still refused", async () => {
    await asPlatform(db);
    const [{ m: period }] = await rows<{ m: string }>(db, `select ${freeBatchMonth("TSYS")}::text as m`);
    const batch = await insertBatch(db, { extra: { processor: "'TSYS'", period: `'${period}'` } });
    await stageForCommit(db, batch, [{ mid: "MID-AGENT-1", residual: "100.00" }]);
    await commitV3(db, batch);
    const label = new Date(`${period}T00:00:00Z`).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
    expect(await attempt(ADMIN_ID, `select close_payout_period('${period}', 'TSYS', 'TSYS ${label}')`)).toBeNull();

    await asPlatform(db);
    const ledger = () => rows<{ agent_id: string; rep_payout: string }>(
      db, `select agent_id, rep_payout::text from rep_payout_rows where batch_id = ${batch} order by id`);
    const before = await ledger();
    expect(before.every((l) => l.agent_id === AGENT_ID)).toBe(true);

    const preview = await call<Result>(ADMIN_ID, moveSql([1], NEW_REP));
    await call<Result>(ADMIN_ID, moveSql([1], NEW_REP, REASON, expectedOf(preview), true));
    await asPlatform(db);
    expect(await ledger()).toEqual(before);

    // Paying the paid month again to the new owner would need a replace, which is refused.
    const replacing = await insertBatch(db, { extra: { processor: "'TSYS'", period: `'${period}'`, replaces_batch_id: String(batch) } });
    await stageForCommit(db, replacing, [{ mid: "MID-AGENT-1", residual: "100.00" }]);
    const error = await attempt(ADMIN_ID, `select commit_residual_import_v3(${replacing}, '{}'::text[])`);
    expect(error).not.toBeNull();
    await asPlatform(db);
    expect(await ledger()).toEqual(before);
  });
});

describe("move_merchants and partner logins (20261217163453)", () => {
  // Not PARTNER_ID: that id is this file's MISSING_REP.
  const PARTNER = "5a5a5a5a-0000-4000-8000-000000000001";

  it("refuses a live partner login as the new owner, in the preview and in the apply", async () => {
    await seedPartner(db, AGENT_ID, PARTNER);
    const before = await merchants();

    const preview = await attempt(ADMIN_ID, moveSql([3], PARTNER));
    expect(preview?.code).toBe("PT409");
    expect(preview?.message).toMatch(/That user is a partner login, so they cannot own merchants/);

    const apply = await attempt(ADMIN_ID, moveSql([3], PARTNER, REASON, { "3": OTHER_AGENT_ID }, true));
    expect(apply?.code).toBe("PT409");
    expect(apply?.message).toMatch(/That user is a partner login/);

    expect(await merchants()).toEqual(before);
    expect(await audits("move_merchant")).toEqual([]);
  });
});

describe("set_merchants_processor", () => {
  it("previews without writing, then applies with one audit row per change", async () => {
    const preview = await call<Result>(ADMIN_ID, processorSql([1, 2, 3], "Square"));
    expect(preview.entries.map((e) => [e.merchant_id, e.from, e.to, e.outcome])).toEqual([
      [1, "TSYS", "Square", "changes"],
      [2, "Square", "Square", "unchanged"],
      [3, "TSYS", "Square", "changes"],
    ]);
    expect(await audits()).toEqual([]);

    const applied = await call<Result>(ADMIN_ID, processorSql([1, 2, 3], "Square", REASON, expectedOf(preview), true));
    expect(applied).toMatchObject({ applied: true, changes: 2, unchanged: 1 });
    expect((await merchants()).map((m) => m.processor)).toEqual(["Square", "Square", "Square", "PayBright"]);
    expect((await audits("set_merchant_processor")).map((a) => [a.row_id, a.detail])).toEqual([
      ["1", `TSYS -> Square; reason: ${REASON}`],
      ["3", `TSYS -> Square; reason: ${REASON}`],
    ]);
  });

  it("allows Not set (null)", async () => {
    const preview = await call<Result>(ADMIN_ID, processorSql([1], null));
    await call<Result>(ADMIN_ID, processorSql([1], null, REASON, expectedOf(preview), true));
    expect((await merchants())[0].processor).toBeNull();
    expect((await audits("set_merchant_processor"))[0].detail).toBe(`TSYS -> not set; reason: ${REASON}`);

    // And back, where the preview map holds a JSON null.
    const back = await call<Result>(ADMIN_ID, processorSql([1], "TSYS"));
    expect(expectedOf(back)).toEqual({ "1": null });
    await call<Result>(ADMIN_ID, processorSql([1], "TSYS", REASON, expectedOf(back), true));
    expect((await merchants())[0].processor).toBe("TSYS");
  });

  it("refuses an unknown processor, and the apply writes nothing", async () => {
    const preview = await call<Result>(ADMIN_ID, processorSql([1, 3], "Not A Processor"));
    expect(preview.entries.map((e) => e.code)).toEqual(["unknown_processor", "unknown_processor"]);
    const error = await attempt(ADMIN_ID, processorSql([1, 3], "Not A Processor", REASON, expectedOf(preview), true));
    expect(error?.code).toBe("PT409");
    expect((await merchants()).map((m) => m.processor)).toEqual(["TSYS", "Square", "TSYS", "PayBright"]);
    expect(await audits()).toEqual([]);
  });

  it("refuses a processor changed since the preview", async () => {
    const preview = await call<Result>(ADMIN_ID, processorSql([1], "Square"));
    await asPlatform(db);
    await db.exec(`update merchants set processor = 'PayBright' where id = 1; delete from audit_log;`);
    const error = await attempt(ADMIN_ID, processorSql([1], "Square", REASON, expectedOf(preview), true));
    expect(error?.code).toBe("PT409");
    expect((await merchants())[0].processor).toBe("PayBright");
  });

  it("flags a merchant on a review batch", async () => {
    await asPlatform(db);
    const batch = await insertBatch(db);
    await stageForCommit(db, batch, [{ mid: "MID-OTHER-1" }]);
    const result = await call<Result>(ADMIN_ID, processorSql([1, 3], "Square"));
    expect(result.entries.map((e) => e.awaiting_commit)).toEqual([false, true]);
    expect(result.awaiting.map((a) => a.batch_id)).toEqual([batch]);
  });
});

describe("merchant_list's export columns", () => {
  it("are still read through the caller's own policies", async () => {
    await asPlatform(db);
    await db.exec(`
      update profiles set agent_number = '4471' where id = '${AGENT_ID}';
      update profiles set agent_number = '9902' where id = '${OTHER_AGENT_ID}';
      update merchants set street = '1 Main St', zip = '37201' where id in (1, 3);`);

    await asUser(db, AGENT_ID);
    const mine = await rows<{ id: number; agent_code: string | null; street: string | null; split_company_pct: string }>(
      db, `select id, agent_code, street, split_company_pct::text from merchant_list order by id`);
    expect(mine).toEqual([
      { id: 1, agent_code: "4471", street: "1 Main St", split_company_pct: "50.00" },
      { id: 2, agent_code: "4471", street: null, split_company_pct: "50.00" },
    ]);

    await asUser(db, ADMIN_ID);
    const all = await rows<{ id: number; agent_code: string | null; zip: string | null }>(
      db, `select id, agent_code, zip from merchant_list order by id`);
    expect(all.map((r) => r.agent_code)).toEqual(["4471", "4471", "9902", "9902"]);
    expect(all.find((r) => r.id === 3)?.zip).toBe("37201");
    await asPlatform(db);
  });

  it("keep the view security_invoker after the replace", async () => {
    await asPlatform(db);
    const [view] = await rows<{ reloptions: string[] }>(
      db, `select reloptions from pg_class where oid = 'public.merchant_list'::regclass`);
    expect(view.reloptions).toContain("security_invoker=true");
  });
});
