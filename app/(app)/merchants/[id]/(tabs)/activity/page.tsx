import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { formatDateTime, formatText } from "@/lib/format";
import { resolveProfileNames } from "@/lib/annotations-data";
import { loadAdminMerchantPage } from "@/lib/merchant-detail-data";
import { activityLabel, merchantActivity, type ActivityRow } from "@/lib/merchant-detail";
import { TabFallback } from "@/components/merchant-field";

/**
 * Activity (design §2.2, phase 2c): admin only (audit_log is admin-SELECT, so
 * a rep's tab would always be empty -- absent instead, and a 404).
 *
 * The audit rows for this merchant -- moves, processor and status changes with
 * their reasons, rate and MID changes, cross-agent edits -- plus its shared
 * accounts' and overrides' rows, each read by its (table_name, row_id) PAIR
 * and re-checked by merchantActivity(), newest first.
 */
const COLUMNS = "id, actor_id, action, table_name, row_id, detail, created_at";

async function Activity({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();

  // The share and override ids need only the id in the URL, so they are read
  // beside the merchant rather than after it. loadAdminMerchantPage() still
  // decides (a 404 for a bad id, a rep, or a merchant RLS hides) before anything
  // renders, and both tables are admin-SELECT, so a rep's reads return nothing.
  const merchantId = Number(id);
  const [{ merchant }, shares, overrides] = await Promise.all([
    loadAdminMerchantPage(id),
    supabase.from("merchant_rep_shares").select("id").eq("merchant_id", merchantId),
    supabase.from("merchant_overrides").select("id").eq("merchant_id", merchantId),
  ]);
  const shareIds = ((shares.data ?? []) as { id: number }[]).map((s) => s.id);
  const overrideIds = ((overrides.data ?? []) as { id: number }[]).map((o) => o.id);

  const reads = [
    // row-cap: one merchant's audit rows
    supabase.from("audit_log").select(COLUMNS).eq("table_name", "merchants").eq("row_id", String(merchant.id)),
    shareIds.length === 0
      ? Promise.resolve({ data: [] })
      // row-cap: the audit rows of one merchant's shares
      : supabase.from("audit_log").select(COLUMNS).eq("table_name", "merchant_rep_shares").in("row_id", shareIds.map(String)),
    overrideIds.length === 0
      ? Promise.resolve({ data: [] })
      // row-cap: the audit rows of one merchant's overrides
      : supabase.from("audit_log").select(COLUMNS).eq("table_name", "merchant_overrides").in("row_id", overrideIds.map(String)),
  ];
  const results = await Promise.all(reads);
  const rows = merchantActivity(
    results.flatMap((r) => (r.data ?? []) as ActivityRow[]),
    { merchantId: merchant.id, shareIds, overrideIds },
  );
  const names = await resolveProfileNames(
    supabase,
    rows.map((r) => r.actor_id).filter((a): a is string => a !== null),
  );

  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">No recorded activity for this merchant.</p>;
  }

  return (
    <ol className="flex flex-col divide-y rounded-xl border bg-card" aria-label="Activity">
      {rows.map((row) => (
        <li key={row.id} className="flex flex-col gap-1 p-4 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="font-medium">{activityLabel(row.action)}</span>
            <span className="text-xs text-muted-foreground">{formatDateTime(row.created_at)}</span>
          </div>
          <span className="text-muted-foreground">
            {/* A null actor is a service-role write (an import, a fixture). */}
            by {row.actor_id === null ? "the system" : formatText(names.get(row.actor_id) ?? "someone no longer listed")}
          </span>
          {row.detail && <p className="break-words">{row.detail}</p>}
        </li>
      ))}
    </ol>
  );
}

export default function MerchantActivityPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TabFallback />}>
      <Activity params={params} />
    </Suspense>
  );
}
