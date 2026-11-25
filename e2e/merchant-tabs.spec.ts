import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import {

  OVERRIDE_FIXTURE,
  PERSONAS,
  bulkMid,
  clearBulkMerchants,
  createOverrideFixture,
  merchantByMid,
  seedBulkMerchants,
  storageStateFor,
} from "./fixtures/seed";

/**
 * The merchant page as URL tabs (phases 2a-2c of
 * docs/design/merchants-and-dashboard.md). What only a browser shows: every
 * tab opens from its own link with aria-current on it, Back and Forward move
 * between tabs, a rep has no Overrides or Activity tab and those URLs 404, the
 * Residuals tab labels a rep's override debit as their statement does, the
 * Activity tab shows a move with its reason, the ticket button prefills the
 * merchant, and the tab bar scrolls on a phone with no page-wide sideways
 * scroll.
 *
 * Two fixtures: createOverrideFixture("TABS") gives the agent a merchant
 * ("plain") with a committed month and an owner-funded 5% override; the bulk
 * fixture gives agent2 five merchants with nothing committed.
 */

let fx: Awaited<ReturnType<typeof createOverrideFixture>>;
let bulkId: number;

test.beforeAll(async () => {
  fx = await createOverrideFixture("TABS", "owner");
  await seedBulkMerchants();
  bulkId = (await merchantByMid(bulkMid(1))).id;
});

test.afterAll(async () => {
  await clearBulkMerchants();
});

/**
 * A not-found page. Asserted on what renders, not the status: under
 * cacheComponents the shell streams before notFound() runs inside its
 * Suspense boundary, so these are soft 404s (200 with the not-found page) --
 * the convention e2e/print.spec.ts and e2e/payouts-states.spec.ts document.
 */
async function expectNotFound(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole("heading", { name: /couldn.t find that/i }), path).toBeVisible();
}

const tabs = (page: Page) => page.getByRole("navigation", { name: "Merchant sections" });
const shown = (page: Page, text: string | RegExp) => page.getByText(text).filter({ visible: true });

const ADMIN_TABS = [
  ["Overview", ""],
  ["Pricing and split", "/pricing"],
  ["Overrides", "/overrides"],
  ["Residuals and payouts", "/residuals"],
  ["Support tickets", "/tickets"],
  ["Notes and tasks", "/notes"],
  ["Proposals", "/proposals"],
  ["Activity", "/activity"],
] as const;

test.describe("an admin", () => {
  test.use({ storageState: storageStateFor("admin") });

  test("opens every tab from its own URL, marked current, with Back and Forward", async ({ page }) => {
    const base = `/merchants/${fx.plain.merchantId}`;
    for (const [label, segment] of ADMIN_TABS) {
      await page.goto(`${base}${segment}`);
      await expect(tabs(page).getByRole("link", { name: label })).toHaveAttribute("aria-current", "page");
      await expect(tabs(page).locator('[aria-current="page"]')).toHaveCount(1);
    }
    await expect(tabs(page).getByRole("link")).toHaveCount(ADMIN_TABS.length);

    await page.goto(base);
    await tabs(page).getByRole("link", { name: "Pricing and split" }).click();
    await expect(page).toHaveURL(new RegExp(`${base}/pricing$`));
    await expect(shown(page, /On a \$100 residual: the rep side gets/)).toBeVisible();
    await tabs(page).getByRole("link", { name: "Overrides" }).click();
    await expect(page).toHaveURL(new RegExp(`${base}/overrides$`));
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${base}/pricing$`));
    await expect(tabs(page).getByRole("link", { name: "Pricing and split" })).toHaveAttribute("aria-current", "page");
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`${base}/overrides$`));
  });

  test("sees every ledger line for the merchant, credits included, with each month's paid state", async ({ page }) => {
    await page.goto(`/merchants/${fx.plain.merchantId}/residuals`);
    const table = page.getByRole("table");
    await expect(table.getByRole("cell", { name: "Residual", exact: true })).toBeVisible();
    await expect(table.getByText(/^Override received/)).toBeVisible();
    await expect(table.getByText(/^Override 5% of residual · to /)).toBeVisible();
    await expect(table.getByText(OVERRIDE_FIXTURE.plain.debit)).toBeVisible();
    await expect(table.getByText("not marked paid").first()).toBeVisible();
    await expect(table.getByRole("cell", { name: PERSONAS.agent.fullName }).first()).toBeVisible();
  });

  test("records a move from the Admin menu on the Activity tab, with its reason", async ({ page }) => {
    await page.goto(`/merchants/${bulkId}`);
    await page.getByRole("button", { name: "Admin" }).click();
    await page.getByRole("menuitem", { name: "Move to another rep" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Move to").selectOption({ label: PERSONAS.agent3.fullName });
    await dialog.getByRole("button", { name: "Preview" }).click();
    await dialog.getByLabel(/^Reason/).fill("E2E: the account went to Agent Three.");
    await dialog.getByRole("button", { name: "Move 1 merchant" }).click();
    await expect(dialog.getByRole("status")).toHaveText(`Moved 1 merchant to ${PERSONAS.agent3.fullName}.`);
    await dialog.getByRole("button", { name: "Close" }).click();

    await tabs(page).getByRole("link", { name: "Activity" }).click();
    const feed = page.getByRole("list", { name: "Activity" });
    await expect(feed.getByText("Moved to another rep")).toBeVisible();
    await expect(
      feed.getByText(`${PERSONAS.agent2.fullName} -> ${PERSONAS.agent3.fullName}; reason: E2E: the account went to Agent Three.`),
    ).toBeVisible();
    await expect(feed.getByText(`by ${PERSONAS.admin.fullName}`).first()).toBeVisible();
  });

  test("changes the status from the Admin menu", async ({ page }) => {
    const id = (await merchantByMid(bulkMid(2))).id;
    await page.goto(`/merchants/${id}`);
    await page.getByRole("button", { name: "Admin" }).click();
    await page.getByRole("menuitem", { name: "Change status" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("New status").selectOption("inactive");
    await dialog.getByRole("button", { name: "Set 1 merchant to inactive" }).click();
    await expect(dialog.getByRole("status")).toHaveText("Set 1 merchant to inactive.");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(page.locator("main").getByText("inactive", { exact: true }).first()).toBeVisible();
  });

  test("has no axe violations on the Overview and Residuals tabs", async ({ page }) => {
    for (const segment of ["", "/residuals"]) {
      await page.goto(`/merchants/${fx.plain.merchantId}${segment}`);
      await page.waitForLoadState("networkidle");
      const result = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa"]).analyze();
      // The app-wide primary button contrast (decision A8) is the one known violation.
      const where = result.violations.flatMap((v) =>
        v.nodes
          .filter((n) => !(v.id === "color-contrast" && n.target.join(" ").includes("bg-primary")))
          .map((n) => `${v.id}: ${n.target.join(" ")}`),
      );
      expect(where, segment).toEqual([]);
    }
  });
});

test.describe("the rep who owns it", () => {
  test.use({ storageState: storageStateFor("agent") });

  test("has no Overrides or Activity tab, and those URLs 404", async ({ page }) => {
    const base = `/merchants/${fx.plain.merchantId}`;
    await page.goto(base);
    await expect(tabs(page).getByRole("link")).toHaveText([
      "Overview", "Pricing and split", "Residuals and payouts", "Support tickets", "Notes and tasks", "Proposals",
    ]);
    await expect(page.getByRole("button", { name: "Admin" })).toHaveCount(0);
    for (const segment of ["/overrides", "/activity"]) {
      await expectNotFound(page, `${base}${segment}`);
      // Nothing of the admin-only tab rendered.
      await expect(shown(page, /Override 5%|Paid from|Moved to another rep/)).toHaveCount(0);
    }
  });

  test("reads their own lines, the override debit labelled as on their statement, and no paid state", async ({ page }) => {
    await page.goto(`/merchants/${fx.plain.merchantId}/residuals`);
    const table = page.getByRole("table");
    await expect(table.getByText(/^Override 5% of residual · to /)).toBeVisible();
    await expect(table.getByText(/^Override received/)).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Paid" })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "Rep" })).toHaveCount(0);
  });

  test("opens a new ticket with this merchant already chosen", async ({ page }) => {
    await page.goto(`/merchants/${fx.plain.merchantId}/tickets`);
    await page.getByRole("link", { name: "New ticket for this merchant" }).click();
    await expect(page).toHaveURL(new RegExp(`/support-tickets/new\\?merchant=${fx.plain.merchantId}$`));
    await expect(page.locator("#merchant_id")).toHaveValue(String(fx.plain.merchantId));
  });
});

test.describe("another rep", () => {
  test.use({ storageState: storageStateFor("agent2") });

  test("gets a 404 on every tab of a merchant that is not theirs, and no prefill from its id", async ({ page }) => {
    for (const segment of ["", "/pricing", "/residuals", "/tickets", "/notes", "/proposals", "/overrides", "/activity"]) {
      await expectNotFound(page, `/merchants/${fx.plain.merchantId}${segment}`);
      // Not the DBA, not the MID: nothing says the merchant exists.
      await expect(shown(page, fx.plain.dba)).toHaveCount(0);
      await expect(shown(page, fx.plain.mid)).toHaveCount(0);
    }
    await page.goto(`/support-tickets/new?merchant=${fx.plain.merchantId}`);
    await expect(page.locator("#merchant_id")).toHaveValue("");
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 740 }, storageState: storageStateFor("admin") });

  test("the tab bar scrolls inside itself, the active tab is in view, and the page never scrolls sideways", async ({ page }) => {
    await page.goto(`/merchants/${fx.plain.merchantId}/activity`);
    const active = tabs(page).locator('[aria-current="page"]');
    await expect(active).toHaveText("Activity");
    await expect(active).toBeInViewport();
    const box = await active.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    await page.goto(`/merchants/${fx.plain.merchantId}`);
    await expect(tabs(page).getByRole("link", { name: "Overview" })).toBeInViewport();
    // Scrolled into view first, as a thumb swipes to it: clicking a link that
    // is still off the edge races the bar's scroll-snap.
    const notes = tabs(page).getByRole("link", { name: "Notes and tasks" });
    await notes.scrollIntoViewIfNeeded();
    await expect(notes).toBeInViewport();
    await notes.click();
    await expect(page).toHaveURL(/\/notes$/, { timeout: 30_000 });
    await expect(tabs(page).getByRole("link", { name: "Notes and tasks" })).toHaveAttribute("aria-current", "page");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test("the Admin menu's dialog fits the screen", async ({ page }) => {
    await page.goto(`/merchants/${bulkId}`);
    await page.getByRole("button", { name: "Admin" }).click();
    await page.getByRole("menuitem", { name: "Change processor" }).click();
    const box = await page.getByRole("dialog").boundingBox();
    expect(box!.width).toBeLessThanOrEqual(375);
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  });
});

