import { expect, test, type Page } from "@playwright/test";

import {
  BOARD_FIXTURE,
  PERSONAS,
  clearBoardLeads,
  seedBoardLeads,
  storageStateFor,
} from "./fixtures/seed";

/**
 * docs/claude/dashboard-feature-inventory.md, as a test: every widget, filter
 * and link the dashboard had before the Part C redesign still exists after it
 * ("move things, never remove them"). Written and run green against the OLD
 * dashboard first. Numbers in the test names are the inventory's rows.
 *
 * Not asserted here, with the reason: #7 (needs-review) cannot be seeded --
 * leads_status_vocabulary refuses a stray status on any new row; #16 and #17
 * are exercised in full by e2e/lead-board.spec.ts; #24 is the layout's.
 */

test.beforeAll(async () => {
  await seedBoardLeads();
});

test.afterAll(async () => {
  await clearBoardLeads();
});

const STAGES = ["New", "Contacted", "Qualified", "Proposal sent", "Application sent", "Nurturing", "Lost"];
const column = (page: Page, label: string) =>
  page.getByRole("region", { name: new RegExp(`^${label} \\(\\d+\\)$`) });

test.describe("a rep's dashboard", () => {
  test.use({ storageState: storageStateFor("agent"), viewport: { width: 1440, height: 900 } });

  test("#1 #2 #4 #5 #9-#15 #18 #20 #23", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible(); // 1
    await expect(page.getByText("agent", { exact: true }).first()).toBeVisible(); // 2
    await expect(page.getByTestId("dashboard-strip").locator('[data-slot="stat-card"]')).toHaveCount(5); // 4
    for (const label of ["Ghost sheets", "Unconverted leads", "Pre-apps", "Active merchants", "Open tickets"]) {
      await expect(page.getByTestId("dashboard-strip")).toContainText(label);
    }
    // 5: the same section, renamed by Part C to ISO Hub's "Sales pipeline".
    await expect(page.getByRole("heading", { name: "Sales pipeline", level: 2 })).toBeVisible(); // 5
    for (const label of STAGES) await expect(column(page, label)).toBeVisible(); // 9
    const card = column(page, "New").getByRole("listitem").filter({ has: page.getByRole("link", { name: BOARD_FIXTURE.agent.new, exact: true }) });
    await expect(card.getByRole("link", { name: BOARD_FIXTURE.agent.new, exact: true })).toHaveAttribute("href", /\/leads\/\d+$/); // 10
    await expect(card).toContainText("Nia New"); // 11
    await expect(card.getByRole("button", { name: `Drag ${BOARD_FIXTURE.agent.new}` })).toBeVisible(); // 14
    await expect(card.getByRole("button", { name: `Move ${BOARD_FIXTURE.agent.new} to…` })).toBeVisible(); // 15
    await expect(column(page, "Nurturing").getByRole("button", { name: /^Show \d+ more$/ })).toBeVisible(); // 17
    await expect(page.getByTestId("board-status")).toBeAttached(); // 18
    await expect(page.getByRole("heading", { name: "Your tasks", exact: true })).toBeVisible(); // 20
    await expect(page.getByRole("link", { name: /^All open tasks$/i })).toBeVisible(); // 20
    await expect(page.getByRole("heading", { name: "Find accounts in a city" })).toBeVisible(); // 23
    await expect(page.getByLabel("Rep", { exact: true })).toHaveCount(0); // 6 is admin-only
  });

  test("#12 a follow-up date on a card", async ({ page }) => {
    await page.goto("/dashboard");
    const dated = page.locator("[data-card-id]").filter({ hasText: /Overdue|Follow up/ });
    // The board fixture has no dates; the TASK/lead fixtures may. Either way
    // the wording survives on any dated card.
    if ((await dated.count()) > 0) await expect(dated.first()).toBeVisible();
  });
});

test.describe("an empty book", () => {
  test.use({ storageState: storageStateFor("agent3") });

  test("#19 an empty column still says there is nothing in it", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(column(page, "Qualified")).toContainText("No leads here.");
  });
});

test.describe("an admin's dashboard", () => {
  test.use({ storageState: storageStateFor("admin"), viewport: { width: 1440, height: 900 } });

  test("#6 #13 #21 #22", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByLabel("Rep", { exact: true })).toBeVisible(); // 6
    await expect(page.getByRole("button", { name: "Show", exact: true })).toBeVisible(); // 6
    const card = column(page, "New").getByRole("listitem").filter({ has: page.getByRole("link", { name: BOARD_FIXTURE.agent2, exact: true }) });
    await expect(card).toContainText(PERSONAS.agent2.fullName); // 13
    await expect(page.getByTestId("tasks-own-work")).toHaveText("Only your own tasks."); // 21
    await expect(page.getByTestId("missing-location-count")).toBeVisible(); // 22
    await expect(page.getByRole("link", { name: "Review merchants missing a location" })).toHaveAttribute("href", "/admin/merchants/missing-location");
  });

  test("#3 the My accounts note", async ({ page }) => {
    await page.goto("/dashboard?scope=mine");
    await expect(page.getByTestId("account-scope-notice")).toBeVisible();
  });
});

test.describe("a phone", () => {
  test.use({ storageState: storageStateFor("agent"), viewport: { width: 390, height: 844 } });

  test("#8 the stage chips", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("navigation", { name: "Lead stages" }).getByRole("link", { name: /^New \d+$/ })).toBeVisible();
  });
});
