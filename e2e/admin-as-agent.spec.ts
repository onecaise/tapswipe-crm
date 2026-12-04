import { expect, test, type Page } from "@playwright/test";

import {
  PERSONAS,
  SCOPE_FIXTURE,
  clearScopeFixture,
  seedScopeFixture,
  storageStateFor,
} from "./fixtures/seed";

/**
 * Part A: an admin who also owns accounts (docs/claude/features-decisions.md).
 *
 * tests/rls/admin-as-agent.test.ts owns what the database allows. What only a
 * browser shows: the switch in the top bar for an admin with an agent number
 * and never for a rep; the mode stated on the page; the cookie remembering it
 * across pages; ?scope= overriding it; the lists, board and payouts index
 * narrowing; the Users search group opening a person's residual report; a rep
 * getting a 404 there; and the phone layout.
 */

let ids: { adminId: string; agentId: string };

test.beforeAll(async () => {
  ids = await seedScopeFixture();
});

test.afterAll(async () => {
  await clearScopeFixture();
});

const scopeSwitch = (page: Page) => page.getByTestId("account-scope-switch");
const notice = (page: Page) => page.getByTestId("account-scope-notice");
const leadLink = (page: Page, dba: string) => page.getByRole("link", { name: dba, exact: true }).filter({ visible: true });

async function chooseMine(page: Page) {
  await scopeSwitch(page).getByRole("button", { name: "My accounts" }).click();
  await expect(scopeSwitch(page)).toHaveAttribute("data-mode", "mine");
}

test.describe("an admin with an agent number, on a computer", () => {
  test.use({ storageState: storageStateFor("admin"), viewport: { width: 1440, height: 900 } });

  test("sees the switch at Everyone, and both books on the leads list", async ({ page }) => {
    await page.goto("/leads");
    await expect(scopeSwitch(page)).toHaveAttribute("data-mode", "everyone");
    await expect(page.getByTestId("account-scope-label")).toHaveText(/Viewing:\s*Everyone/);
    await expect(notice(page)).toHaveCount(0);
    await expect(leadLink(page, SCOPE_FIXTURE.adminLead)).toBeVisible();
    await expect(leadLink(page, SCOPE_FIXTURE.agentLead)).toBeVisible();
  });

  test("My accounts narrows leads, merchants and the board, and is remembered between pages", async ({ page }) => {
    await page.goto("/leads");
    await chooseMine(page);
    await expect(page.getByTestId("account-scope-label")).toHaveText(/Viewing:\s*My accounts/);
    await expect(notice(page)).toContainText("Viewing: My accounts");
    await expect(leadLink(page, SCOPE_FIXTURE.adminLead)).toBeVisible();
    await expect(leadLink(page, SCOPE_FIXTURE.agentLead)).toHaveCount(0);

    // A fresh navigation: the cookie, not the URL, carries it.
    await page.goto("/merchants?size=100");
    expect(page.url()).not.toContain("scope=");
    await expect(notice(page)).toBeVisible();
    await expect(page.getByRole("link", { name: SCOPE_FIXTURE.adminMerchant }).filter({ visible: true })).toBeVisible();
    await expect(page.getByRole("link", { name: SCOPE_FIXTURE.agentMerchant })).toHaveCount(0);
    // The agent filter gives way; the bulk actions stay.
    await expect(page.getByLabel("Agent", { exact: true })).toHaveCount(0);

    await page.goto("/dashboard");
    await expect(notice(page)).toBeVisible();
    await expect(page.getByRole("link", { name: SCOPE_FIXTURE.adminLead, exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: SCOPE_FIXTURE.agentLead, exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Rep", { exact: true })).toHaveCount(0);

    // And back.
    await scopeSwitch(page).getByRole("button", { name: "Everyone" }).click();
    await expect(scopeSwitch(page)).toHaveAttribute("data-mode", "everyone");
    await expect(notice(page)).toHaveCount(0);
    await page.goto("/leads");
    await expect(leadLink(page, SCOPE_FIXTURE.agentLead)).toBeVisible();
  });

  test("?scope=mine in the URL overrides the remembered Everyone", async ({ page }) => {
    await page.goto("/leads?scope=mine");
    await expect(scopeSwitch(page)).toHaveAttribute("data-mode", "mine");
    await expect(leadLink(page, SCOPE_FIXTURE.agentLead)).toHaveCount(0);
    await page.goto("/leads");
    await expect(scopeSwitch(page)).toHaveAttribute("data-mode", "everyone");
  });

  test("the payouts index in My accounts lists their months with a My statement link", async ({ page }) => {
    await page.goto("/payouts?scope=mine");
    await expect(notice(page)).toBeVisible();
    const row = page.getByRole("row").filter({ hasText: "January 2031" });
    await expect(row).toBeVisible();
    await row.getByTestId("my-statement-link").click();
    await expect(page).toHaveURL(new RegExp(`/payouts/2031-01/summary/${ids.adminId}$`));
    await expect(page.getByText(SCOPE_FIXTURE.adminMerchant)).toBeVisible();
    await expect(page.getByText(SCOPE_FIXTURE.agentMerchant)).toHaveCount(0);
  });

  test("the search box's Users group opens a rep's residual report", async ({ page }) => {
    await page.goto("/dashboard");
    await page.getByRole("combobox", { name: "Search records" }).fill(PERSONAS.agent.email);
    const users = page.getByTestId("search-users-group");
    await expect(users).toBeVisible();
    await users.getByRole("link", { name: new RegExp(PERSONAS.agent.fullName) }).first().click();
    await expect(page).toHaveURL(new RegExp(`/payouts/agents/${ids.agentId}$`));
    await expect(page.getByRole("heading", { name: `${PERSONAS.agent.fullName} — residuals` })).toBeVisible();
    const month = page.getByTestId("agent-report-month").filter({ hasText: "January 2031" });
    await expect(month).toBeVisible();
    await month.getByRole("link", { name: "Statement" }).click();
    await expect(page).toHaveURL(new RegExp(`/payouts/2031-01/summary/${ids.agentId}$`));
    await expect(page.getByText(SCOPE_FIXTURE.agentMerchant)).toBeVisible();
  });
});

test.describe("My accounts on Pre-apps, Ghost sheets and Support tickets", () => {
  test.use({ storageState: storageStateFor("admin"), viewport: { width: 1440, height: 900 } });

  const PAGES = [
    { path: "/pre-apps?status=all", mine: SCOPE_FIXTURE.adminApp, theirs: SCOPE_FIXTURE.agentApp },
    { path: "/ghost-sheets", mine: SCOPE_FIXTURE.adminSheet, theirs: SCOPE_FIXTURE.agentSheet },
    { path: "/support-tickets?status=all", mine: SCOPE_FIXTURE.adminTicket, theirs: SCOPE_FIXTURE.agentTicket },
  ];

  for (const p of PAGES) {
    test(`${p.path.split("?")[0]}: Everyone shows both books, My accounts only the admin's, and the label says it applies`, async ({ page }) => {
      await page.goto(p.path);
      await expect(scopeSwitch(page)).toHaveAttribute("data-mode", "everyone");
      await expect(page.getByTestId("account-scope-label")).not.toContainText("not on this page");
      await expect(leadLink(page, p.mine)).toBeVisible();
      await expect(leadLink(page, p.theirs)).toBeVisible();

      await chooseMine(page);
      await expect(notice(page)).toBeVisible();
      await expect(leadLink(page, p.mine)).toBeVisible();
      await expect(leadLink(page, p.theirs)).toHaveCount(0);
    });
  }

  test("a page it does not narrow still says so", async ({ page }) => {
    await page.goto("/tasks");
    await expect(page.getByTestId("account-scope-label")).toContainText("(not on this page)");
  });
});

test.describe("an admin on a phone", () => {
  test.use({ storageState: storageStateFor("admin"), viewport: { width: 390, height: 844 } });

  test("sees the short switch and the page note, with no sideways scroll", async ({ page }) => {
    await page.goto("/leads?scope=mine");
    await expect(scopeSwitch(page).getByRole("button", { name: "Mine" })).toHaveAttribute("aria-pressed", "true");
    await expect(notice(page)).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("a rep", () => {
  test.use({ storageState: storageStateFor("agent") });

  test("never sees the switch, the note, or a Users group", async ({ page }) => {
    await page.goto("/leads?scope=mine");
    await expect(page.getByRole("heading", { name: "Leads" })).toBeVisible();
    await expect(scopeSwitch(page)).toHaveCount(0);
    await expect(notice(page)).toHaveCount(0);
    await expect(leadLink(page, SCOPE_FIXTURE.agentLead)).toBeVisible();

    await page.getByRole("combobox", { name: "Search records" }).fill(PERSONAS.admin.fullName);
    await expect(page.getByText(/No matches|Searching/).or(page.locator("[data-search-hit]").first())).toBeVisible();
    await expect(page.getByTestId("search-users-group")).toHaveCount(0);
  });

  test("on Pre-apps, Ghost sheets and Support tickets: no switch, own records only, ?scope ignored", async ({ page }) => {
    for (const [path, own, admins] of [
      ["/pre-apps?status=all&scope=mine", SCOPE_FIXTURE.agentApp, SCOPE_FIXTURE.adminApp],
      ["/ghost-sheets?scope=mine", SCOPE_FIXTURE.agentSheet, SCOPE_FIXTURE.adminSheet],
      ["/support-tickets?status=all&scope=mine", SCOPE_FIXTURE.agentTicket, SCOPE_FIXTURE.adminTicket],
    ] as const) {
      await page.goto(path);
      await expect(leadLink(page, own)).toBeVisible();
      await expect(leadLink(page, admins)).toHaveCount(0);
      await expect(scopeSwitch(page)).toHaveCount(0);
      await expect(notice(page)).toHaveCount(0);
    }
  });

  test("gets not-found for anyone's residual report, their own included", async ({ page }) => {
    for (const who of [ids.adminId, ids.agentId]) {
      await page.goto(`/payouts/agents/${who}`);
      await expect(page.getByRole("heading", { name: /couldn.t find that/ })).toBeVisible();
      await expect(page.getByTestId("agent-report")).toHaveCount(0);
    }
  });
});
