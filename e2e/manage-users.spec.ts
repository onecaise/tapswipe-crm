import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  PERSONAS,
  clearImportedUsers,
  manageUsersState,
  seedManageUsersFixture,
  storageStateFor,
  type ManageUsersFixture,
} from "./fixtures/seed";

/**
 * Manage Users in a browser: the list controls (search, tabs, role filter,
 * sort), the ⋯ menu and its confirm dialogs, the self-guard, the details panel,
 * and the hidden Everyone / My accounts switch.
 *
 * What the actions do on the server (403 for a rep, the GoTrue ban, the audit
 * row each writes) is tests/live/manage-users.test.ts; this file proves the
 * page reaches those same calls, and reads the database to say so.
 *
 * Every row it changes is one of its own fixtures (seedManageUsersFixture), so
 * no persona is touched. Assertions about lists are scoped to the fixtures'
 * stamp or are true of any rows, never a count of everybody.
 */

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
  if (F) await clearImportedUsers(Object.values(F).map((u) => u.email), []);
});

const rowFor = (page: Page, fullName: string) =>
  page.getByRole("row", { name: new RegExp(fullName) });
const search = (page: Page) => page.getByRole("searchbox", { name: "Search users" });
const tab = (page: Page, name: string) =>
  page.getByRole("tab", { name: new RegExp(`^${name}\\b`) });

async function open(page: Page) {
  await page.goto("/admin/users");
  await expect(rowFor(page, PERSONAS.admin.fullName)).toBeVisible();
}

/** The full names in the table body, top to bottom. */
async function namesInOrder(page: Page): Promise<string[]> {
  return page
    .locator("tbody tr")
    .evaluateAll((rows) =>
      rows.map((row) => row.querySelector("td button")?.textContent?.trim() ?? ""),
    );
}

async function openMenu(page: Page, fullName: string): Promise<Locator> {
  await page.getByRole("button", { name: `Actions for ${fullName}` }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  return menu;
}

test("a row is the name, the full email, the agent number, the role and one status, with one menu", async ({
  page,
}) => {
  await open(page);
  await search(page).fill(stamp);

  const row = rowFor(page, F.longText.fullName);
  // The whole address, not an ellipsis: visible as text, and not clipped.
  const email = row.getByText(F.longText.email, { exact: true });
  await expect(email).toBeVisible();
  expect(
    await email.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    "email clipped",
  ).toBe(true);

  await expect(row.getByText("Agent", { exact: true })).toHaveCount(1);
  await expect(row.getByText("Active", { exact: true })).toHaveCount(1);
  // No pencils, no role dropdown, no red button: one control besides the name.
  await expect(row.getByRole("combobox")).toHaveCount(0);
  await expect(row.getByRole("button", { name: /legal names|agent number|split rate|territory/i })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  await expect(row.getByRole("button")).toHaveCount(2);

  // "Never signed in" under the pill, from must_change_password, and the
  // can't-submit icon with its words, not a tall pill.
  const newHire = rowFor(page, F.newHire.fullName);
  await expect(newHire.getByText("Never signed in", { exact: true })).toBeVisible();
  await expect(newHire.getByRole("img", { name: /Can't submit pre-apps yet/ })).toBeVisible();
  await expect(newHire.getByText(/can't submit pre-apps yet/i)).toHaveCount(0);
  await expect(row.getByText("Never signed in")).toHaveCount(0);
  await expect(row.getByRole("img", { name: /Can't submit pre-apps yet/ })).toHaveCount(0);
});

test("search matches name, email or agent number", async ({ page }) => {
  await open(page);

  await search(page).fill(F.active.fullName.toUpperCase());
  await expect(rowFor(page, F.active.fullName)).toBeVisible();
  await expect(rowFor(page, F.newHire.fullName)).toHaveCount(0);

  await search(page).fill(F.newHire.email);
  await expect(rowFor(page, F.newHire.fullName)).toBeVisible();
  await expect(rowFor(page, F.active.fullName)).toHaveCount(0);

  await search(page).fill(PERSONAS.agent2.agentNumber);
  await expect(rowFor(page, PERSONAS.agent2.fullName)).toBeVisible();
  await expect(rowFor(page, PERSONAS.admin.fullName)).toHaveCount(0);

  await search(page).fill(`no-such-user-${stamp}`);
  await expect(page.getByText("No users match.")).toBeVisible();
  await page.getByRole("button", { name: "Clear search and filter" }).click();
  await expect(search(page)).toHaveValue("");
  await expect(rowFor(page, PERSONAS.admin.fullName)).toBeVisible();
});

test("tabs default to Active, count what they show, and work from the keyboard", async ({
  page,
}) => {
  await open(page);
  await search(page).fill(stamp);

  await expect(tab(page, "Active")).toHaveAttribute("aria-selected", "true");
  await expect(tab(page, "Active")).toContainText("3");
  await expect(tab(page, "Deactivated")).toContainText("1");
  await expect(tab(page, "All")).toContainText("4");
  await expect(rowFor(page, F.deactivated.fullName)).toHaveCount(0);
  expect(await page.locator("tbody tr").count()).toBe(3);

  // Arrow keys move and select, by the ARIA tabs pattern.
  await tab(page, "Active").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "Deactivated")).toBeFocused();
  await expect(tab(page, "Deactivated")).toHaveAttribute("aria-selected", "true");
  await expect(rowFor(page, F.deactivated.fullName)).toBeVisible();
  await expect(rowFor(page, F.deactivated.fullName).getByText("Deactivated", { exact: true })).toBeVisible();
  expect(await page.locator("tbody tr").count()).toBe(1);

  await page.keyboard.press("End");
  await expect(tab(page, "All")).toHaveAttribute("aria-selected", "true");
  expect(await page.locator("tbody tr").count()).toBe(4);
});

test("the role filter narrows to admins or agents", async ({ page }) => {
  await open(page);
  await page.getByLabel("Role", { exact: true }).selectOption("admin");
  await expect(rowFor(page, PERSONAS.admin.fullName)).toBeVisible();
  await expect(rowFor(page, PERSONAS.agent2.fullName)).toHaveCount(0);

  await page.getByLabel("Role", { exact: true }).selectOption("agent");
  await expect(rowFor(page, PERSONAS.agent2.fullName)).toBeVisible();
  await expect(rowFor(page, PERSONAS.admin.fullName)).toHaveCount(0);
});

test("sorted by name A to Z by default; the headers sort by name, role, status and created", async ({
  page,
}) => {
  await open(page);
  const byName = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: "base" });

  const nameHeader = page.getByRole("columnheader", { name: "Name" });
  await expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
  const names = await namesInOrder(page);
  expect(names.length).toBeGreaterThan(1);
  expect(names).toEqual([...names].sort(byName));

  await nameHeader.getByRole("button").click();
  await expect(nameHeader).toHaveAttribute("aria-sort", "descending");
  const reversed = await namesInOrder(page);
  expect(reversed).toEqual([...reversed].sort(byName).reverse());

  // Role: admins before agents ascending.
  const roleHeader = page.getByRole("columnheader", { name: "Role" });
  await roleHeader.getByRole("button").click();
  await expect(roleHeader).toHaveAttribute("aria-sort", "ascending");
  await expect(nameHeader).toHaveAttribute("aria-sort", "none");
  const roles = await page
    .locator("tbody tr td:nth-child(3)")
    .evaluateAll((cells) => cells.map((cell) => cell.textContent?.trim().toLowerCase()));
  expect(roles).toEqual([...roles].sort());

  // Status, over All: active rows before deactivated ones ascending.
  await search(page).fill(stamp);
  await tab(page, "All").click();
  const statusHeader = page.getByRole("columnheader", { name: "Status" });
  await statusHeader.getByRole("button").click();
  expect((await namesInOrder(page)).at(-1)).toBe(F.deactivated.fullName);
  await statusHeader.getByRole("button").click();
  expect((await namesInOrder(page))[0]).toBe(F.deactivated.fullName);

  // Created: the fixtures were made in the order active, deactivated, new
  // hire, long text.
  const createdHeader = page.getByRole("columnheader", { name: "Created" });
  await createdHeader.getByRole("button").click();
  expect(await namesInOrder(page)).toEqual([
    F.active.fullName,
    F.deactivated.fullName,
    F.newHire.fullName,
    F.longText.fullName,
  ]);
  await createdHeader.getByRole("button").click();
  expect(await namesInOrder(page)).toEqual([
    F.longText.fullName,
    F.newHire.fullName,
    F.deactivated.fullName,
    F.active.fullName,
  ]);
});

test("the ⋯ menu holds the four actions, Deactivate last and set apart, and works from the keyboard", async ({
  page,
}) => {
  await open(page);
  await search(page).fill(F.active.email);

  const trigger = page.getByRole("button", { name: `Actions for ${F.active.fullName}` });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();

  await expect(menu.getByRole("menuitem")).toHaveText([
    "Change email",
    "Reset password",
    "Change role to Admin",
    "Deactivate",
  ]);
  await expect(menu.getByRole("separator")).toHaveCount(1);
  // The destructive token, on the item, not a red button on the row.
  const color = await menu
    .getByRole("menuitem", { name: "Deactivate" })
    .evaluate((el) => getComputedStyle(el).color);
  expect(color).toBe("rgb(185, 28, 28)");

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("Change role confirms by name, writes the role and its audit row, and Cancel writes nothing", async ({
  page,
}) => {
  await open(page);
  await search(page).fill(F.active.email);

  let menu = await openMenu(page, F.active.fullName);
  await menu.getByRole("menuitem", { name: "Change role to Admin" }).click();
  let dialog = page.getByTestId("change-role-dialog");
  await expect(dialog.getByRole("heading", { name: `Make ${F.active.fullName} an admin?` })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await manageUsersState(F.active.id)).role).toBe("agent");

  menu = await openMenu(page, F.active.fullName);
  await menu.getByRole("menuitem", { name: "Change role to Admin" }).click();
  dialog = page.getByTestId("change-role-dialog");
  await dialog.getByRole("button", { name: "Make admin" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rowFor(page, F.active.fullName).getByText("Admin", { exact: true })).toBeVisible();
  let state = await manageUsersState(F.active.id);
  expect(state.role).toBe("admin");
  expect(state.audit).toContain("promote_user_to_admin");

  menu = await openMenu(page, F.active.fullName);
  await menu.getByRole("menuitem", { name: "Change role to Agent" }).click();
  dialog = page.getByTestId("change-role-dialog");
  await expect(dialog.getByRole("heading", { name: `Make ${F.active.fullName} an agent?` })).toBeVisible();
  await dialog.getByRole("button", { name: "Make agent" }).click();
  await expect(dialog).toHaveCount(0);
  state = await manageUsersState(F.active.id);
  expect(state.role).toBe("agent");
  expect(state.audit).toContain("demote_user_to_agent");
});

test("Deactivate and Reactivate confirm by name, move the row between tabs, and audit", async ({
  page,
}) => {
  await open(page);
  await search(page).fill(F.newHire.email);

  let menu = await openMenu(page, F.newHire.fullName);
  await menu.getByRole("menuitem", { name: "Deactivate" }).click();
  let dialog = page.getByTestId("change-active-dialog");
  await expect(dialog.getByRole("heading", { name: `Deactivate ${F.newHire.fullName}?` })).toBeVisible();
  await expect(dialog.getByText("Their deals and residuals are kept.", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect((await manageUsersState(F.newHire.id)).is_active).toBe(true);

  menu = await openMenu(page, F.newHire.fullName);
  await menu.getByRole("menuitem", { name: "Deactivate" }).click();
  dialog = page.getByTestId("change-active-dialog");
  await dialog.getByRole("button", { name: "Deactivate" }).click();
  await expect(dialog).toHaveCount(0);
  // Off the Active tab, on Deactivated.
  await expect(rowFor(page, F.newHire.fullName)).toHaveCount(0);
  let state = await manageUsersState(F.newHire.id);
  expect(state.is_active).toBe(false);
  expect(state.audit).toContain("deactivate_user");

  await tab(page, "Deactivated").click();
  menu = await openMenu(page, F.newHire.fullName);
  await expect(menu.getByRole("menuitem", { name: "Reactivate" })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Reactivate" }).click();
  dialog = page.getByTestId("change-active-dialog");
  await expect(dialog.getByRole("heading", { name: `Reactivate ${F.newHire.fullName}?` })).toBeVisible();
  await dialog.getByRole("button", { name: "Reactivate" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rowFor(page, F.newHire.fullName)).toHaveCount(0);
  state = await manageUsersState(F.newHire.id);
  expect(state.is_active).toBe(true);
  expect(state.audit).toContain("reactivate_user");
});

test("an admin cannot change their own role or deactivate themselves", async ({ page }) => {
  await open(page);
  await search(page).fill(PERSONAS.admin.email);
  const menu = await openMenu(page, PERSONAS.admin.fullName);

  for (const name of [/^Change role to Agent/, /^Deactivate/]) {
    const item = menu.getByRole("menuitem", { name });
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toContainText("Not available on your own account");
  }
  // The other two still work on your own account.
  await expect(menu.getByRole("menuitem", { name: "Change email" })).not.toHaveAttribute("aria-disabled", "true");
  await expect(menu.getByRole("menuitem", { name: "Reset password" })).not.toHaveAttribute("aria-disabled", "true");
});

test("Change email and Reset password open their dialogs from the menu", async ({ page }) => {
  await open(page);
  await search(page).fill(F.longText.email);

  let menu = await openMenu(page, F.longText.fullName);
  await menu.getByRole("menuitem", { name: "Change email" }).click();
  const email = page.getByTestId("change-email-dialog");
  await expect(email.getByRole("heading", { name: `Change email for ${F.longText.fullName}` })).toBeVisible();
  await expect(email.getByTestId("change-email-current")).toHaveText(F.longText.email);
  await expect(email.getByLabel("New email")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(email).toHaveCount(0);

  menu = await openMenu(page, F.longText.fullName);
  await menu.getByRole("menuitem", { name: "Reset password" }).click();
  const reset = page.getByTestId("reset-password-dialog");
  await expect(reset.getByRole("heading", { name: `Reset password for ${F.longText.fullName}` })).toBeVisible();
  await reset.getByLabel("Temporary password (optional)").fill("e2e-reset-typed-pass");
  await reset.getByRole("button", { name: "Reset password" }).click();
  await expect(reset.getByText("New temporary password — shown once")).toBeVisible({ timeout: 20_000 });
  await expect(reset.getByText("e2e-reset-typed-pass", { exact: true })).toBeVisible();
  await reset.getByRole("button", { name: "Done" }).click();
  await expect(reset).toHaveCount(0);
  // The reset sets must_change_password again, so the row now says so.
  await expect(rowFor(page, F.longText.fullName).getByText("Never signed in")).toBeVisible();
});

test("clicking a row opens the details panel, whose edits use the same RPCs", async ({ page }) => {
  await open(page);
  await search(page).fill(F.active.email);

  // A click on the row itself, away from the name and the menu.
  await rowFor(page, F.active.fullName).locator("td").nth(4).click();
  const panel = page.getByTestId("user-details-panel");
  await expect(panel.getByRole("heading", { name: F.active.fullName })).toBeVisible();
  await expect(panel.getByText(F.active.email, { exact: true })).toBeVisible();
  for (const label of ["Agent number", "Territory", "Legal names", "Split rate", "Created"]) {
    await expect(panel.getByText(label, { exact: true })).toBeVisible();
  }

  const number = `MU${stamp.slice(-6)}`;
  await panel.getByRole("button", { name: `Set agent number for ${F.active.fullName}` }).click();
  await panel.getByLabel(`Agent number for ${F.active.fullName}`).fill(number);
  await panel.getByRole("button", { name: "Save" }).click();
  await expect(panel.getByText(number, { exact: true })).toBeVisible();
  const state = await manageUsersState(F.active.id);
  expect(state.agent_number).toBe(number);
  expect(state.audit).toContain("set_agent_number");

  await panel.getByRole("button", { name: "Close details" }).click();
  await expect(panel).toHaveCount(0);
  // And the row shows it.
  await expect(rowFor(page, F.active.fullName).getByText(number, { exact: true })).toBeVisible();

  // From the keyboard: the name is a button.
  await rowFor(page, F.active.fullName).getByRole("button", { name: F.active.fullName, exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("user-details-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("user-details-panel")).toHaveCount(0);
});

test("the Everyone / My accounts switch is not on this page, and is on the others", async ({ page }) => {
  await page.goto("/merchants");
  await expect(page.getByTestId("account-scope-switch")).toBeVisible();

  await open(page);
  await expect(page.getByTestId("account-scope-switch")).toHaveCount(0);
  await expect(page.getByText("not on this page")).toHaveCount(0);
});

test("Import reps and New user are still the page's two actions", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("link", { name: "Import reps" })).toHaveAttribute("href", "/admin/users/import");
  await expect(page.getByRole("link", { name: "New user" })).toHaveAttribute("href", "/admin/users/new");
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("cards instead of a table, the panel full screen, and no sideways scroll", async ({ page }) => {
    await page.goto("/admin/users");
    const cards = page.getByRole("list", { name: "Users" });
    await expect(cards.getByText(PERSONAS.admin.fullName, { exact: true })).toBeVisible();
    await expect(page.getByRole("table")).toBeHidden();

    await search(page).fill(stamp);
    const card = cards.getByRole("listitem").filter({ hasText: F.longText.fullName });
    await expect(card.getByText(F.longText.email, { exact: true })).toBeVisible();
    const actions = card.getByRole("button", { name: `Actions for ${F.longText.fullName}` });
    const box = await actions.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(40);
    expect(box!.height).toBeGreaterThanOrEqual(40);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await card.getByRole("button", { name: F.longText.fullName, exact: true }).click();
    const panel = page.getByTestId("user-details-panel");
    await expect(panel).toBeVisible();
    const panelBox = await panel.boundingBox();
    expect(panelBox!.width).toBeGreaterThanOrEqual(389);
  });
});
