import { describe, expect, it } from "vitest";

import {
  activityLabel,
  merchantActivity,
  merchantTabs,
  rateEffectText,
  rateSummary,
  type ActivityRow,
} from "@/lib/merchant-detail";

/**
 * The merchant page's pure parts (phases 2a-2c of
 * docs/design/merchants-and-dashboard.md): which tabs each role gets, the
 * rate's effect text, and the Activity tab's matching and order.
 */

describe("merchantTabs", () => {
  it("gives an admin all eight, in the design's order", () => {
    expect(merchantTabs(7, true).map((t) => [t.label, t.href])).toEqual([
      ["Overview", "/merchants/7"],
      ["Pricing and split", "/merchants/7/pricing"],
      ["Overrides", "/merchants/7/overrides"],
      ["Residuals and payouts", "/merchants/7/residuals"],
      ["Support tickets", "/merchants/7/tickets"],
      ["Notes and tasks", "/merchants/7/notes"],
      ["Proposals", "/merchants/7/proposals"],
      ["Activity", "/merchants/7/activity"],
    ]);
  });

  it("leaves Overrides and Activity out for a rep, rather than disabling them", () => {
    expect(merchantTabs(7, false).map((t) => t.key)).toEqual([
      "overview", "pricing", "residuals", "tickets", "notes", "proposals",
    ]);
  });
});

describe("rate words", () => {
  it("summarises the split", () => {
    expect(rateSummary(40, 60)).toBe("Rep 40% · Company 60%");
    expect(rateSummary(12.5, null)).toBe("Rep 12.5% · Company 87.5%");
    expect(rateSummary(null, null)).toBe("No rate set");
  });

  it("works the rate through a $100 residual and says when it applies", () => {
    const [example, when] = rateEffectText(40, null);
    expect(example).toBe("On a $100 residual: the rep side gets $40.00, the company $60.00.");
    expect(when).toContain("Applies from the next month committed");
    expect(when).toContain("Months marked paid never change");
  });

  it("names a live override and who funds it", () => {
    expect(rateEffectText(40, { override_pct: 5, funded_by: "owner" }).at(-1)).toBe("An override of 5% comes out of this rate.");
    expect(rateEffectText(40, { override_pct: 5, funded_by: "company" }).at(-1)).toBe("An override of 5% is paid out of the company's share.");
  });
});

describe("activity", () => {
  const row = (over: Partial<ActivityRow>): ActivityRow => ({
    id: 1, actor_id: null, action: "move_merchant", table_name: "merchants", row_id: "7", detail: null,
    created_at: "2026-11-25T10:00:00+00:00", ...over,
  });

  it("keeps only rows whose (table, row) pair is this merchant's, its shares' or its overrides'", () => {
    const rows = [
      row({ id: 1 }),
      row({ id: 2, table_name: "leads", row_id: "7" }), // same id, another table
      row({ id: 3, table_name: "merchant_overrides", row_id: "4" }),
      row({ id: 4, table_name: "merchant_overrides", row_id: "5" }), // another merchant's override
      row({ id: 5, table_name: "merchant_rep_shares", row_id: "9" }),
      row({ id: 1 }), // a duplicate read
    ];
    expect(merchantActivity(rows, { merchantId: 7, shareIds: [9], overrideIds: [4] }).map((r) => r.id).sort()).toEqual([1, 3, 5]);
  });

  it("orders newest first, then by id for one instant", () => {
    const rows = [
      row({ id: 1, created_at: "2026-11-24T10:00:00+00:00" }),
      row({ id: 2, created_at: "2026-11-25T10:00:00+00:00" }),
      row({ id: 3, created_at: "2026-11-25T10:00:00+00:00" }),
    ];
    expect(merchantActivity(rows, { merchantId: 7, shareIds: [], overrideIds: [] }).map((r) => r.id)).toEqual([3, 2, 1]);
  });

  it("labels the actions, and keeps an unknown one readable", () => {
    expect(activityLabel("move_merchant")).toBe("Moved to another rep");
    expect(activityLabel("set_merchant_processor")).toBe("Processor changed");
    expect(activityLabel("some_new_thing")).toBe("Some new thing");
  });
});
