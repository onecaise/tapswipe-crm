import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fetchAllPages } from "@/lib/fetch-all";
import { toPeriodSummaries, type PeriodSummaryRow } from "@/lib/payouts";
import {
  adminClient,
  getStackConfig,
  provisionFixtures,
  teardownFixtures,
  userClient,
  type Fixtures,
} from "./helpers/stack";

/**
 * PostgREST's silent 1,000-row cap on the LOCAL STACK, where it actually
 * lives (docs/claude/row-cap-sweep.md). PGlite has no PostgREST, so
 * tests/rls/payout-period-summary.test.ts can prove the function's sums but
 * not the cap; this file proves both halves over HTTP:
 *
 *   * the cap is real: one unpaged read of the ledger answers exactly 1,000
 *     rows of more, with no error;
 *   * payout_period_summary() (20261201120000) lists every month, each equal
 *     to the database's own sum to the cent, for the admin and for a rep;
 *   * the reports' functions read through fetchAllPages() keep their grand
 *     total, which an unpaged read drops (it is their last row).
 *
 * The fixture: one processor-month committed through the real v3 with 1,100
 * merchants, so the ledger, the month and Report 2 are all past the cap.
 * The truth is psql as postgres, never the code under test.
 */

const CONTAINER = `supabase_db_${/^project_id\s*=\s*"([^"]+)"/m.exec(
  readFileSync("supabase/config.toml", "utf8"),
)![1]}`;
const PSQL = ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"];
const ENV = { ...process.env, MSYS_NO_PATHCONV: "1" };

function query<T>(sql: string): T[] {
  const wrapped = `select coalesce(json_agg(q), '[]'::json) from (${sql.replace(/;\s*$/, "")}) q;`;
  const r = spawnSync("docker", PSQL, { input: wrapped, encoding: "utf8", env: ENV, timeout: 30_000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`psql exited ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout.trim()) as T[];
}

const LINES = 1100;
const RUN = String(Date.now()).slice(-6);
const mid = (n: number) => `RC${RUN}${String(n).padStart(5, "0")}`;
const PROCESSORS = ["TSYS", "Red Fynn", "PayBright", "Netevia HQ", "Square"];

let fx: Fixtures;
let slot: { processor: string; period: string };

/** A processor-month no batch on the stack uses, inside the import window. */
async function freeSlot(): Promise<{ processor: string; period: string }> {
  const used = new Set(
    query<{ k: string }>(`select processor || '|' || period::text as k from rep_payout_batches`).map((r) => r.k),
  );
  const now = new Date();
  for (let back = 23; back >= 1; back -= 1) {
    const index = now.getUTCFullYear() * 12 + now.getUTCMonth() - back;
    const year = Math.floor(index / 12);
    const period = `${year}-${String(index - year * 12 + 1).padStart(2, "0")}-01`;
    for (const processor of PROCESSORS) {
      if (!used.has(`${processor}|${period}`)) return { processor, period };
    }
  }
  throw new Error("no free processor-month in the import window");
}

beforeAll(async () => {
  fx = await provisionFixtures();
  slot = await freeSlot();
  const admin = adminClient();

  // 1,100 merchants, two-thirds the owner's and a third the intruder's, at
  // figures with odd cents so a float sum would drift.
  const merchants = Array.from({ length: LINES }, (_, i) => ({
    agent_id: i % 3 === 0 ? fx.userIds.intruder : fx.userIds.owner,
    mid: mid(i), dba: `Row Cap ${i}`, city: "Nashville", state: "TN",
    status: "active", split_agent_pct: 40 + (i % 3) * 5, split_company_pct: 60 - (i % 3) * 5,
  }));
  const ids: number[] = [];
  for (let at = 0; at < merchants.length; at += 500) {
    const { data, error } = await admin.from("merchants").insert(merchants.slice(at, at + 500)).select("id");
    if (error) throw new Error(`merchants: ${error.message}`);
    ids.push(...data.map((m) => m.id as number));
  }

  const { data: batch, error } = await admin.from("rep_payout_batches").insert({
    imported_by: fx.userIds.admin, file_key: `live/row-cap-${slot.period}.xlsx`,
    file_name: "live-row-cap.xlsx", status: "review", ...slot,
  }).select("id").single();
  if (error) throw new Error(`batch: ${error.message}`);
  const staged = merchants.map((m, i) => ({
    batch_id: batch.id, period: slot.period, processor_raw: slot.processor, income_type_raw: "Residuals",
    row_number: i + 2, mid_raw: m.mid, merchant_name_raw: m.dba, merchant_id: ids[i],
    agent_id: m.agent_id, volume: 1000 + i * 1.37, residual_income: Number((i * 0.73 + 0.01).toFixed(2)),
  }));
  for (let at = 0; at < staged.length; at += 500) {
    const { error: stageError } = await admin.from("rep_payout_import_rows").insert(staged.slice(at, at + 500));
    if (stageError) throw new Error(`staging: ${stageError.message}`);
  }
  const { error: commitError } = await userClient(fx.tokens.admin).rpc("commit_residual_import_v3", {
    batch_id_input: batch.id, confirmed_input: [],
  });
  if (commitError) throw new Error(`commit: ${commitError.message}`);
}, 180_000);

afterAll(async () => {
  await teardownFixtures();
}, 180_000);

const cents = (value: number | string | null) => Math.round(Number(value ?? 0) * 100);

/** The database's own month totals, as postgres; `who` scopes them by hand. */
function truth(who: string | null): Map<string, string> {
  const scoped = who === null ? "" : `where agent_id = '${who}'`;
  return new Map(
    query<{ period: string; total: string }>(
      `select period::text as period, round(coalesce(sum(rep_payout), 0), 2)::text as total
         from rep_payout_rows ${scoped} group by period`,
    ).map((r) => [r.period, r.total]),
  );
}

describe("the cap, over PostgREST", () => {
  it("an unpaged read of the ledger stops at 1,000 rows without an error", async () => {
    const [{ n }] = query<{ n: number }>(`select count(*)::int as n from rep_payout_rows`);
    expect(n).toBeGreaterThan(1000);
    const { data, error } = await userClient(fx.tokens.admin).from("rep_payout_rows").select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(1000);
  });

  it("fetchAllPages reads every line, each once", async () => {
    const [{ n }] = query<{ n: number }>(`select count(*)::int as n from rep_payout_rows`);
    const { data, error } = await fetchAllPages((from, to) =>
      userClient(fx.tokens.admin).from("rep_payout_rows").select("id").order("id").range(from, to),
    );
    expect(error).toBeNull();
    expect(data).toHaveLength(n);
    expect(new Set(data!.map((r) => r.id)).size).toBe(n);
  });
});

describe("payout_period_summary over PostgREST", () => {
  it("lists every month for the admin, each equal to the database's sum to the cent", async () => {
    const expected = truth(null);
    const { data, error } = await userClient(fx.tokens.admin).rpc("payout_period_summary");
    expect(error).toBeNull();
    const months = toPeriodSummaries(data as PeriodSummaryRow[]);
    expect(months.map((m) => m.period)).toEqual([...expected.keys()].sort().reverse());
    expect(months.map((m) => m.period)).toContain(slot.period);
    for (const month of months) {
      expect(Math.round(month.repPayout * 100), month.period).toBe(cents(expected.get(month.period)!));
    }
    expect(months.find((m) => m.period === slot.period)!.rows).toBeGreaterThanOrEqual(LINES);
  });

  it("a rep's months are their own lines only", async () => {
    for (const who of ["owner", "intruder"] as const) {
      const expected = truth(fx.userIds[who]);
      const { data, error } = await userClient(fx.tokens[who]).rpc("payout_period_summary");
      expect(error).toBeNull();
      const months = toPeriodSummaries(data as PeriodSummaryRow[]);
      expect(months.map((m) => m.period), who).toEqual([...expected.keys()].sort().reverse());
      for (const month of months) {
        expect(Math.round(month.repPayout * 100), `${who} ${month.period}`).toBe(cents(expected.get(month.period)!));
      }
    }
  });

  it("refuses anon", async () => {
    const { apiUrl, anonKey } = getStackConfig();
    const response = await fetch(`${apiUrl}/rest/v1/rpc/payout_period_summary`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: "{}",
    });
    expect([401, 403, 404]).toContain(response.status);
  });
});

describe("the reports, paged", () => {
  it("Report 2 past the cap keeps its grand total, equal to the month's residual; unpaged it drops it", async () => {
    const args = { period_from_input: slot.period, period_to_input: slot.period, processor_input: slot.processor };
    const admin = userClient(fx.tokens.admin);

    const unpaged = await admin.rpc("merchant_processor_summary", args);
    expect(unpaged.error).toBeNull();
    expect(unpaged.data).toHaveLength(1000);
    expect((unpaged.data as { row_kind: string }[]).some((r) => r.row_kind === "total")).toBe(false);

    const { data, error } = await fetchAllPages((from, to) =>
      admin.rpc("merchant_processor_summary", args).range(from, to),
    );
    expect(error).toBeNull();
    const rows = data as { row_kind: string; mid: string | null; residual: string | number }[];
    const merchantRows = rows.filter((r) => r.row_kind === "merchant");
    expect(merchantRows).toHaveLength(LINES);
    expect(new Set(merchantRows.map((r) => r.mid)).size).toBe(LINES);
    expect(rows.at(-1)!.row_kind).toBe("total");
    const [{ residual }] = query<{ residual: string }>(
      `select round(sum(residual_income), 2)::text as residual from rep_payout_rows
        where period = '${slot.period}' and processor = '${slot.processor}' and line_kind = 'import'`,
    );
    expect(cents(rows.at(-1)!.residual)).toBe(cents(residual));
  });

  it("Report 1 paged ends on its total too", async () => {
    const args = { period_from_input: slot.period, period_to_input: slot.period, processor_input: slot.processor };
    const { data, error } = await fetchAllPages((from, to) =>
      userClient(fx.tokens.admin).rpc("rep_payout_summary", args).range(from, to),
    );
    expect(error).toBeNull();
    expect((data as { row_kind: string }[]).at(-1)!.row_kind).toBe("total");
  });
});
