import { expect, test, type Page } from "@playwright/test";

import { CITY_FIXTURE, merchantByMid, storageStateFor } from "./fixtures/seed";

/**
 * The screens the 30 Nov 2026 text cleanup touched (docs/claude/ui-text-audit.md),
 * at a desktop and a phone width: each still renders its heading, none scrolls
 * sideways, and the helper prose the audit removed is not on the page.
 *
 * Wider claims live in each screen's own spec; this one is the sweep that
 * would catch a removed paragraph taking a layout with it on a phone.
 */

const WIDTHS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
] as const;

/** A sample of the removed copy, one or two per area. None may come back. */
const REMOVED = [
  "Sell sheets, rate cards and one-pagers",
  "Agents see their own; admins see",
  "Agents see their own book",
  "To change this merchant, contact an admin.",
  "Hardware proposals, each with its full version history.",
  "Lightweight pre-lead capture.",
  "Company policies, agreements, forms and guides",
  "Residual income by period, per merchant.",
  "One box per brand.",
  "Everything reported through the bubble",
];

type Screen = { path: string | (() => Promise<string>); heading: string | RegExp };

const AGENT_SCREENS: Screen[] = [
  { path: "/dashboard", heading: /Welcome back/ },
  { path: "/leads", heading: "Leads" },
  { path: "/ghost-sheets", heading: "Ghost Sheets" },
  { path: "/merchants", heading: "Merchants" },
  {
    path: async () => `/merchants/${(await merchantByMid(CITY_FIXTURE.own.mid)).id}`,
    heading: CITY_FIXTURE.own.dba,
  },
  { path: "/marketing", heading: "Marketing materials" },
  { path: "/proposals", heading: "Proposals" },
  { path: "/pre-apps", heading: "Pre-Apps" },
  { path: "/support-tickets", heading: "Support Tickets" },
  { path: "/notes", heading: "Notes" },
  { path: "/tasks", heading: "Tasks" },
  { path: "/documents", heading: "Document Center" },
  { path: "/payouts", heading: "Payouts" },
];

const ADMIN_SCREENS: Screen[] = [
  { path: "/marketing/manage", heading: /Manage/ },
  { path: "/documents/manage", heading: /Manage/ },
  { path: "/payouts/import", heading: "Import residuals" },
  { path: "/admin/users/import", heading: "Import reps" },
  { path: "/admin/merchants/import", heading: /Import merchants/ },
  { path: "/admin/bug-reports", heading: "Bug reports" },
  { path: "/admin/products", heading: "Product catalog" },
  { path: "/admin/reports", heading: "Reports" },
];

async function check(page: Page, screen: Screen) {
  const path = typeof screen.path === "string" ? screen.path : await screen.path();
  await page.goto(path);
  await expect(
    page.getByRole("heading", { level: 1, name: screen.heading }).filter({ visible: true }).first(),
  ).toBeVisible();
  for (const text of REMOVED) {
    await expect(page.getByText(text).filter({ visible: true }), `${path}: "${text}"`).toHaveCount(0);
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
}

for (const size of WIDTHS) {
  test.describe(`a rep at ${size.name} width`, () => {
    test.use({ storageState: storageStateFor("agent"), viewport: { width: size.width, height: size.height } });
    for (const screen of AGENT_SCREENS) {
      test(`${typeof screen.path === "string" ? screen.path : "/merchants/[id]"} renders and fits`, async ({ page }) => {
        await check(page, screen);
      });
    }
  });

  test.describe(`an admin at ${size.name} width`, () => {
    test.use({ storageState: storageStateFor("admin"), viewport: { width: size.width, height: size.height } });
    for (const screen of ADMIN_SCREENS) {
      test(`${screen.path} renders and fits`, async ({ page }) => {
        await check(page, screen);
      });
    }
  });
}
