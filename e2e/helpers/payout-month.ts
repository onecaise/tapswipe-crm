import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Opens everything on the monthly payout page: every rep (Expand all, when
 * there is more than one) and every override group in them. The redesign
 * (docs/design/payouts-month-page.md) starts an admin's reps and every
 * override group collapsed; specs that read lines open them first, the way
 * a person would.
 */
export async function expandMonth(page: Page): Promise<void> {
  await expect(page.getByTestId("payout-rep").first()).toBeVisible();
  const expandAll = page.getByRole("button", { name: "Expand all" });
  if ((await expandAll.count()) > 0) await expandAll.click();
  for (const rep of await page.getByTestId("payout-rep").all()) {
    await expect(rep.getByRole("heading", { level: 2 }).getByRole("button")).toHaveAttribute("aria-expanded", "true");
  }
  for (const button of await page.getByTestId("payout-line-group").getByRole("button").all()) {
    if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
    await expect(button).toHaveAttribute("aria-expanded", "true");
  }
}

/** The "Overrides paid" or "Overrides received" group, within `scope`. */
export function overrideGroup(scope: Page | Locator, label: "Overrides paid" | "Overrides received"): Locator {
  const page = "page" in scope ? scope.page() : scope;
  return scope
    .getByTestId("payout-line-group")
    .filter({ has: page.getByRole("button", { name: new RegExp(`^${label}`) }) });
}
