/**
 * The merchant page's pure parts (phases 2a-2c of
 * docs/design/merchants-and-dashboard.md, §2): which tabs a role gets, the
 * words a rate change shows, and how the Activity tab names an audit row.
 * Unit-tested in tests/unit/merchant-detail.test.ts.
 */

import { formatPct } from "@/lib/format";
import type { MerchantOverride } from "@/lib/overrides";

export type MerchantTabKey =
  | "overview"
  | "pricing"
  | "overrides"
  | "residuals"
  | "tickets"
  | "notes"
  | "proposals"
  | "activity";

const TABS: { key: MerchantTabKey; label: string; segment: string; adminOnly: boolean }[] = [
  { key: "overview", label: "Overview", segment: "", adminOnly: false },
  { key: "pricing", label: "Pricing and split", segment: "/pricing", adminOnly: false },
  // A rep's page says nothing about overrides (they read their own debit, and
  // who receives it, on their statement).
  { key: "overrides", label: "Overrides", segment: "/overrides", adminOnly: true },
  { key: "residuals", label: "Residuals and payouts", segment: "/residuals", adminOnly: false },
  { key: "tickets", label: "Support tickets", segment: "/tickets", adminOnly: false },
  { key: "notes", label: "Notes and tasks", segment: "/notes", adminOnly: false },
  { key: "proposals", label: "Proposals", segment: "/proposals", adminOnly: false },
  // audit_log is admin-only, so a rep's Activity tab would always be empty.
  { key: "activity", label: "Activity", segment: "/activity", adminOnly: true },
];

/** The tabs a role gets, in order. A tab a role cannot use is absent, not disabled. */
export function merchantTabs(merchantId: number, isAdmin: boolean): { key: MerchantTabKey; label: string; href: string }[] {
  return TABS.filter((tab) => isAdmin || !tab.adminOnly).map((tab) => ({
    key: tab.key,
    label: tab.label,
    href: `/merchants/${merchantId}${tab.segment}`,
  }));
}

/** "Rep 40% · Company 60%", or "No rate set". */
export function rateSummary(rep: number | null, company: number | null): string {
  if (rep === null) return "No rate set";
  return `Rep ${formatPct(rep)} · Company ${formatPct(company ?? 100 - Number(rep))}`;
}

const dollars = (n: number) => `$${n.toFixed(2)}`;

/**
 * What the rate does, beside the Split control (design §2.4): the worked
 * example on a $100 residual, when it applies, and the live override that
 * comes out of it (or out of the company's share).
 */
export function rateEffectText(
  rate: number | null,
  liveOverride: Pick<MerchantOverride, "override_pct" | "funded_by"> | null,
): string[] {
  const lines: string[] = [];
  if (rate === null) {
    lines.push("No rate is set. A committed residual for this MID pays the rep nothing until one is.");
  } else {
    const rep = Number(rate);
    lines.push(`On a $100 residual: the rep side gets ${dollars(rep)}, the company ${dollars(100 - rep)}.`);
  }
  lines.push(
    "Applies from the next month committed. Committed months are unchanged until replaced; a replace pays the whole month again at the rate at that moment. Months marked paid never change.",
  );
  if (liveOverride) {
    const pct = formatPct(liveOverride.override_pct);
    lines.push(
      liveOverride.funded_by === "company"
        ? `An override of ${pct} is paid out of the company's share.`
        : `An override of ${pct} comes out of this rate.`,
    );
  }
  return lines;
}

const ACTION_LABELS: Record<string, string> = {
  move_merchant: "Moved to another rep",
  record_reassigned: "Owner changed",
  set_merchant_processor: "Processor changed",
  set_merchant_status: "Status changed",
  set_merchant_split: "Rate changed",
  merchant_mid_changed: "MID changed",
  approve_pre_app: "Created from a pre-app",
  cross_agent_insert: "Created by an admin",
  cross_agent_update: "Edited by an admin",
  cross_agent_delete: "Deleted by an admin",
  set_merchant_rep_share: "Shared account set",
  end_merchant_rep_share: "Shared account ended",
  cancel_merchant_rep_share: "Shared account cancelled",
  set_merchant_override: "Override set",
  end_merchant_override: "Override ended",
  cancel_merchant_override: "Override cancelled",
  set_override_funding: "Who pays the override changed",
};

/** An audit action as a person reads it; an unknown one keeps its own words. */
export function activityLabel(action: string): string {
  return ACTION_LABELS[action] ?? action.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

export type ActivityRow = {
  id: number;
  actor_id: string | null;
  action: string;
  table_name: string | null;
  row_id: string | null;
  detail: string | null;
  created_at: string | null;
};

/**
 * The merchant's audit rows, matched on the (table_name, row_id) PAIR (the
 * lead timeline's rule: ids collide across tables), newest first in a total
 * order -- the instant, then the id.
 */
export function merchantActivity(
  rows: readonly ActivityRow[],
  ids: { merchantId: number; shareIds: readonly number[]; overrideIds: readonly number[] },
): ActivityRow[] {
  const keys = new Set([
    `merchants|${ids.merchantId}`,
    ...ids.shareIds.map((id) => `merchant_rep_shares|${id}`),
    ...ids.overrideIds.map((id) => `merchant_overrides|${id}`),
  ]);
  const seen = new Set<number>();
  return rows
    .filter((row) => {
      if (seen.has(row.id) || !keys.has(`${row.table_name}|${row.row_id}`)) return false;
      seen.add(row.id);
      return true;
    })
    .sort((a, b) => {
      const at = (a.created_at ?? "").localeCompare(b.created_at ?? "");
      return at !== 0 ? -at : b.id - a.id;
    });
}
