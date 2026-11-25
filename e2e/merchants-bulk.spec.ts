import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import * as XLSX from "xlsx";

import {
  BULK_FIXTURE,
  LIMIT_FIXTURE,
  PERSONAS,
  bulkAudits,
  bulkMerchants,
  bulkMid,
  clearBulkMerchants,
  clearLimitMerchants,
  seedBulkMerchants,
  seedLimitMerchants,
  storageStateFor,
} from "./fixtures/seed";

/**
 * The merchants list's admin bulk actions (phases 1b/1c of
 * docs/design/merchants-and-dashboard.md). The functions' rules are
 * tests/rls/merchant-bulk.test.ts and the export's file is
 * tests/live/merchant-export.test.ts; what only a browser shows is the
 * selection, the bar (inline on a computer, pinned to the bottom of a phone),
 * the dialog's preview and its words, the reason being required, the
 * download, and that a rep sees none of it.
 *
 * Every test narrows to BULK_FIXTURE's five merchants by their unique rate.
 * Merchant 3 has a live override, so a move preview refuses it.
 */

const ONLY = (rate: number) => `/merchants?split_min=${rate}&split_max=${rate}&sort=mid&dir=asc`;
const LIST = ONLY(BULK_FIXTURE.rate);
const REASON = "E2E: the rep took over this territory.";

test.beforeEach(async () => {
  await seedBulkMerchants();
});

test.afterAll(async () => {
  await clearBulkMerchants();
  await clearLimitMerchants();
});

const bar = (page: Page) => page.getByRole("region", { name: "Bulk actions" });
const dialog = (page: Page) => page.getByRole("dialog");
const rowBox = (page: Page, n: number) =>
  page.getByRole("checkbox", { name: `Select ${BULK_FIXTURE.dbaPrefix} ${String(n).padStart(2, "0")}` });

test.describe("an admin on a computer", () => {
  test.use({ storageState: storageStateFor("admin") });

  test("selects rows and the page, and the bar counts them", async ({ page }) => {
    await page.goto(LIST);
    await expect(bar(page)).toHaveCount(0);
    await rowBox(page, 1).check();
    await expect(page.getByTestId("bulk-count")).toHaveText("1 selected");
    await page.getByRole("checkbox", { name: "Select every merchant on this page" }).check();
    await expect(page.getByTestId("bulk-count")).toHaveText("5 selected");
    // The whole list fits on one page, so there is nothing more to select.
    await expect(page.getByRole("button", { name: /Select all \d+ matching/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Clear selection" }).click();
    await expect(bar(page)).toHaveCount(0);
  });

  test("changes the status of two merchants after a confirm", async ({ page }) => {
    await page.goto(LIST);
    await rowBox(page, 1).check();
    await rowBox(page, 2).check();
    await bar(page).getByRole("button", { name: "Change status" }).click();
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByLabel("New status").selectOption("inactive");
    await dialog(page).getByRole("button", { name: "Set 2 merchants to inactive" }).click();
    await expect(dialog(page).getByRole("status")).toHaveText("Set 2 merchants to inactive.");
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(dialog(page)).toHaveCount(0);

    const stored = await bulkMerchants();
    expect(stored.map((m) => m.status)).toEqual(["inactive", "inactive", "active", "active", "active"]);
    expect((await bulkAudits("set_merchant_status")).map((a) => a.detail)).toEqual([
      "active -> inactive", "active -> inactive",
    ]);
  });

  test("exports the selection as an .xlsx with the MIDs' leading zeros intact", async ({ page }) => {
    await page.goto(LIST);
    await page.getByRole("checkbox", { name: "Select every merchant on this page" }).check();
    await bar(page).getByRole("button", { name: "Export Excel" }).click();
    const downloading = page.waitForEvent("download");
    await dialog(page).getByRole("button", { name: "Export Excel" }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^merchants-\d{4}-\d{2}-\d{2}-5\.xlsx$/);

    const path = await download.path();
    const book = XLSX.readFile(path!);
    const sheet = book.Sheets[book.SheetNames[0]];
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null });
    expect(grid.slice(1).map((r) => r[2])).toEqual([1, 2, 3, 4, 5].map(bulkMid));
    expect(sheet.C2).toMatchObject({ t: "s", v: bulkMid(1) });
    expect(bulkMid(1).startsWith("00")).toBe(true);
    await expect(dialog(page).getByRole("status")).toHaveText("Exported 5 merchants.");
  });

  test("previews a move, refuses the overridden merchant, requires a reason, then moves the rest", async ({ page }) => {
    await page.goto(LIST);
    for (const n of [1, 2, 3]) await rowBox(page, n).check();
    await bar(page).getByRole("button", { name: "Assign agent" }).click();
    await dialog(page).getByLabel("Move to").selectOption({ label: PERSONAS.agent.fullName });
    await dialog(page).getByRole("button", { name: "Preview" }).click();

    await expect(dialog(page).getByTestId("bulk-summary")).toHaveText("2 will move · 1 refused");
    await expect(dialog(page).getByRole("heading")).toHaveText(`Move 3 merchants to ${PERSONAS.agent.fullName}`);
    const preview = dialog(page).getByRole("list", { name: "Preview" });
    await expect(preview.getByText("Refused: This merchant has an override. End it before moving the merchant.")).toBeVisible();
    await expect(dialog(page).getByText(/From the next residual month committed/)).toBeVisible();
    await expect(dialog(page).getByText("Months marked paid never change; a correction there is an adjustment line.")).toBeVisible();

    await dialog(page).getByRole("button", { name: "Continue with the 2 that can move" }).click();
    await expect(dialog(page).getByTestId("bulk-summary")).toHaveText("2 will move");

    // Nothing has moved yet, and a short reason is refused.
    expect((await bulkMerchants()).every((m) => m.owner === PERSONAS.agent2.email)).toBe(true);
    await dialog(page).getByLabel(/^Reason/).fill("too short");
    await dialog(page).getByRole("button", { name: "Move 2 merchants" }).click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Give a reason of at least 10 characters.");

    const axe = await new AxeBuilder({ page }).include("dialog").withTags(["wcag2a", "wcag2aa"]).analyze();
    // The one known violation is app-wide and not this dialog's: the brand
    // red primary button token (--primary with white text) measures 4.3:1,
    // under AA's 4.5:1, on every primary button in the app. Reported to the
    // owner (docs/claude/merchants-build-decisions.md, A8) rather than
    // recoloured here, since the design system owns that token.
    const where = axe.violations.flatMap((v) =>
      v.nodes
        .filter((n) => !(v.id === "color-contrast" && n.html.startsWith("<button") && n.target.join(" ").includes("bg-primary")))
        .map((n) => `${v.id}: ${n.target.join(" ")}`),
    );
    expect(where).toEqual([]);

    await dialog(page).getByLabel(/^Reason/).fill(REASON);
    await dialog(page).getByRole("button", { name: "Move 2 merchants" }).click();
    await expect(dialog(page).getByRole("status")).toHaveText(`Moved 2 merchants to ${PERSONAS.agent.fullName}.`);

    const stored = await bulkMerchants();
    expect(stored.map((m) => m.owner)).toEqual([
      PERSONAS.agent.email, PERSONAS.agent.email, PERSONAS.agent2.email, PERSONAS.agent2.email, PERSONAS.agent2.email,
    ]);
    expect((await bulkAudits("move_merchant")).map((a) => a.detail)).toEqual([
      `${PERSONAS.agent2.fullName} -> ${PERSONAS.agent.fullName}; reason: ${REASON}`,
      `${PERSONAS.agent2.fullName} -> ${PERSONAS.agent.fullName}; reason: ${REASON}`,
    ]);
  });

  test("previews a processor change with its own effect text, and Escape cancels it", async ({ page }) => {
    await page.goto(LIST);
    await rowBox(page, 4).check();
    await bar(page).getByRole("button", { name: "Update processor" }).click();
    await dialog(page).getByLabel("Processor").selectOption("Square");
    await dialog(page).getByRole("button", { name: "Preview" }).click();
    await expect(dialog(page).getByTestId("bulk-summary")).toHaveText("1 will change");
    await expect(dialog(page).getByText(/matched to merchants by MID, not by processor/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    expect((await bulkMerchants()).map((m) => m.processor)).toEqual(["TSYS", "TSYS", "TSYS", "TSYS", "TSYS"]);
  });

  test("over 200 matching, only the export stays available", async ({ page }) => {
    test.setTimeout(60_000);
    await seedLimitMerchants();
    await page.goto(ONLY(LIMIT_FIXTURE.rate));
    await page.getByRole("checkbox", { name: "Select every merchant on this page" }).check();
    await bar(page).getByRole("button", { name: "Select all 201 matching the filters" }).click();
    await expect(page.getByTestId("bulk-count")).toHaveText("All 201 matching selected");
    await expect(page.getByTestId("bulk-limit-note")).toContainText("Narrow the filters to 200 or fewer");
    for (const name of ["Assign agent", "Change status", "Update processor"]) {
      await expect(bar(page).getByRole("button", { name })).toBeDisabled();
    }
    await expect(bar(page).getByRole("button", { name: "Export Excel" })).toBeEnabled();
    await clearLimitMerchants();
  });
});

test.describe("a rep", () => {
  test.use({ storageState: storageStateFor("agent2") });

  test("sees no checkboxes and no bulk bar on their own merchants", async ({ page }) => {
    await page.goto(LIST);
    await expect(page.getByRole("table").getByText(`${BULK_FIXTURE.dbaPrefix} 01`)).toBeVisible();
    // The filter form's own "No rate" box is the only checkbox; no row or page box.
    await expect(page.getByRole("checkbox", { name: /^Select / })).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 740 } });

  test.describe("an admin", () => {
    test.use({ storageState: storageStateFor("admin") });

    test("selects from the cards and gets the bar pinned to the bottom", async ({ page }) => {
      await page.goto(LIST);
      await page.getByRole("checkbox", { name: "Select every merchant on this page" }).check();
      await expect(page.getByTestId("bulk-count")).toHaveText("5 selected");
      const box = await bar(page).boundingBox();
      expect(box).not.toBeNull();
      expect(Math.round(box!.y + box!.height)).toBe(740);
      expect(box!.width).toBeLessThanOrEqual(375);
      // No sideways scroll on the page.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

      await bar(page).getByRole("button", { name: "Change status" }).click();
      const dialogBox = await dialog(page).boundingBox();
      expect(dialogBox!.width).toBeLessThanOrEqual(375);
      await dialog(page).getByRole("button", { name: "Cancel" }).click();
      await expect(dialog(page)).toHaveCount(0);
    });
  });

  test.describe("a rep", () => {
    test.use({ storageState: storageStateFor("agent2") });

    test("sees cards with no checkboxes", async ({ page }) => {
      await page.goto(LIST);
      await expect(page.getByText(`${BULK_FIXTURE.dbaPrefix} 01`).filter({ visible: true })).toBeVisible();
      // The filter form's own "No rate" box is the only checkbox; no row or page box.
    await expect(page.getByRole("checkbox", { name: /^Select / })).toHaveCount(0);
    });
  });
});
