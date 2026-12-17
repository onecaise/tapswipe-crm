import { expect, test, type Page } from "@playwright/test";

import {
  PERSONAS,
  clearImportedUsers,
  partnerLoginState,
  seedManageUsersFixture,
  storageStateFor,
  type ManageUsersFixture,
} from "./fixtures/seed";

/**
 * Partner logins on Manage Users (docs/design/partner-login.md, build step 1):
 * an admin adds a partner login from a rep's details panel, sees the
 * "Partner of" tag on the partner's row, and removes the access with a reason
 * (deactivating the login, the default).
 *
 * Behind the server-only PARTNER_LOGIN_UI flag. playwright.config.ts turns it
 * on for the e2e server; run with PARTNER_LOGIN_UI=0 (and no dev server left
 * on :3000) to prove the controls are absent with it off. Each half skips
 * itself under the other setting, so this file is green either way and never
 * passes vacuously: whichever half runs makes its assertions.
 *
 * What the RPCs refuse, and the audit rows they write, are
 * tests/rls/partner-login-delegates.test.ts; this file proves the page reaches
 * those calls, and reads the database to say so.
 */

const FLAG_ON = process.env.PARTNER_LOGIN_UI === "1";

test.use({
  storageState: storageStateFor("admin"),
  viewport: { width: 1440, height: 900 },
});
test.describe.configure({ mode: "serial" });

const stamp = String(Date.now());
let F: ManageUsersFixture;

test.beforeAll(async () => {
  F = await seedManageUsersFixture(stamp);
});

test.afterAll(async () => {
  // clearImportedUsers deletes agent_delegates rows first, by either column.
  if (F) await clearImportedUsers(Object.values(F).map((u) => u.email), []);
});

// Anchored: a partner's row also says "Partner of <rep>".
const rowFor = (page: Page, fullName: string) =>
  page.getByRole("row", { name: new RegExp(`^${fullName}`) });

async function open(page: Page) {
  await page.goto("/admin/users");
  await expect(rowFor(page, PERSONAS.admin.fullName)).toBeVisible();
  await page.getByRole("searchbox", { name: "Search users" }).fill(stamp);
}

async function openPanel(page: Page, fullName: string) {
  await rowFor(page, fullName).getByRole("button", { name: fullName, exact: true }).click();
  const panel = page.getByTestId("user-details-panel");
  await expect(panel.getByRole("heading", { name: fullName })).toBeVisible();
  return panel;
}

test.describe("with PARTNER_LOGIN_UI on", () => {
  test.skip(!FLAG_ON, "PARTNER_LOGIN_UI is not 1 for this run");

  test("an admin adds a partner login from the rep's details panel and sees the tag", async ({
    page,
  }) => {
    // The rep is F.active; the partner is F.newHire, an active agent with no
    // agent number and no records.
    await open(page);
    const panel = await openPanel(page, F.active.fullName);
    await expect(panel.getByText("Partner logins", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Add partner login…" }).click();

    const dialog = page.getByTestId("add-partner-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("Partner login").selectOption(F.newHire.id);

    // A short reason is refused here before any call, with the rule shown.
    await dialog.getByLabel("Reason").fill("too short");
    await dialog.getByRole("button", { name: "Add partner login" }).click();
    await expect(dialog.getByText("10 to 500 characters. Kept in the audit log.")).toHaveClass(
      /text-destructive/,
    );
    expect((await partnerLoginState(F.newHire.id)).rows).toEqual([]);

    await dialog.getByLabel("Reason").fill("Works the book with Ava from January.");
    await dialog.getByRole("button", { name: "Add partner login" }).click();
    await expect(dialog).toBeHidden();

    // The panel lists the partner by name, and the database holds one live row.
    await expect(
      panel.getByRole("list", { name: `Partner logins of ${F.active.fullName}` }),
    ).toContainText(F.newHire.fullName);
    const state = await partnerLoginState(F.newHire.id);
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({ principal_id: F.active.id, revoked_at: null });
    expect(state.audit).toEqual(["add_agent_delegate"]);

    await panel.getByRole("button", { name: "Close details" }).click();
    await expect(panel).toBeHidden();

    // The partner's row carries the tag; the rep's does not.
    await expect(
      rowFor(page, F.newHire.fullName).getByTestId("partner-of-tag"),
    ).toHaveText(`Partner of ${F.active.fullName}`);
    await expect(rowFor(page, F.active.fullName).getByTestId("partner-of-tag")).toHaveCount(0);

    // The partner's panel hides the agent number, legal names and split rate.
    const partnerPanel = await openPanel(page, F.newHire.fullName);
    await expect(partnerPanel.getByTestId("partner-of-tag")).toBeVisible();
    for (const label of ["Agent number", "Legal names", "Split rate"]) {
      await expect(partnerPanel.getByText(label, { exact: true })).toHaveCount(0);
    }
    await partnerPanel.getByRole("button", { name: "Close details" }).click();

    // The partner's ⋯ menu has no role change, and offers Remove partner access.
    await page.getByRole("button", { name: `Actions for ${F.newHire.fullName}` }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem", { name: "Remove partner access" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /Change role/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("an admin removes the partner access with a reason, deactivating the login", async ({
    page,
  }) => {
    await open(page);
    await page.getByRole("button", { name: `Actions for ${F.newHire.fullName}` }).click();
    await page.getByRole("menuitem", { name: "Remove partner access" }).click();

    const dialog = page.getByTestId("remove-partner-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: /Also deactivate this login/ })).toBeChecked();
    await dialog.getByLabel("Reason").fill("Left the team at the end of the month.");
    await dialog.getByRole("button", { name: "Remove partner access" }).click();
    await expect(dialog).toBeHidden();

    await expect(rowFor(page, F.active.fullName)).toBeVisible();
    await expect(page.getByTestId("partner-of-tag")).toHaveCount(0);

    const state = await partnerLoginState(F.newHire.id);
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0].revoked_at).not.toBeNull();
    expect(state.audit).toEqual(["add_agent_delegate", "revoke_agent_delegate"]);
    expect(state.is_active).toBe(false);
  });
});

test.describe("with PARTNER_LOGIN_UI off", () => {
  test.skip(FLAG_ON, "PARTNER_LOGIN_UI is 1 for this run");

  test("no partner-login control or tag is rendered", async ({ page }) => {
    await open(page);
    await expect(rowFor(page, F.active.fullName)).toBeVisible();
    const panel = await openPanel(page, F.active.fullName);
    await expect(panel.getByText("Agent number", { exact: true })).toBeVisible();
    await expect(panel.getByText("Partner logins", { exact: true })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /partner login/i })).toHaveCount(0);
    await panel.getByRole("button", { name: "Close details" }).click();

    await page.getByRole("button", { name: `Actions for ${F.newHire.fullName}` }).click();
    await expect(page.getByRole("menu").getByRole("menuitem", { name: /Change role/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /partner/i })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByText(/partner/i)).toHaveCount(0);
  });
});
