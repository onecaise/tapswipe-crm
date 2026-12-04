import { expect, test, type Page } from "@playwright/test";

import {
  KPI_FIXTURE,
  PERSONAS,
  clearKpiFixture,
  seedKpiFixture,
  storageStateFor,
} from "./fixtures/seed";

/**
 * Part C's KPI cards (docs/design/dashboard-kpis.md). tests/rls/dashboard-kpis
 * owns the sums to the cent and the scoping; this is what only a browser shows:
 * the cards and their captions, a rep seeing only their own figures, the
 * admin's Agent filter and My accounts, the definition tooltip, the empty
 * approval rate, and the phone layout.
 *
 * The fixture month is March 2031: agent $1,000 / $123.45, agent2 $5,000 /
 * $500, the admin $2,000 / $40.
 */

test.beforeAll(async () => {
  await seedKpiFixture();
});

test.afterAll(async () => {
  await clearKpiFixture();
});

const card = (page: Page, key: string) => page.locator(`[data-testid="kpi-card"][data-kpi="${key}"]`);
const value = (page: Page, key: string) => card(page, key).getByTestId("kpi-value");

test.describe("a rep", () => {
  test.use({ storageState: storageStateFor("agent"), viewport: { width: 1440, height: 1000 } });

  test("sees eight cards with their own figures only, and the month they reflect", async ({ page }) => {
    await page.goto(`/dashboard?${KPI_FIXTURE.query}`);
    await expect(page.getByTestId("kpi-card")).toHaveCount(8);
    await expect(value(page, "volume")).toHaveText("$1,000");
    await expect(value(page, "iso_net")).toHaveText("$123");
    await expect(value(page, "active")).toHaveText("1");
    await expect(value(page, "yield")).toHaveText("1234.5 bps");
    await expect(card(page, "volume").getByTestId("kpi-caption")).toHaveText("Mar 2031 · latest closed month");
    await expect(page.getByTestId("kpi-freshness")).toContainText("Data as of");
    // No Agent filter for a rep.
    await expect(page.getByLabel("Agent", { exact: true })).toHaveCount(0);
    // ?rep= is ignored for a rep: still their own figures.
    await page.goto(`/dashboard?${KPI_FIXTURE.query}&rep=00000000-0000-0000-0000-000000000000`);
    await expect(value(page, "volume")).toHaveText("$1,000");
  });

  test("an approval rate with nothing decided shows a dash and the zero counts", async ({ page }) => {
    await page.goto(`/dashboard?${KPI_FIXTURE.query}`);
    await expect(value(page, "approval")).toHaveText("—");
    await expect(card(page, "approval").getByTestId("kpi-detail")).toHaveText("0 approved · 0 declined");
  });

  test("each card's definition is one focus away", async ({ page }) => {
    await page.goto(`/dashboard?${KPI_FIXTURE.query}`);
    await card(page, "at_risk").getByRole("button", { name: "How Revenue at risk is calculated" }).focus();
    await expect(card(page, "at_risk").getByTestId("kpi-definition")).toBeVisible();
    await expect(card(page, "at_risk").getByTestId("kpi-definition")).toContainText("more than 30% below");
    await expect(card(page, "at_risk").getByTestId("kpi-detail")).toContainText("down more than 30%");
    await expect(card(page, "at_risk").getByTestId("kpi-definition")).toContainText("never flagged");
    await card(page, "new_live").getByRole("button", { name: "How New live merchants is calculated" }).focus();
    await expect(card(page, "new_live").getByTestId("kpi-definition")).toContainText("earliest month on the system is a baseline");
  });
});

test.describe("an admin", () => {
  test.use({ storageState: storageStateFor("admin"), viewport: { width: 1440, height: 1000 } });

  test("sees the company, narrows with the Agent filter, and My accounts shows their own", async ({ page }) => {
    await page.goto(`/dashboard?${KPI_FIXTURE.query}`);
    await expect(value(page, "volume")).toHaveText("$8,000");
    await expect(value(page, "active")).toHaveText("3");

    await page.getByLabel("Agent", { exact: true }).selectOption({ label: PERSONAS.agent2.fullName });
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/rep=/);
    await expect(value(page, "volume")).toHaveText("$5,000");

    await page.goto(`/dashboard?${KPI_FIXTURE.query}&scope=mine`);
    await expect(value(page, "volume")).toHaveText("$2,000");
    await expect(page.getByLabel("Agent", { exact: true })).toHaveCount(0);
  });

  test("Custom shows the date fields and keeps them in the URL", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByLabel("From", { exact: true })).toHaveCount(0);
    await page.getByLabel("Period", { exact: true }).selectOption("custom");
    await page.getByLabel("From", { exact: true }).fill("2031-03-01");
    await page.getByLabel("To", { exact: true }).fill("2031-03-31");
    await page.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/period=custom&from=2031-03-01&to=2031-03-31/);
    await expect(value(page, "volume")).toHaveText("$8,000");
  });
});

test.describe("a phone", () => {
  test.use({ storageState: storageStateFor("agent"), viewport: { width: 390, height: 844 } });

  test("one column of cards, no sideways scroll", async ({ page }) => {
    await page.goto(`/dashboard?${KPI_FIXTURE.query}`);
    await expect(page.getByTestId("kpi-card")).toHaveCount(8);
    const [a, b] = await Promise.all([card(page, "volume").boundingBox(), card(page, "iso_net").boundingBox()]);
    expect(b!.y).toBeGreaterThan(a!.y + a!.height - 1);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
