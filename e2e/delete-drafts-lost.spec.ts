import { expect, test, type Page } from "@playwright/test";

import {
  DELETE_FIXTURE,
  proposalsTitled,
  clearDeleteFixture,
  seedDeleteFixture,
  storageStateFor,
} from "./fixtures/seed";

/**
 * Part B: deleting a draft pre-app or a lost lead. tests/rls and tests/live own
 * the rules (who, which status, what is removed, the audit row). What only a
 * browser shows: the Delete button where it applies and nowhere else, a
 * confirm dialog that lists exactly what goes, a refusal shown in words,
 * Cancel leaving the record, and the phone layout of the dialog.
 */

let ids: Record<string, number>;

test.beforeEach(async () => {
  ids = await seedDeleteFixture();
});

test.afterAll(async () => {
  await clearDeleteFixture();
});

const deleteButton = (page: Page) => page.getByRole("button", { name: "Delete", exact: true });
const dialog = (page: Page) => page.getByTestId("record-delete-dialog");

for (const [label, viewport] of [
  ["a computer", { width: 1280, height: 900 }],
  ["a phone", { width: 390, height: 844 }],
] as const) {
  test.describe(`a rep on ${label}`, () => {
    test.use({ storageState: storageStateFor("agent"), viewport });

    test("deletes their lost lead after a dialog that lists what goes", async ({ page }) => {
      await page.goto(`/leads/${ids.lostLead}`);
      await deleteButton(page).click();
      await expect(dialog(page).getByRole("heading", { name: `Delete the lost lead “${DELETE_FIXTURE.lostLead}”?` })).toBeVisible();
      await expect(page.getByTestId("record-delete-items")).toContainText("1 note");
      // The proposal count is on the list (the cascade removes it with the lead).
      await expect(page.getByTestId("record-delete-items").getByText("1 proposal", { exact: true })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);

      // Cancel first: nothing happens.
      await dialog(page).getByRole("button", { name: "Cancel" }).click();
      await expect(dialog(page)).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole("heading", { name: DELETE_FIXTURE.lostLead })).toBeVisible();

      await deleteButton(page).click();
      await dialog(page).getByRole("button", { name: "Delete lead" }).click();
      await expect(page).toHaveURL(/\/leads$/);
      await page.goto(`/leads/${ids.lostLead}`);
      await expect(page.getByRole("heading", { name: /couldn.t find that/ })).toBeVisible();
      expect(await proposalsTitled(`${DELETE_FIXTURE.prefix} Proposal`)).toBe(0);
    });

    test("is told why a lost lead with a pre-app cannot be deleted", async ({ page }) => {
      await page.goto(`/leads/${ids.lostLeadWithApp}`);
      await deleteButton(page).click();
      await expect(page.getByTestId("record-delete-refusal")).toHaveText(/has a pre-app.*Delete the draft pre-app first/);
      await expect(dialog(page).getByRole("button", { name: "Delete lead" })).toHaveCount(0);
    });

    test("deletes their draft pre-app", async ({ page }) => {
      await page.goto(`/pre-apps/${ids.draft}`);
      await deleteButton(page).click();
      await expect(page.getByTestId("record-delete-items")).toContainText("owner SSNs, bank routing and account numbers");
      await dialog(page).getByRole("button", { name: "Delete pre-app" }).click();
      await expect(page).toHaveURL(/\/pre-apps$/);
    });
  });
}

test.describe("where Delete is not offered", () => {
  test.use({ storageState: storageStateFor("agent") });

  test("a lead that is not lost", async ({ page }) => {
    await page.goto(`/leads/${ids.openLead}`);
    await expect(page.getByRole("heading", { name: DELETE_FIXTURE.openLead })).toBeVisible();
    await expect(deleteButton(page)).toHaveCount(0);
  });

  test("another rep's draft, which a rep cannot even open", async ({ page }) => {
    await page.goto(`/pre-apps/${ids.otherDraft}`);
    await expect(page.getByRole("heading", { name: /couldn.t find that/ })).toBeVisible();
    await expect(deleteButton(page)).toHaveCount(0);
  });
});

test.describe("an admin", () => {
  test.use({ storageState: storageStateFor("admin") });

  test("deletes a rep's draft pre-app", async ({ page }) => {
    await page.goto(`/pre-apps/${ids.otherDraft}`);
    await deleteButton(page).click();
    await dialog(page).getByRole("button", { name: "Delete pre-app" }).click();
    await expect(page).toHaveURL(/\/pre-apps$/);
    await page.goto(`/pre-apps/${ids.otherDraft}`);
    await expect(page.getByRole("heading", { name: /couldn.t find that/ })).toBeVisible();
  });
});
