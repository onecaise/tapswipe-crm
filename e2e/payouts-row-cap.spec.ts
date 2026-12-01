import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { PERSONAS, storageStateFor } from "./fixtures/seed";
import { service } from "./qa/qa-stack";

/**
 * The 1,000-row cap, as a person reads it (docs/claude/row-cap-sweep.md).
 *
 * PostgREST answers at most 1,000 rows per request and says nothing when it
 * stops. /payouts used to read every ledger line in one request, so past a
 * thousand lines the oldest months vanished from the list and the month at
 * the cut read low -- with every figure on screen formatted and plausible.
 * Only the rendered page shows that, so it is checked here: every month on
 * /payouts, for the admin and for a rep, against the database's own SUM
 * (psql as postgres, not the app's code), and the big month's own page.
 *
 * The fixture: 1,100 lines in BIG and two in OLD, the month before it, which
 * the old read dropped. Both far in the past, so no other spec's month moves;
 * removed again afterwards.
 */

const BIG = "2001-02-01";
const OLD = "2001-01-01";
const MID_PREFIX = "E2ERC";

const CONTAINER = `supabase_db_${/^project_id\s*=\s*"([^"]+)"/m.exec(
  readFileSync("supabase/config.toml", "utf8"),
)![1]}`;

function psql<T>(sql: string): T[] {
  const r = spawnSync(
    "docker",
    ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"],
    {
      input: `select coalesce(json_agg(q), '[]'::json) from (${sql}) q;`,
      encoding: "utf8",
      env: { ...process.env, MSYS_NO_PATHCONV: "1" },
      timeout: 30_000,
    },
  );
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
  return JSON.parse(r.stdout.trim()) as T[];
}

/** The database's own total per month, as the page formats money. */
function truth(agentId: string | null): Map<string, string> {
  const scoped = agentId === null ? "" : `where agent_id = '${agentId}'`;
  const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  return new Map(
    psql<{ period: string; total: string }>(
      `select to_char(period, 'YYYY-MM') as period, round(coalesce(sum(rep_payout), 0), 2)::text as total
         from rep_payout_rows ${scoped} group by period`,
    ).map((r) => [r.period, money.format(Number(r.total))]),
  );
}

async function profileId(email: string): Promise<string> {
  const { data, error } = await service().from("profiles").select("id").eq("email", email).single();
  if (error) throw new Error(`profile ${email}: ${error.message}`);
  return data.id as string;
}

async function clear(): Promise<void> {
  const { error } = await service().from("rep_payout_rows").delete().like("mid", `${MID_PREFIX}%`);
  if (error) throw new Error(`clear: ${error.message}`);
}

let agentId: string;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  agentId = await profileId(PERSONAS.agent.email);
  const agent2Id = await profileId(PERSONAS.agent2.email);
  await clear();
  const lines = Array.from({ length: 1100 }, (_, i) => ({
    agent_id: i % 3 === 0 ? agent2Id : agentId,
    period: BIG,
    mid: `${MID_PREFIX}${String(i).padStart(6, "0")}`,
    merchant_name: `E2E Row Cap ${i}`,
    volume: 1000 + i * 1.37,
    residual_income: Number((i * 0.73 + 0.01).toFixed(2)),
    rep_split_pct: 40 + (i % 3) * 5,
  }));
  lines.push(
    { agent_id: agentId, period: OLD, mid: `${MID_PREFIX}OLD1`, merchant_name: "E2E Row Cap Old", volume: 500, residual_income: 33.33, rep_split_pct: 50 },
    { agent_id: agent2Id, period: OLD, mid: `${MID_PREFIX}OLD2`, merchant_name: "E2E Row Cap Old 2", volume: 250.5, residual_income: 12.34, rep_split_pct: 45 },
  );
  for (let at = 0; at < lines.length; at += 500) {
    const { error } = await service().from("rep_payout_rows").insert(lines.slice(at, at + 500));
    if (error) throw new Error(`ledger: ${error.message}`);
  }
  const [{ n }] = psql<{ n: number }>(`select count(*)::int as n from rep_payout_rows`);
  expect(n, "the fixture must put the ledger past the cap").toBeGreaterThan(1000);
});

test.afterAll(async () => {
  await clear();
});

/** Each listed month (its route segment) and the Total payout cell beside it. */
async function listedMonths(page: Page): Promise<Map<string, string>> {
  await page.goto("/payouts");
  const table = page.getByRole("table").first();
  await expect(table.getByRole("link", { name: "February 2001", exact: true })).toBeVisible();
  const months = new Map<string, string>();
  for (const row of await table.locator("tbody tr").all()) {
    const href = await row.getByRole("link").first().getAttribute("href");
    const total = await row.getByRole("cell").nth(4).innerText();
    months.set(href!.replace("/payouts/", ""), total.trim());
  }
  return months;
}

test.describe("admin", () => {
  test.use({ storageState: storageStateFor("admin") });

  test("/payouts lists every month, each total equal to the database's sum", async ({ page }) => {
    const expected = truth(null);
    const shown = await listedMonths(page);
    // Every month the ledger holds, none dropped -- OLD is the one the old read lost.
    expect([...shown.keys()].sort()).toEqual([...expected.keys()].sort());
    expect(shown.has("2001-01")).toBe(true);
    for (const [month, total] of expected) {
      expect(shown.get(month), month).toBe(total);
    }
  });

  test("the month past the cap shows its whole payout", async ({ page }) => {
    await page.goto("/payouts/2001-02");
    const card = page.locator("p", { hasText: /^Payout$/ }).locator("..");
    await expect(card.locator("p").nth(1)).toHaveText(truth(null).get("2001-02")!, { timeout: 20_000 });
    const merchants = page.locator("p", { hasText: /^Merchants$/ }).locator("..");
    await expect(merchants.locator("p").nth(1)).toHaveText("1100");
  });
});

test.describe("rep", () => {
  test.use({ storageState: storageStateFor("agent") });

  test("/payouts lists the rep's months, each equal to the database's sum of their lines", async ({ page }) => {
    const expected = truth(agentId);
    const shown = await listedMonths(page);
    expect([...shown.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [month, total] of expected) {
      expect(shown.get(month), month).toBe(total);
    }
  });
});
