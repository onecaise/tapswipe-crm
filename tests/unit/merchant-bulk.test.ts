import { describe, expect, it } from "vitest";

import {
  MERCHANT_BULK_LIMIT,
  MERCHANT_EXPORT_LIMIT,
  applyLabel,
  awaitingText,
  batchLabel,
  bulkSummary,
  bulkTitle,
  changingIds,
  effectText,
  expectedFromPreview,
  parseRefusedDetail,
  reasonProblem,
  type BulkEntry,
  type BulkResult,
} from "@/lib/merchant-bulk";

/**
 * The bulk dialog's pure parts (phase 1c of
 * docs/design/merchants-and-dashboard.md): what the apply sends back, the
 * words, and the reading of a PT409. The decisions themselves are the
 * database's (tests/rls/merchant-bulk.test.ts).
 */

const entry = (over: Partial<BulkEntry>): BulkEntry => ({
  merchant_id: 1, dba: "Acme", mid: "0001", from: "a", from_name: "Sam Lee", to: "b", to_name: "Jordan Ortiz",
  outcome: "changes", code: null, message: null, awaiting_commit: false, ...over,
});

const result = (entries: BulkEntry[], awaiting: BulkResult["awaiting"] = []): BulkResult => ({
  applied: false, to: "b", to_name: "Jordan Ortiz",
  changes: entries.filter((e) => e.outcome === "changes").length,
  unchanged: entries.filter((e) => e.outcome === "unchanged").length,
  refused: entries.filter((e) => e.outcome === "refused").length,
  entries, awaiting,
});

describe("limits", () => {
  it("are the owner's: 200 per change, 1000 per export", () => {
    expect(MERCHANT_BULK_LIMIT).toBe(200);
    expect(MERCHANT_EXPORT_LIMIT).toBe(1000);
  });
});

describe("the apply's inputs", () => {
  it("maps every previewed merchant to what it was, nulls included", () => {
    const r = result([entry({ merchant_id: 3, from: "x" }), entry({ merchant_id: 9, from: null, outcome: "unchanged" })]);
    expect(expectedFromPreview(r)).toEqual({ "3": "x", "9": null });
  });

  it("continues with the merchants that can change only", () => {
    const r = result([
      entry({ merchant_id: 1 }), entry({ merchant_id: 2, outcome: "refused", code: "live_share" }),
      entry({ merchant_id: 3, outcome: "unchanged" }), entry({ merchant_id: 4 }),
    ]);
    expect(changingIds(r)).toEqual([1, 4]);
    expect(applyLabel("move", r)).toBe("Continue with the 2 that can move");
    expect(applyLabel("processor", r)).toBe("Continue with the 2 that can change");
    expect(bulkSummary("move", r)).toBe("2 will move · 1 refused · 1 already there");
  });

  it("labels a clean apply by its count", () => {
    expect(applyLabel("move", result([entry({})]))).toBe("Move 1 merchant");
    expect(applyLabel("processor", result([entry({}), entry({ merchant_id: 2 })]))).toBe("Change 2 merchants");
  });

  it("needs a trimmed reason of 10 to 500 characters", () => {
    expect(reasonProblem("  too short ")).not.toBeNull();
    expect(reasonProblem("x".repeat(501))).not.toBeNull();
    expect(reasonProblem("  Rep left the company  ")).toBeNull();
  });
});

describe("parseRefusedDetail", () => {
  it("reads the PT409 DETAIL list", () => {
    const detail = JSON.stringify([{ merchant_id: 3, code: "live_override", message: "This merchant has an override." }]);
    expect(parseRefusedDetail(detail)).toEqual([{ merchant_id: 3, code: "live_override", message: "This merchant has an override." }]);
  });

  it("treats anything else as no list", () => {
    for (const detail of [undefined, null, "", "not json", "{}", JSON.stringify([{ merchant_id: "3" }])]) {
      expect(parseRefusedDetail(detail)).toEqual([]);
    }
  });
});

describe("the words", () => {
  it("titles the dialog with the count and target", () => {
    expect(bulkTitle("move", 14, "Jordan Ortiz")).toBe("Move 14 merchants to Jordan Ortiz");
    expect(bulkTitle("processor", 1, "TSYS")).toBe("Set the processor of 1 merchant to TSYS");
  });

  it("says a move pays the new owner from the next committed month, and paid months never change", () => {
    expect(effectText("move", "Jordan Ortiz")[0]).toBe(
      "Payout months already committed keep the previous agent; only later months follow the change.",
    );
    const text = effectText("move", "Jordan Ortiz").join(" ");
    expect(text).toContain("From the next residual month committed, these merchants' residuals are paid to Jordan Ortiz");
    expect(text).toContain("replace pays the WHOLE month again");
    expect(text).toContain("Months marked paid never change");
  });

  it("says a processor change does not change who is paid", () => {
    expect(effectText("processor", "TSYS")[0]).toBe(
      "Payout months already committed keep the previous processor; only later months follow the change.",
    );
    const text = effectText("processor", "TSYS").join(" ");
    expect(text).toContain("matched to merchants by MID, not by processor");
    expect(text).toContain("does not change the rate or who is paid");
  });

  it("names the waiting residual files for merchants that will change", () => {
    const r = result(
      [entry({ awaiting_commit: true }), entry({ merchant_id: 2, awaiting_commit: true }), entry({ merchant_id: 3, outcome: "refused", awaiting_commit: true })],
      [{ batch_id: 7, processor: "TSYS", period: "2026-10-01" }],
    );
    expect(batchLabel({ processor: "TSYS", period: "2026-10-01" })).toBe("TSYS October 2026");
    expect(awaitingText("move", r)).toBe(
      "2 of these are in a residual file waiting to be committed (TSYS October 2026); that file must be read again before it can be committed.",
    );
    expect(awaitingText("processor", r)).toContain("confirm a processor mismatch");
    expect(awaitingText("move", result([entry({})]))).toBeNull();
  });
});
