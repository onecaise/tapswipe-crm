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
 * The dashboard's lead board (phase 3a of docs/design/merchants-and-dashboard.md,
 * §3.3-3.4): lead_board_counts() (20261125170000) and the client UPDATE every
 * move except Lost uses. move_lead_to_lost() has its own file.
 *
 * Every call as `authenticated` through asUser(). The seed gives AGENT_ID three
 * leads and OTHER_AGENT_ID one, all 'new'.
 */

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
});

beforeEach(async () => {
  await resetData(db);
  await asPlatform(db);
  // One of each shape: a contacted lead, a lost one with its reason, and a
  // pre-vocabulary status the NOT VALID check never looked at.
  await db.exec(`
    update leads set status = 'contacted' where dba = 'Agent Lead A';
    update leads set status = 'lost', lost_reason = 'Went with Square' where dba = 'Agent Lead B';
    do $$
    declare d text;
    begin
      -- As a pre-vocabulary row got there: without the CHECK, which is then
      -- put back exactly as it was (NOT VALID, so the old row stays).
      select pg_get_constraintdef(oid) into d from pg_constraint where conname = 'leads_status_vocabulary';
      alter table leads drop constraint leads_status_vocabulary;
      update leads set status = 'Hot!!' where dba = 'Other Agent Lead';
      execute 'alter table leads add constraint leads_status_vocabulary ' || d;
    end $$;
    delete from audit_log;`);
});

afterAll(async () => {
  await db?.close();
});

type Count = { status: string; n: number };

async function counts(who: string | null, agent: string | null = null): Promise<Count[]> {
  await asUser(db, who);
  try {
    return await rows<Count>(
      db,
      `select status, n::int as n from lead_board_counts(${agent === null ? "null" : `'${agent}'`}) order by status`,
    );
  } finally {
    await asPlatform(db);
  }
}

describe("lead_board_counts", () => {
  it("is security invoker with search_path pinned, and no EXECUTE for anon or PUBLIC", async () => {
    await asPlatform(db);
    const [fn] = await rows<{ prosecdef: boolean; proconfig: string[]; anon: boolean; authn: boolean; acl: string }>(
      db,
      `select prosecdef, proconfig,
              has_function_privilege('anon', oid, 'execute') as anon,
              has_function_privilege('authenticated', oid, 'execute') as authn,
              proacl::text as acl
         from pg_proc where oid = 'public.lead_board_counts(uuid)'::regprocedure`,
    );
    expect(fn.prosecdef).toBe(false);
    expect(fn.proconfig).toContain("search_path=public, pg_temp");
    expect(fn).toMatchObject({ anon: false, authn: true });
    expect(fn.acl).not.toMatch(/(^|[{,])=X/);
  });

  it("counts a rep's own leads only", async () => {
    expect(await counts(AGENT_ID)).toEqual([
      { status: "contacted", n: 1 },
      { status: "lost", n: 1 },
      { status: "new", n: 1 },
    ]);
  });

  it("gives a rep zeros, not another rep's numbers, when they name that rep", async () => {
    expect(await counts(AGENT_ID, OTHER_AGENT_ID)).toEqual([]);
  });

  it("counts the company for an admin, folding stray statuses into needs_review, and narrows to one rep", async () => {
    expect(await counts(ADMIN_ID)).toEqual([
      { status: "contacted", n: 1 },
      { status: "lost", n: 1 },
      { status: "needs_review", n: 1 },
      { status: "new", n: 1 },
    ]);
    expect(await counts(ADMIN_ID, OTHER_AGENT_ID)).toEqual([{ status: "needs_review", n: 1 }]);
  });

  it("gives a deactivated rep nothing", async () => {
    await asPlatform(db);
    await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
    expect(await counts(AGENT_ID)).toEqual([]);
  });

  it("goes red as security definer: a rep would count every lead", async () => {
    const broken = await createTestDb();
    try {
      await resetData(broken);
      await asPlatform(broken);
      await broken.exec(`alter function lead_board_counts(uuid) security definer`);
      await asUser(broken, AGENT_ID);
      const [{ n }] = await rows<{ n: number }>(broken, `select sum(n)::int as n from lead_board_counts(null)`);
      expect(n).toBe(4); // the rep's 3 and the other rep's 1: the leak this test exists to catch
    } finally {
      await broken.close();
    }
  });
});

describe("a board move (the client UPDATE)", () => {
  const move = async (who: string, dba: string, from: string, to: string) => {
    await asUser(db, who);
    try {
      const result = await db.query(
        `update leads set status = '${to}', lost_reason = null where dba = '${dba}' and status = '${from}'`,
      );
      return result.affectedRows ?? 0;
    } finally {
      await asPlatform(db);
    }
  };

  it("moves a rep's own lead when its stage is still the one the board showed", async () => {
    expect(await move(AGENT_ID, "Agent Lead A", "contacted", "qualified")).toBe(1);
  });

  it("touches nothing with a stale 'from' -- the board then refreshes", async () => {
    expect(await move(AGENT_ID, "Agent Lead A", "new", "qualified")).toBe(0);
    const [lead] = await rows<{ status: string }>(db, `select status from leads where dba = 'Agent Lead A'`);
    expect(lead.status).toBe("contacted");
  });

  it("cannot move another rep's lead", async () => {
    expect(await move(AGENT_ID, "Other Agent Lead", "Hot!!", "qualified")).toBe(0);
  });

  it("still refuses an unknown stage and Lost without a reason", async () => {
    await asUser(db, AGENT_ID);
    await expect(
      db.query(`update leads set status = 'won' where dba = 'Agent Lead A'`),
    ).rejects.toThrow(/leads_status_vocabulary/);
    await expect(
      db.query(`update leads set status = 'lost', lost_reason = null where dba = 'Agent Lead A'`),
    ).rejects.toThrow(/leads_lost_reason_required/);
    await asPlatform(db);
  });
});
