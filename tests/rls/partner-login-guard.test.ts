/**
 * Partner login, step 2 (20261218150714): THE GUARD.
 *
 * Built from the schema the migrations actually produce (pg_policies and
 * pg_proc after every migration), not from the spec text, so a future
 * migration cannot quietly undo the switch. It fails when:
 *
 *   1. a policy in public compares auth.uid() with anything outside the
 *      allow-list below. Owner columns (agent_id, or any column that
 *      references profiles(id) and means the owner) are compared with
 *      (select acting_agent_id()); auth.uid() is the PERSON, and the only
 *      policies where the person is the point are:
 *        - support_ticket_replies "insert via parent ticket": author_id
 *        - bug_reports "insert own" and "select own or admin": agent_id (a
 *          bug report is personal; a partner files their own)
 *        - profiles "read own profile or admin reads all": id
 *   2. a policy other than agent_delegates' own reads agent_delegates (the
 *      rule lives in acting_agent_id() alone);
 *   3. a policy or a function body wraps acting_agent_id in coalesce(...),
 *      the one way to turn "no book" (null) back into "your own book";
 *   4. a policy calls acting_agent_id() bare instead of (select ...), which
 *      would run it once per row (docs/claude/perf-audit.md §6).
 *
 * Proven by reverting one policy in a scratch migration: see the report in
 * docs/claude/partner-login-progress.md.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, rows, type TestDb } from "../helpers/db";

type Policy = { tablename: string; policyname: string; qual: string | null; with_check: string | null };

/** table -> policy -> the columns it may compare with auth.uid(). Exactly these. */
const AUTH_UID_ALLOWED: Record<string, Record<string, string[]>> = {
  support_ticket_replies: { "insert via parent ticket": ["author_id"] },
  bug_reports: { "insert own": ["agent_id"], "select own or admin": ["agent_id"] },
  profiles: { "read own profile or admin reads all": ["id"] },
};

let db: TestDb;
let policies: Policy[];

beforeAll(async () => {
  db = await createTestDb();
  policies = await rows<Policy>(
    db,
    `select tablename, policyname, qual, with_check from pg_policies
      where schemaname = 'public' order by tablename, policyname`,
  );
});

afterAll(async () => {
  await db.close();
});

const text = (p: Policy) => `${p.qual ?? ""} ${p.with_check ?? ""}`;

/** Every auth.uid() in an expression, with the column it is compared with ("?" if none). */
function authUidUses(expr: string): string[] {
  const out: string[] = [];
  const re = /auth\.uid\(\)/g;
  for (const m of expr.matchAll(re)) {
    const before = expr.slice(0, m.index);
    const after = expr.slice(m.index! + m[0].length);
    const left = /(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)\s*=\s*\(?\s*$/i.exec(before);
    const right = /^\s*\)?\s*=\s*(?:([a-z_][a-z0-9_]*)\.)?([a-z_][a-z0-9_]*)/i.exec(after);
    out.push(left?.[2] ?? right?.[2] ?? "?");
  }
  return out;
}

/** The text inside every coalesce( ... ), parentheses matched. */
function coalesceBodies(src: string): string[] {
  const out: string[] = [];
  const lower = src.toLowerCase();
  let i = lower.indexOf("coalesce(");
  while (i !== -1) {
    let depth = 0;
    let j = i + "coalesce".length;
    for (; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")" && --depth === 0) break;
    }
    out.push(src.slice(i, j + 1));
    i = lower.indexOf("coalesce(", i + 1);
  }
  return out;
}

describe("the partner-login guard", () => {
  it("reads a real schema (sanity: the policies are there)", () => {
    expect(policies.length).toBeGreaterThan(80);
  });

  it("no policy compares auth.uid() with anything but the allow-listed columns", () => {
    const offenders: string[] = [];
    const seen: string[] = [];
    for (const p of policies) {
      const uses = authUidUses(text(p));
      if (uses.length === 0) continue;
      const allowed = AUTH_UID_ALLOWED[p.tablename]?.[p.policyname];
      if (!allowed) {
        offenders.push(`${p.tablename} "${p.policyname}": auth.uid() vs ${uses.join(", ")}`);
        continue;
      }
      seen.push(`${p.tablename}/${p.policyname}`);
      for (const col of uses) {
        if (!allowed.includes(col)) offenders.push(`${p.tablename} "${p.policyname}": auth.uid() vs ${col}`);
      }
    }
    expect(offenders).toEqual([]);
    // The allow-list is exactly what is in use: an entry nobody needs any more goes.
    expect(seen.sort()).toEqual(
      Object.entries(AUTH_UID_ALLOWED)
        .flatMap(([t, ps]) => Object.keys(ps).map((n) => `${t}/${n}`))
        .sort(),
    );
  });

  it("the owner columns of the 40 switched policies read (select acting_agent_id()), never bare", () => {
    const acting = policies.filter((p) => /acting_agent_id/.test(text(p)));
    expect(acting).toHaveLength(40);
    for (const p of acting) {
      const t = text(p);
      const all = t.match(/acting_agent_id\(\)/g)?.length ?? 0;
      const wrapped = t.match(/\(\s*SELECT\s+acting_agent_id\(\)\s+AS\s+acting_agent_id\s*\)/gi)?.length ?? 0;
      expect(wrapped, `${p.tablename} "${p.policyname}"`).toBe(all);
    }
    // Each compares an owner column -- agent_id, on the row or through its parent.
    for (const p of acting) {
      expect(text(p), `${p.tablename} "${p.policyname}"`).toMatch(
        /agent_id = \( SELECT acting_agent_id\(\) AS acting_agent_id\)/,
      );
    }
    expect([...new Set(acting.map((p) => p.tablename))].sort()).toEqual([
      "ghost_sheets",
      "leads",
      "marketing_material_events",
      "merchants",
      "notes",
      "pre_app_business_profile",
      "pre_app_owners",
      "pre_app_terminal",
      "pre_apps",
      "quote_line_items",
      "quotes",
      "rep_payout_rows",
      "support_ticket_replies",
      "support_tickets",
      "tasks",
    ]);
  });

  it("no policy but agent_delegates' own reads agent_delegates", () => {
    const readers = policies.filter((p) => p.tablename !== "agent_delegates" && /agent_delegates/.test(text(p)));
    expect(readers.map((p) => `${p.tablename} "${p.policyname}"`)).toEqual([]);
  });

  it("nothing wraps acting_agent_id in coalesce(), in a policy or a function body", async () => {
    const bad: string[] = [];
    for (const p of policies) {
      for (const c of coalesceBodies(text(p))) if (/acting_agent_id/i.test(c)) bad.push(`${p.tablename} "${p.policyname}": ${c}`);
    }
    const fns = await rows<{ name: string; def: string }>(
      db,
      `select p.oid::regprocedure::text as name, pg_get_functiondef(p.oid) as def
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prokind = 'f'`,
    );
    expect(fns.length).toBeGreaterThan(90);
    for (const f of fns) {
      if (!/acting_agent_id\(\)/i.test(f.def)) continue;
      // In a function that reads the helper, a coalesce over the helper OR over
      // the variable holding its answer (acting, book) is the same mistake.
      for (const c of coalesceBodies(f.def)) {
        if (/acting_agent_id\(\)|\bacting\b|\bbook\b/i.test(c)) bad.push(`${f.name}: ${c}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("the helper itself catches the forbidden shapes (self-test of the scanner)", () => {
    expect(authUidUses("((agent_id = auth.uid()) AND is_active_agent())")).toEqual(["agent_id"]);
    expect(authUidUses("(pre_apps.agent_id = auth.uid())")).toEqual(["agent_id"]);
    expect(authUidUses("(auth.uid() = owner_id)")).toEqual(["owner_id"]);
    expect(coalesceBodies("x = coalesce(( SELECT acting_agent_id() AS acting_agent_id), auth.uid())")).toEqual([
      "coalesce(( SELECT acting_agent_id() AS acting_agent_id), auth.uid())",
    ]);
  });
});
