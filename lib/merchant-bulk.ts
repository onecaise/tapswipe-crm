/**
 * The merchants list's admin bulk actions (phases 1b/1c of
 * docs/design/merchants-and-dashboard.md, §1.5): types for what the three
 * functions return, the limits, the words each dialog shows, and the reading
 * of an apply's PT409. Pure, so tests/unit/merchant-bulk.test.ts pins it.
 *
 * The rules themselves live once, in the database: move_merchants() and
 * set_merchants_processor() decide every merchant on the preview and again,
 * under locks, on the apply. Nothing here decides who may do what.
 */

import {
  MERCHANT_EXPORT_LIMIT,
  merchantExportFileName,
} from "@/supabase/functions/_shared/merchant-sheet";

export { MERCHANT_EXPORT_LIMIT, merchantExportFileName };

/** At most this many merchants per status, move or processor action (decision 4). */
export const MERCHANT_BULK_LIMIT = 200;

/** The reason a pay-affecting action needs, after trimming (the Reopen rule). */
export const REASON_MIN = 10;
export const REASON_MAX = 500;

export type BulkOutcome = "changes" | "unchanged" | "refused";

export type BulkEntry = {
  merchant_id: number;
  dba: string | null;
  mid: string | null;
  /** The owner's uuid (move) or the processor code (processor) now. */
  from: string | null;
  from_name?: string | null;
  to: string | null;
  to_name?: string | null;
  outcome: BulkOutcome;
  code: string | null;
  message: string | null;
  awaiting_commit: boolean;
};

export type BulkResult = {
  applied: boolean;
  to: string | null;
  to_name?: string | null;
  changes: number;
  unchanged: number;
  refused: number;
  entries: BulkEntry[];
  awaiting: { batch_id: number; processor: string; period: string }[];
};

export type BulkKind = "move" | "processor";

/** The apply's `expected` map, from the preview: {merchant id: what it was}. */
export function expectedFromPreview(result: BulkResult): Record<string, string | null> {
  return Object.fromEntries(result.entries.map((entry) => [String(entry.merchant_id), entry.from]));
}

/** The ids a "Continue with the N that can change" preview runs on. */
export function changingIds(result: BulkResult): number[] {
  return result.entries.filter((entry) => entry.outcome === "changes").map((entry) => entry.merchant_id);
}

/** A trimmed reason's problem, or null when it can be sent. */
export function reasonProblem(reason: string): string | null {
  const length = reason.trim().length;
  if (length < REASON_MIN) return `Give a reason of at least ${REASON_MIN} characters.`;
  if (length > REASON_MAX) return `Keep the reason to ${REASON_MAX} characters.`;
  return null;
}

export type RefusedMerchant = { merchant_id: number; code: string; message: string };

/**
 * An apply's PT409 carries the refused merchants as JSON in its DETAIL
 * (PostgREST's `details`). Anything that does not parse as that list is
 * treated as no list: the dialog then re-runs the preview, which names them.
 */
export function parseRefusedDetail(details: string | null | undefined): RefusedMerchant[] {
  if (!details) return [];
  try {
    const parsed: unknown = JSON.parse(details);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RefusedMerchant =>
        typeof item === "object" && item !== null &&
        Number.isInteger((item as RefusedMerchant).merchant_id) &&
        typeof (item as RefusedMerchant).code === "string" &&
        typeof (item as RefusedMerchant).message === "string",
    );
  } catch {
    return [];
  }
}

const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/** "TSYS October 2026" for a batch's processor and month. */
export function batchLabel(batch: { processor: string; period: string }): string {
  return `${batch.processor} ${MONTH.format(new Date(`${batch.period.slice(0, 10)}T00:00:00Z`))}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The warning for merchants on a residual file still in review, or null. */
export function awaitingText(kind: BulkKind, result: BulkResult): string | null {
  const count = result.entries.filter((e) => e.outcome === "changes" && e.awaiting_commit).length;
  if (count === 0 || result.awaiting.length === 0) return null;
  const files = result.awaiting.map(batchLabel).join(", ");
  const which = count === 1 ? "1 of these is" : `${count} of these are`;
  const fileWord = result.awaiting.length === 1 ? "that file" : "those files";
  return kind === "move"
    ? `${which} in a residual file waiting to be committed (${files}); ${fileWord} must be read again before it can be committed.`
    : `${which} in a residual file waiting to be committed (${files}); committing ${fileWord} will ask you to confirm a processor mismatch.`;
}

/** What the change does to pay, word for word from the design (§1.5.3). */
export function effectText(kind: BulkKind, toLabel: string): string[] {
  if (kind === "move") {
    return [
      "Payout months already committed keep the previous agent; only later months follow the change.",
      `From the next residual month committed, these merchants' residuals are paid to ${toLabel} at each merchant's own rate (unchanged).`,
      "A committed month changes only if it is replaced, and a replace pays the WHOLE month again from the owners and rates at that moment — so replacing a month after this move pays that month to " +
        `${toLabel}.`,
      "Months marked paid never change; a correction there is an adjustment line.",
    ];
  }
  return [
    "Payout months already committed keep the previous processor; only later months follow the change.",
    "Residual files are matched to merchants by MID, not by processor. Changing the processor changes which processor's file is expected to carry this MID: a file from another processor will ask you to confirm a processor mismatch.",
    "It does not change the rate or who is paid. A committed month changes only if it is replaced.",
  ];
}

/** The dialog's title: "Move 14 merchants to Jordan Ortiz". */
export function bulkTitle(kind: BulkKind, count: number, toLabel: string): string {
  const merchants = plural(count, "merchant", "merchants");
  return kind === "move" ? `Move ${merchants} to ${toLabel}` : `Set the processor of ${merchants} to ${toLabel}`;
}

/** "12 will move · 2 refused · 1 already there". */
export function bulkSummary(kind: BulkKind, result: BulkResult): string {
  const parts = [kind === "move" ? `${result.changes} will move` : `${result.changes} will change`];
  if (result.refused > 0) parts.push(`${result.refused} refused`);
  if (result.unchanged > 0) parts.push(`${result.unchanged} already ${kind === "move" ? "there" : "set"}`);
  return parts.join(" · ");
}

/** The label of the apply button, or of the re-preview when some are refused. */
export function applyLabel(kind: BulkKind, result: BulkResult): string {
  const verb = kind === "move" ? "move" : "change";
  if (result.refused > 0) return `Continue with the ${result.changes} that can ${verb}`;
  const merchants = plural(result.changes, "merchant", "merchants");
  return kind === "move" ? `Move ${merchants}` : `Change ${merchants}`;
}

/** "Processor: Not set" reads better than a blank. */
export function processorLabel(code: string | null): string {
  return code ?? "Not set";
}
