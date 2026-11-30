import { readFileSync } from "node:fs";

import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  createHeavyFixture,
  HEAVY_FIXTURE,
  PERSONAS,
  storageStateFor,
  type HeavyFixture,
  type PersonaKey,
} from "./fixtures/seed";
import { service } from "./qa/qa-stack";

/**
 * The monthly payout page redesign (docs/design/payouts-month-page.md), on
 * the override-heavy month (createHeavyFixture: 86 overrides to one rep,
 * company- and owner-funded, a clawback line, a shared line, one processor
 * paid and one waiting on a replace).
 *
 * THE ACCEPTANCE CHECK: e2e/fixtures/payouts-month-baseline.json is what
 * MASTER's page (815e57b) showed for this same fixture, captured before the
 * redesign by a one-off spec run on master: the four stat cards, and per rep
 * the merchant count, payout total, "with no figure" count, override and
 * adjustment counts, every override line's amount and every merchant line's
 * MID — for four viewers. The new page must show the same, figure for
 * figure. Each rep's total is also checked against the database's own sum.
 */

type RepBaseline = {
  name: string;
  number: string;
  merchants: number;
  payout: string;
  unfilled: number;
  overrides: number;
  adjustments: number;
  overrideAmounts: string[];
  mids: string[];
};
type ViewBaseline = { stats: Record<string, string>; reps: RepBaseline[] };
const BASELINE = JSON.parse(
  readFileSync("e2e/fixtures/payouts-month-baseline.json", "utf8"),
) as Record<PersonaKey, ViewBaseline>;

const VIEWERS: PersonaKey[] = ["admin", "agent", "agent2", "agent3"];

let fx: HeavyFixture;
test.beforeAll(async () => {
  test.setTimeout(300_000);
  fx = await createHeavyFixture();
});

const repSection = (page: Page, name: string): Locator =>
  page.getByTestId("payout-rep").filter({
    has: page.getByRole("heading", { level: 2, name: new RegExp(`^${name}\\d*$`) }),
  });
const repButton = (page: Page, name: string): Locator =>
  repSection(page, name).getByRole("heading", { level: 2 }).getByRole("button");
const group = (section: Locator, label: string): Locator =>
  section.getByTestId("payout-line-group").filter({ has: section.page().getByRole("button", { name: new RegExp(`^${label}`) }) });

async function expandRep(page: Page, name: string): Promise<Locator> {
  const button = repButton(page, name);
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  return repSection(page, name);
}

async function openGroup(section: Locator, label: string): Promise<Locator> {
  const g = group(section, label);
  const button = g.getByRole("button").first();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  return g;
}

for (const viewer of VIEWERS) {
  test.describe(`as ${viewer}: every figure is master's`, () => {
    test.use({ storageState: storageStateFor(viewer) });

    test("the stat cards, every rep's totals, lines and override amounts are identical to master's page", async ({ page }) => {
      test.setTimeout(180_000);
      const base = BASELINE[viewer];
      await page.goto(`/payouts/${fx.period}`);

      for (const [label, value] of Object.entries(base.stats)) {
        await expect(
          page.locator('[data-slot="stat-card"]').filter({ hasText: label }).locator("p").last(),
          `stat card ${label}`,
        ).toHaveText(value);
      }

      await expect(page.getByTestId("payout-rep")).toHaveCount(base.reps.length);
      const headings = await page.getByRole("heading", { level: 2 }).allInnerTexts();
      // In master's order (by rep name), whitespace aside.
      expect(headings.map((h) => h.replace(/\s+/g, ""))).toEqual(
        base.reps.map((r) => `${r.name}${r.number}`.replace(/\s+/g, "")),
      );

      for (const rep of base.reps) {
        const section = repSection(page, rep.name);
        const summary = section.getByTestId("payout-rep-summary");
        await expect(summary).toContainText(`${rep.merchants} merchant${rep.merchants === 1 ? "" : "s"}`);
        await expect(summary.getByText(rep.payout, { exact: true })).toBeVisible();
        if (rep.overrides > 0) await expect(summary).toContainText(`${rep.overrides} override line`);
        else await expect(summary).not.toContainText("override line");
        if (rep.adjustments > 0) await expect(summary).toContainText(`${rep.adjustments} adjustment`);
        if (rep.unfilled > 0) await expect(summary).toContainText(`${rep.unfilled} with no figure`);
        else await expect(summary).not.toContainText("with no figure");

        await expandRep(page, rep.name);
        const mids = (await section.locator("tbody td.font-mono").allInnerTexts()).map((t) => t.trim()).sort();
        expect(mids, `${rep.name}'s merchant lines`).toEqual(rep.mids);

        const amounts: string[] = [];
        for (const label of ["Overrides paid", "Overrides received"]) {
          if ((await group(section, label).count()) === 0) continue;
          const g = await openGroup(section, label);
          const lines = g.getByTestId("payout-override-line");
          for (const cell of await lines.locator("td:nth-child(2)").all()) amounts.push((await cell.innerText()).trim());
        }
        expect(amounts.sort(), `${rep.name}'s override amounts`).toEqual(rep.overrideAmounts);
      }
    });
  });
}

test.describe("the totals are the ledger's", () => {
  test.use({ storageState: storageStateFor("admin") });

  test("each rep's total is the database's sum of their lines for the month, to the cent", async ({ page }) => {
    const { data, error } = await service()
      .from("rep_payout_rows")
      .select("agent_id, rep_payout")
      .eq("period", `${fx.period}-01`);
    expect(error).toBeNull();
    const cents = new Map<string, number>();
    for (const row of data ?? []) {
      cents.set(row.agent_id as string, (cents.get(row.agent_id as string) ?? 0) + Math.round(Number(row.rep_payout ?? 0) * 100));
    }
    const money = (c: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);
    await page.goto(`/payouts/${fx.period}`);
    for (const [persona, id] of [["agent", fx.ids.agent], ["agent2", fx.ids.agent2], ["agent3", fx.ids.agent3]] as const) {
      const summary = repSection(page, PERSONAS[persona].fullName).getByTestId("payout-rep-summary");
      await expect(summary.getByText(money(cents.get(id) ?? 0), { exact: true })).toBeVisible();
    }
  });
});

test.describe("as the admin", () => {
  test.use({ storageState: storageStateFor("admin") });

  test("the header holds the month's actions: one processor waits on a replace, the other is paid", async ({ page }) => {
    await page.goto(`/payouts/${fx.period}`);
    const months = page.getByTestId("month-processor");
    await expect(months).toHaveCount(2);
    const open = months.filter({ hasText: HEAVY_FIXTURE.open.processor });
    await expect(open).toContainText("not paid");
    await expect(open).toContainText("Override funding changed: replace this month to apply (1 override)");
    // Mark paid waits for the replace, as on /payouts.
    await expect(open.getByRole("button", { name: /^Mark paid/ })).toHaveCount(0);
    await expect(open.getByRole("button", { name: `Delete ${HEAVY_FIXTURE.open.processor}` })).toBeVisible();

    const paid = months.filter({ hasText: HEAVY_FIXTURE.paid.processor });
    await expect(paid).toContainText(/paid \w+/);
    await expect(paid.getByRole("button", { name: /^Reopen/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /export xlsx/i })).toBeVisible();
  });

  test("reps start collapsed; a rep opens on click, and Expand all / Collapse all reach every rep", async ({ page }) => {
    await page.goto(`/payouts/${fx.period}`);
    const buttons = page.getByRole("heading", { level: 2 }).getByRole("button");
    await expect(buttons).toHaveCount(3);
    for (const b of await buttons.all()) await expect(b).toHaveAttribute("aria-expanded", "false");
    const three = repSection(page, PERSONAS.agent3.fullName);
    // Collapsed means off screen, the rep's own merchant line included.
    await expect(three.locator("tbody td.font-mono").first()).toBeHidden();
    await expect(three.getByTestId("payout-override-line").first()).toBeHidden();
    await expect(three.getByTestId("payout-rep-summary")).toBeVisible();

    await repButton(page, PERSONAS.agent3.fullName).click();
    await expect(repButton(page, PERSONAS.agent3.fullName)).toHaveAttribute("aria-expanded", "true");
    // The override groups stay collapsed inside an open rep, their count and subtotal on the header.
    const received = group(three, "Overrides received");
    await expect(received.getByRole("button").first()).toHaveAttribute("aria-expanded", "false");
    await expect(received.getByRole("button").first()).toContainText(String(HEAVY_FIXTURE.overrides));
    await expect(received.getByTestId("payout-override-line").first()).toBeHidden();
    await received.getByRole("button").first().click();
    await expect(received.getByTestId("payout-override-line").filter({ visible: true })).toHaveCount(HEAVY_FIXTURE.overrides);
    // Tags, not a sentence: the percent and who funds it, for an admin.
    await expect(received.getByTestId("payout-override-line").filter({ hasText: "E2E Heavy OVR-001" })).toContainText("company-funded");
    await expect(received.getByTestId("payout-override-line").filter({ hasText: "E2E Heavy OVR-002" })).toContainText("owner-funded");
    await expect(received).not.toContainText("of residual");

    await page.getByRole("button", { name: "Collapse all" }).click();
    for (const b of await buttons.all()) await expect(b).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Expand all" }).click();
    for (const b of await buttons.all()) await expect(b).toHaveAttribute("aria-expanded", "true");
  });

  test("a negative line keeps its colour, in the merchant table and in the override groups", async ({ page }) => {
    await page.goto(`/payouts/${fx.period}`);
    const agent = await expandRep(page, PERSONAS.agent.fullName);
    const clawback = agent.getByRole("row", { name: /E2E-HEAVY-CLAWBACK/ });
    await expect(clawback.getByRole("cell").nth(5).locator("span")).toHaveClass(/text-destructive/);
    const paid = await openGroup(agent, "Overrides paid");
    // The clawback month's debit flips sign: positive, so not marked.
    const reversed = paid.getByTestId("payout-override-line").filter({ hasText: "E2E Heavy CLAWBACK" });
    await expect(reversed.getByRole("cell").nth(1).locator("span")).not.toHaveClass(/text-destructive/);
    const ordinary = paid.getByTestId("payout-override-line").filter({ hasText: "E2E Heavy OVR-002" });
    await expect(ordinary.getByRole("cell").nth(1).locator("span")).toHaveClass(/text-destructive/);
    await expect(ordinary).toContainText(`${HEAVY_FIXTURE.pct}%`);
    await expect(ordinary).toContainText(`to ${PERSONAS.agent3.fullName}`);
  });

  test("the shared line keeps its marker", async ({ page }) => {
    await page.goto(`/payouts/${fx.period}`);
    const agent = await expandRep(page, PERSONAS.agent.fullName);
    await expect(agent.getByTestId("payout-share-marker")).toContainText(
      `Shared · ${PERSONAS.agent.fullName} 40% / ${PERSONAS.agent2.fullName} 10% · account residual $1,234.56`,
    );
  });

  test("the filter finds a merchant across reps, opening only what matches, and never changes a total", async ({ page }) => {
    await page.goto(`/payouts/${fx.period}`);
    const search = page.getByRole("searchbox", { name: "Filter by rep, MID or merchant" });
    const agentTotal = await repSection(page, PERSONAS.agent.fullName).getByTestId("payout-rep-summary").innerText();

    await search.fill("E2E-HEAVY-OVR-007");
    await expect(page.getByTestId("payout-rep").filter({ visible: true })).toHaveCount(2);
    await expect(repSection(page, PERSONAS.agent2.fullName)).toBeHidden();
    const agent = repSection(page, PERSONAS.agent.fullName);
    await expect(repButton(page, PERSONAS.agent.fullName)).toHaveAttribute("aria-expanded", "true");
    await expect(agent.locator("tbody td.font-mono").filter({ visible: true })).toHaveText(["E2E-HEAVY-OVR-007"]);
    // OVR-007 is company-funded: no debit on the owner, so that group hides.
    await expect(group(agent, "Overrides paid")).toBeHidden();
    const three = repSection(page, PERSONAS.agent3.fullName);
    const received = group(three, "Overrides received");
    await expect(received.getByRole("button").first()).toHaveAttribute("aria-expanded", "true");
    await expect(received.getByTestId("payout-override-line").filter({ visible: true })).toHaveCount(1);
    expect(await agent.getByTestId("payout-rep-summary").innerText()).toBe(agentTotal);

    // A rep's name shows that rep whole, collapsed until opened.
    await search.fill(PERSONAS.agent2.fullName);
    await expect(page.getByTestId("payout-rep").filter({ visible: true })).toHaveCount(1);
    await expect(repSection(page, PERSONAS.agent2.fullName)).toBeVisible();

    await search.fill("");
    await expect(page.getByTestId("payout-rep").filter({ visible: true })).toHaveCount(3);
  });

  test("on a phone, nothing scrolls sideways and an override amount is on screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/payouts/${fx.period}`);
    const three = await expandRep(page, PERSONAS.agent3.fullName);
    const received = await openGroup(three, "Overrides received");
    const line = received.getByTestId("payout-override-line").first();
    await line.scrollIntoViewIfNeeded();
    await expect(line.getByRole("cell").nth(1)).toBeInViewport();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("as the recipient", () => {
  test.use({ storageState: storageStateFor("agent3") });

  test("their own month opens expanded, the overrides collapsed, and the lines carry no percent or funder", async ({ page }) => {
    await page.goto(`/payouts/${fx.period}`);
    await expect(page.getByTestId("month-processor")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Expand all" })).toHaveCount(0);
    await expect(repButton(page, PERSONAS.agent3.fullName)).toHaveAttribute("aria-expanded", "true");
    const received = group(repSection(page, PERSONAS.agent3.fullName), "Overrides received");
    await expect(received.getByRole("button").first()).toHaveAttribute("aria-expanded", "false");
    // Hidden or not, never on the page (memo A4c): counted, not looked at.
    for (const leak of ["company-funded", "owner-funded", `${HEAVY_FIXTURE.pct}%`, PERSONAS.agent.fullName]) {
      // exact: "E2E Agent" is a prefix of this persona's own name.
      await expect(page.getByText(leak, { exact: true }), leak).toHaveCount(0);
    }
  });

  test("on a phone, nothing scrolls sideways", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/payouts/${fx.period}`);
    await openGroup(repSection(page, PERSONAS.agent3.fullName), "Overrides received");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
