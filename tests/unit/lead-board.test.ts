import { describe, expect, it } from "vitest";

import { STAGE_ACCENT } from "@/components/lead-board-stage-accent";

import {
  BOARD_PAGE_SIZE,
  initials,
  openDeals,
  BOARD_STAGES,
  appendPage,
  boardHref,
  cardName,
  compareCards,
  countsFromRows,
  emptyColumns,
  isOverdue,
  lostReasonProblem,
  moveCard,
  parseBoardParams,
  remaining,
  type BoardCard,
  type BoardState,
} from "@/lib/lead-board";

/**
 * The lead board's reducer and URL (phases 3a/3b of
 * docs/design/merchants-and-dashboard.md): the optimistic move, its rollback
 * (a snapshot), the counts, show-more de-duplication, and the params.
 */

const card = (id: number, status: string, date: string | null = null): BoardCard => ({
  id, agent_id: "a", dba: `Lead ${id}`, contact_name: null, industry_vertical: null, next_followup_date: date, status, updated_at: null,
});

function board(): BoardState {
  const columns = emptyColumns();
  columns.new = [card(1, "new", "2026-12-01"), card(2, "new", null)];
  columns.contacted = [card(3, "contacted", "2026-11-30"), card(4, "contacted", "2026-12-05")];
  const { counts } = countsFromRows([{ status: "new", n: 25 }, { status: "contacted", n: "2" }]);
  return { columns, counts };
}

describe("the columns", () => {
  it("are the seven stages, with no Won", () => {
    expect(BOARD_STAGES).toEqual(["new", "contacted", "qualified", "proposal_sent", "application_sent", "nurturing", "lost"]);
    expect(BOARD_STAGES).not.toContain("won");
    expect(BOARD_PAGE_SIZE).toBe(20);
  });

  it("fill missing stages with zero and fold strays into needs review", () => {
    const { counts, needsReview } = countsFromRows([{ status: "lost", n: "3" }, { status: "Hot!!", n: 2 }, { status: "won", n: 1 }]);
    expect(counts).toEqual({ new: 0, contacted: 0, qualified: 0, proposal_sent: 0, application_sent: 0, nurturing: 0, lost: 3 });
    expect(needsReview).toBe(3);
  });

  it("order cards by follow-up date, undated last, then newest", () => {
    const sorted = [card(1, "new", null), card(2, "new", "2026-12-02"), card(3, "new", "2026-12-01"), card(4, "new", null)].sort(compareCards);
    expect(sorted.map((c) => c.id)).toEqual([3, 2, 4, 1]);
  });
});

describe("moveCard", () => {
  it("takes the card out of one column, puts it in place in the other, and moves one count", () => {
    const before = board();
    const after = moveCard(before, 1, "new", "contacted");
    expect(after.columns.new.map((c) => c.id)).toEqual([2]);
    expect(after.columns.contacted.map((c) => c.id)).toEqual([3, 1, 4]);
    expect(after.columns.contacted[1].status).toBe("contacted");
    expect(after.counts).toMatchObject({ new: 24, contacted: 3 });
  });

  it("leaves the state untouched (a rollback is the snapshot) and never mutates it", () => {
    const before = board();
    const snapshot = JSON.stringify(before);
    moveCard(before, 1, "new", "lost");
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("does nothing for a card no longer in its column, or a move to the same column", () => {
    const before = board();
    expect(moveCard(before, 3, "new", "lost")).toBe(before);
    expect(moveCard(before, 1, "new", "new")).toBe(before);
  });
});

describe("appendPage", () => {
  it("adds the next page, skipping cards already on the board and cards of another stage", () => {
    const moved = moveCard(board(), 2, "new", "contacted");
    const after = appendPage(moved, "new", [card(2, "new"), card(5, "new"), card(6, "qualified")]);
    expect(after.columns.new.map((c) => c.id)).toEqual([1, 5]);
    expect(remaining(after, "new")).toBe(24 - 2);
  });
});

describe("the URL", () => {
  const REP = "33333333-3333-3333-3333-333333333333";
  it("keeps an admin's rep and a known stage, and drops the rest", () => {
    expect(parseBoardParams({ rep: REP, stage: "lost" }, true)).toEqual({ rep: REP, stage: "lost" });
    expect(parseBoardParams({ rep: REP, stage: "won" }, false)).toEqual({ rep: null, stage: "new" });
    expect(parseBoardParams({ rep: "nope", stage: ["lost", "new"] }, true)).toEqual({ rep: null, stage: "new" });
  });

  it("omits the defaults", () => {
    expect(boardHref({ rep: null, stage: "new" })).toBe("/dashboard");
    expect(boardHref({ rep: REP, stage: "new" }, { stage: "nurturing" })).toBe(`/dashboard?rep=${REP}&stage=nurturing`);
  });
});

describe("small rules", () => {
  it("needs a non-blank Lost reason of at most 1000 characters", () => {
    expect(lostReasonProblem("   ")).toBe("Say why the lead was lost.");
    expect(lostReasonProblem("x".repeat(1001))).toBe("Keep the reason to 1000 characters.");
    expect(lostReasonProblem(" Went with Square ")).toBeNull();
  });

  it("names a card by its DBA, or its number", () => {
    expect(cardName({ dba: " Acme ", id: 4 })).toBe("Acme");
    expect(cardName({ dba: null, id: 4 })).toBe("Lead #4");
  });

  it("calls a follow-up overdue only before today", () => {
    expect(isOverdue("2026-11-24", "2026-11-25")).toBe(true);
    expect(isOverdue("2026-11-25", "2026-11-25")).toBe(false);
    expect(isOverdue(null, "2026-11-25")).toBe(false);
  });
});

describe("the Sales pipeline card's cosmetics (Part C)", () => {
  it("initials: two names, one name, none", () => {
    expect(initials("Wesley Q. Sides")).toBe("WS");
    expect(initials("Owen")).toBe("OW");
    expect(initials("  ")).toBe("?");
    expect(initials(null)).toBe("?");
  });

  it("open deals are every stage but Lost", () => {
    const counts = { new: 2, contacted: 1, qualified: 0, proposal_sent: 3, application_sent: 1, nurturing: 4, lost: 9 };
    expect(openDeals(counts)).toBe(11);
  });

  it("every stage has a top-border tint, from tokens only", () => {
    for (const stage of BOARD_STAGES) {
      expect(STAGE_ACCENT[stage]).toMatch(/^border-t-(primary|muted-foreground|border)(\/\d+)?$/);
    }
  });
});
