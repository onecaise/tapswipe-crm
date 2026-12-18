import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import {
  BOARD_FIXTURE,
  PERSONAS,
  boardLead,
  clearBoardLeads,
  lostNotes,
  personaProfileId,
  seedBoardLeads,
  setBoardLeadStatus,
  storageStateFor,
} from "./fixtures/seed";

/**
 * The dashboard's lead board (phases 3a/3b of
 * docs/design/merchants-and-dashboard.md), and the compact strip of figures
 * above it -- which replaced the filter bar (e2e/dashboard-filters.spec.ts is
 * retired with it).
 *
 * tests/rls/lead-board.test.ts and move-lead-to-lost.test.ts own who may move
 * what. What only a browser shows: a mouse drag, a keyboard drag and the
 * Move to… menu each storing a stage (a reload proves it), Lost asking why
 * and Cancel leaving the card, the reason landing as a note, a failed save
 * moving the card back with a message, a stale move refreshing the board,
 * Show more, the admin's rep filter driving the board and the strip, the
 * phone's one-stage view with no drag handles, a touch long-press drag at
 * iPad width, and axe.
 */

test.beforeEach(async () => {
  await seedBoardLeads();
});

test.afterAll(async () => {
  await clearBoardLeads();
});

const column = (page: Page, label: string) =>
  page.getByRole("region", { name: new RegExp(`^${label} \\(\\d+\\)$`) });
const cardIn = (page: Page, label: string, dba: string) =>
  column(page, label).getByRole("listitem").filter({ has: page.getByRole("link", { name: dba, exact: true }) });
const status = (page: Page) => page.getByTestId("board-status");

async function moveWithMenu(page: Page, dba: string, to: string) {
  await page.getByRole("button", { name: `Move ${dba} to…` }).click();
  await page.getByRole("menuitem", { name: to, exact: true }).click();
}

test.describe("a rep on a computer", () => {
  test.use({ storageState: storageStateFor("agent") });

  test("sees their own leads in seven columns, none of another rep's, and no Won", async ({ page }) => {
    await page.goto("/dashboard");
    for (const label of ["New", "Contacted", "Qualified", "Proposal sent", "Application sent", "Nurturing", "Lost"]) {
      await expect(column(page, label)).toBeVisible();
    }
    await expect(page.getByRole("region", { name: /^Won/ })).toHaveCount(0);
    await expect(cardIn(page, "New", BOARD_FIXTURE.agent.new)).toBeVisible();
    await expect(page.getByRole("link", { name: BOARD_FIXTURE.agent2, exact: true })).toHaveCount(0);
    // No rep filter for a rep, and the strip is there.
    await expect(page.getByLabel("Rep", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("dashboard-strip").locator('[data-slot="stat-card"]')).toHaveCount(5);
    // The "only your own tasks" note is for an admin's rep filter; a rep has none.
    // Wait for the tasks section to stream in before checking the note's absence.
    await expect(page.getByRole("heading", { name: "Your tasks", exact: true })).toBeVisible();
    await expect(page.getByTestId("tasks-own-work")).toHaveCount(0);
  });

  test("a mouse drag stores the stage", async ({ page }) => {
    await page.goto("/dashboard");
    const handle = cardIn(page, "New", BOARD_FIXTURE.agent.new).getByRole("button", { name: `Drag ${BOARD_FIXTURE.agent.new}` });
    // The KPI cards sit above the board since 4 Dec 2026, so at 1280x720 the
    // board starts below the fold: scroll it in, as the iPad test does. A
    // mouse cannot press what is off screen. Every assertion is unchanged.
    await handle.scrollIntoViewIfNeeded();
    const from = (await handle.boundingBox())!;
    const target = (await column(page, "Contacted").boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 20, from.y + 20, { steps: 5 });
    await page.mouse.move(target.x + target.width / 2, target.y + 60, { steps: 15 });
    await page.mouse.up();
    await expect(status(page)).toHaveText(`Moved ${BOARD_FIXTURE.agent.new} to Contacted.`);
    await expect(cardIn(page, "Contacted", BOARD_FIXTURE.agent.new)).toBeVisible();

    expect((await boardLead(BOARD_FIXTURE.agent.new)).status).toBe("contacted");
    await page.reload();
    await expect(cardIn(page, "Contacted", BOARD_FIXTURE.agent.new)).toBeVisible();
  });

  test("a keyboard drag moves one column per arrow and stores the stage", async ({ page }) => {
    await page.goto("/dashboard");
    const handle = cardIn(page, "Contacted", BOARD_FIXTURE.agent.contacted).getByRole("button", { name: `Drag ${BOARD_FIXTURE.agent.contacted}` });
    await handle.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Space");
    await expect(status(page)).toHaveText(`Moved ${BOARD_FIXTURE.agent.contacted} to Qualified.`);
    expect((await boardLead(BOARD_FIXTURE.agent.contacted)).status).toBe("qualified");
  });

  test("Move to… stores the stage and keeps focus on the moved card", async ({ page }) => {
    await page.goto("/dashboard");
    await moveWithMenu(page, BOARD_FIXTURE.agent.qualified, "Proposal sent");
    await expect(cardIn(page, "Proposal sent", BOARD_FIXTURE.agent.qualified)).toBeVisible();
    await expect(page.getByRole("button", { name: `Move ${BOARD_FIXTURE.agent.qualified} to…` })).toBeFocused();
    expect((await boardLead(BOARD_FIXTURE.agent.qualified)).status).toBe("proposal_sent");
  });

  test("Lost asks why; Cancel leaves the card; Save stores the reason and leaves a note by the rep", async ({ page }) => {
    await page.goto("/dashboard");
    await moveWithMenu(page, BOARD_FIXTURE.agent.new, "Lost");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText(`Why was ${BOARD_FIXTURE.agent.new} lost?`);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(cardIn(page, "New", BOARD_FIXTURE.agent.new)).toBeVisible();
    expect((await boardLead(BOARD_FIXTURE.agent.new)).status).toBe("new");

    await moveWithMenu(page, BOARD_FIXTURE.agent.new, "Lost");
    await dialog.getByRole("button", { name: "Move to Lost" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Say why the lead was lost.");
    await dialog.getByLabel("Reason (required)").fill("Went with the bank's processor.");
    await dialog.getByRole("button", { name: "Move to Lost" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(cardIn(page, "Lost", BOARD_FIXTURE.agent.new)).toBeVisible();

    expect(await boardLead(BOARD_FIXTURE.agent.new)).toMatchObject({ status: "lost", lost_reason: "Went with the bank's processor." });
    const notes = await lostNotes(BOARD_FIXTURE.agent.new);
    expect(notes.map((n) => n.body)).toEqual(["Moved to Lost: Went with the bank's processor."]);

    // And the note is on the lead's page.
    await page.getByRole("link", { name: BOARD_FIXTURE.agent.new, exact: true }).click();
    await expect(page.getByText("Moved to Lost: Went with the bank's processor.").filter({ visible: true }).first()).toBeVisible();
  });

  test("a save that fails moves the card back and says so", async ({ page }) => {
    await page.goto("/dashboard");
    await page.route("**/rest/v1/leads?**", (route) =>
      route.request().method() === "PATCH"
        ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "Forced failure." }) })
        : route.fallback(),
    );
    await moveWithMenu(page, BOARD_FIXTURE.agent.contacted, "Nurturing");
    await expect(status(page)).toHaveText(`Could not move ${BOARD_FIXTURE.agent.contacted}: Forced failure. It is back in Contacted.`);
    await expect(cardIn(page, "Contacted", BOARD_FIXTURE.agent.contacted)).toBeVisible();
    expect((await boardLead(BOARD_FIXTURE.agent.contacted)).status).toBe("contacted");
  });

  test("a lead changed in another session is not moved; the board refreshes", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(cardIn(page, "Qualified", BOARD_FIXTURE.agent.qualified)).toBeVisible();
    await setBoardLeadStatus(BOARD_FIXTURE.agent.qualified, "application_sent");
    await moveWithMenu(page, BOARD_FIXTURE.agent.qualified, "Nurturing");
    await expect(status(page)).toHaveText("This lead was changed elsewhere. The board has been refreshed.");
    await expect(cardIn(page, "Application sent", BOARD_FIXTURE.agent.qualified)).toBeVisible();
    expect((await boardLead(BOARD_FIXTURE.agent.qualified)).status).toBe("application_sent");
  });

  test("shows 20 per column, and Show more loads the rest", async ({ page }) => {
    await page.goto("/dashboard");
    const nurturing = column(page, "Nurturing");
    await expect(nurturing.getByRole("listitem")).toHaveCount(20);
    await nurturing.getByRole("button", { name: "Show 2 more" }).click();
    await expect(nurturing.getByRole("listitem")).toHaveCount(22);
    await expect(nurturing.getByRole("button", { name: /^Show/ })).toHaveCount(0);
  });

  test("has no axe violations on the board", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(column(page, "New")).toBeVisible();
    const result = await new AxeBuilder({ page }).include('[data-testid="lead-board"]').withTags(["wcag2a", "wcag2aa"]).analyze();
    const where = result.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target.join(" ")}`));
    expect(where).toEqual([]);
  });
});

test.describe("an admin", () => {
  test.use({ storageState: storageStateFor("admin") });

  test("filters the board and the strip to one rep, and sees rep names on the all-reps board", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(cardIn(page, "New", BOARD_FIXTURE.agent2)).toBeVisible();
    await expect(cardIn(page, "New", BOARD_FIXTURE.agent2)).toContainText(PERSONAS.agent2.fullName);
    const strip = async () => page.getByTestId("dashboard-strip").innerText();
    const company = await strip();

    await page.getByLabel("Rep", { exact: true }).selectOption({ label: PERSONAS.agent2.fullName });
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(page).toHaveURL(/[?&]rep=/);
    await expect(cardIn(page, "New", BOARD_FIXTURE.agent2)).toBeVisible();
    await expect(page.getByRole("link", { name: BOARD_FIXTURE.agent.new, exact: true })).toHaveCount(0);
    // One rep's figures are not the company's.
    expect(await strip()).not.toBe(company);
    await expect(page.getByTestId("tasks-own-work")).toHaveText("Only your own tasks.");
  });

  test("moves a rep's lead to Lost; the note is in the rep's book, written by the admin", async ({ page }) => {
    await page.goto("/dashboard");
    await moveWithMenu(page, BOARD_FIXTURE.agent2, "Lost");
    await page.getByRole("dialog").getByLabel("Reason (required)").fill("Closed the shop.");
    await page.getByRole("dialog").getByRole("button", { name: "Move to Lost" }).click();
    await expect(cardIn(page, "Lost", BOARD_FIXTURE.agent2)).toBeVisible();
    const notes = await lostNotes(BOARD_FIXTURE.agent2);
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toBe("Moved to Lost: Closed the shop.");
    // Since 20261218150714: the lead's book, the admin's authorship.
    expect(notes[0].agent_id).toBe(notes[0].lead_agent_id);
    expect(notes[0].created_by).toBe(await personaProfileId("admin"));
  });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 375, height: 740 }, storageState: storageStateFor("agent") });

  test("shows one stage at a time from the chips, no drag handles, and Move to… works", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(column(page, "New")).toBeVisible();
    await expect(column(page, "Contacted")).toBeHidden();
    await expect(page.getByRole("button", { name: /^Drag / }).filter({ visible: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

    const chips = page.getByRole("navigation", { name: "Lead stages" });
    await chips.getByRole("link", { name: /^Contacted \d+$/ }).click();
    await expect(page).toHaveURL(/[?&]stage=contacted/);
    await expect(column(page, "Contacted")).toBeVisible();
    await expect(column(page, "New")).toBeHidden();

    await moveWithMenu(page, BOARD_FIXTURE.agent.contacted, "Qualified");
    await expect(status(page)).toHaveText(`Moved ${BOARD_FIXTURE.agent.contacted} to Qualified.`);
    expect((await boardLead(BOARD_FIXTURE.agent.contacted)).status).toBe("qualified");
    // The strip is two up.
    const cards = page.getByTestId("dashboard-strip").locator('[data-slot="stat-card"]');
    const [a, b] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
    expect(Math.round(a!.y)).toBe(Math.round(b!.y));
    expect(b!.x).toBeGreaterThan(a!.x);
  });
});

test.describe("at iPad width", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, storageState: storageStateFor("agent") });

  test("a long press on the handle, then a slide, drags a card", async ({ page }) => {
    await page.goto("/dashboard");
    const handle = cardIn(page, "New", BOARD_FIXTURE.agent.new).getByRole("button", { name: `Drag ${BOARD_FIXTURE.agent.new}` });
    await handle.scrollIntoViewIfNeeded();
    const from = (await handle.boundingBox())!;
    const target = (await column(page, "Contacted").boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const point = (x: number, y: number) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
    const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(start.x, start.y) });
    await page.waitForTimeout(400); // the 250ms long press
    const end = { x: target.x + target.width / 2, y: target.y + 60 };
    for (let i = 1; i <= 12; i += 1) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: point(start.x + ((end.x - start.x) * i) / 12, start.y + ((end.y - start.y) * i) / 12),
      });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(status(page)).toHaveText(`Moved ${BOARD_FIXTURE.agent.new} to Contacted.`);
    expect((await boardLead(BOARD_FIXTURE.agent.new)).status).toBe("contacted");
  });
});
