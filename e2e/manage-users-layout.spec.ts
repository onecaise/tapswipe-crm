import { expect, test, type Page } from "@playwright/test";

import {
  PERSONAS,
  clearImportedUsers,
  seedManageUsersFixture,
  storageStateFor,
  type ManageUsersFixture,
} from "./fixtures/seed";

/**
 * Manage Users' layout at computer, iPad and phone widths — layout being the
 * one thing only a browser can measure. What the rows do is
 * e2e/manage-users.spec.ts.
 *
 * Nothing here depends on how many rows exist. The table has six columns, and
 * the only one whose width comes from data (name over email) wraps an address
 * rather than growing for it, so the table's width is bounded by its
 * container at any row count. The checks are "no sideways scroll, anywhere",
 * "every header is in view" and "the long fixture's email is whole", each of
 * which holds with one row or a thousand. (The old nine-column version
 * measured a scroll that depended on which leftover rows happened to exist,
 * and flaked at 1024.)
 *
 * The long-email row is seeded here so the wrap is always exercised.
 */

test.use({ storageState: storageStateFor("admin") });
test.describe.configure({ mode: "serial" });

const HEADERS = ["Name", "Agent #", "Role", "Status", "Created"];

const stamp = `layout-${Date.now()}`;
let F: ManageUsersFixture;

test.beforeAll(async () => {
  F = await seedManageUsersFixture(stamp);
});

test.afterAll(async () => {
  if (F) await clearImportedUsers(Object.values(F).map((u) => u.email), []);
});

async function openUsers(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/admin/users");
  await expect(
    page.getByText(PERSONAS.admin.fullName, { exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
}

/** Page and table widths, re-read until stable so a late font or row cannot race it. */
async function expectNoSidewaysScroll(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const table = document.querySelector('[data-slot="table-container"]');
        const tableVisible = table instanceof HTMLElement && table.offsetParent !== null;
        return {
          page: document.documentElement.scrollWidth <= window.innerWidth,
          table: !tableVisible || table.scrollWidth <= table.clientWidth,
        };
      }),
    )
    .toEqual({ page: true, table: true });
}

async function expectLongEmailWhole(page: Page) {
  const email = page.getByText(F.longText.email, { exact: true }).filter({ visible: true });
  await expect(email).toBeVisible();
  expect(await email.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const box = await email.boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

for (const width of [1440, 1024]) {
  test(`at ${width} with the sidebar showing, every column fits and the email is whole`, async ({
    page,
  }) => {
    await openUsers(page, width);
    for (const name of HEADERS) {
      await expect(page.getByRole("columnheader", { name, exact: true })).toBeInViewport();
    }
    // The ⋯ of the row furthest right is reachable without scrolling.
    await expect(
      page.getByRole("button", { name: `Actions for ${PERSONAS.admin.fullName}` }),
    ).toBeInViewport();
    await expectNoSidewaysScroll(page);
    await expectLongEmailWhole(page);
  });
}

test("at 1024 with the sidebar hidden, it still fits", async ({ page }) => {
  await openUsers(page, 1024);
  await page.getByRole("button", { name: "Hide menu" }).click();
  await expect(page.locator("#app-sidebar")).toBeHidden();
  await expectNoSidewaysScroll(page);
  await expectLongEmailWhole(page);
});

// Table or cards follows the list's own width (42rem), not the viewport: the
// pinned sidebar leaves an iPad about 460px, the hidden one about 700px.
test("on an iPad with the sidebar showing it is cards; hidden, the table fits", async ({ page }) => {
  await openUsers(page, 768);
  await expect(page.getByRole("table")).toBeHidden();
  await expect(page.getByRole("list", { name: "Users" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectLongEmailWhole(page);

  await page.getByRole("button", { name: "Hide menu" }).click();
  await expect(page.locator("#app-sidebar")).toBeHidden();
  await expect(page.getByRole("table")).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectLongEmailWhole(page);
});

test("on a phone it is cards, with nothing off the side", async ({ page }) => {
  await openUsers(page, 390);
  await expect(page.getByRole("table")).toBeHidden();
  await expect(page.getByRole("list", { name: "Users" })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await expectLongEmailWhole(page);
});

test("long text is shown whole, not cut off with a title", async ({ page }) => {
  await openUsers(page, 1440);
  const row = page.getByRole("row", { name: new RegExp(PERSONAS.admin.fullName) });
  await expect(row.getByText(PERSONAS.admin.fullName, { exact: true })).toBeVisible();
  await expect(row.getByText(PERSONAS.admin.email, { exact: true })).toBeVisible();

  // The long legal name, in the panel, whole.
  await page.getByRole("searchbox", { name: "Search users" }).fill(F.longText.email);
  await page.getByRole("button", { name: F.longText.fullName, exact: true }).click();
  const panel = page.getByTestId("user-details-panel");
  const legal = panel.getByText(/Extraordinarily Long Legal Business Name/).first();
  await expect(legal).toBeVisible();
  expect(await legal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
});
