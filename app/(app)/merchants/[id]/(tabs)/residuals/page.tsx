import Link from "next/link";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { PAYOUT_ROW_COLUMNS, type PayoutRow } from "@/lib/payouts";
import { formatMoney, formatPct, formatPeriod, formatText, periodParam } from "@/lib/format";
import { loadOverrideViews, overrideIdsOf, overrideLineLabel } from "@/lib/overrides";
import { resolveProfileNames } from "@/lib/annotations-data";
import { loadMerchantPage } from "@/lib/merchant-detail-data";
import { ListTable, type ListColumn } from "@/components/list-table";
import { StatusBadge } from "@/components/status-badge";
import { TabFallback } from "@/components/merchant-field";

/**
 * Residuals and payouts (design §2.2, decision 8, phase 2c).
 *
 * A REP sees exactly what rep_payout_rows' policy shows them for this
 * merchant: their own committed lines, override debits labelled exactly as
 * their statement labels them (overrideLineLabel via my_override_recipients()).
 * A company-funded override has no debit line, so they see nothing of it, as
 * on the statement. No paid state: payout_period_closures is admin-only.
 *
 * An ADMIN sees every line for the merchant, with the rep, the share role,
 * and each processor-month's paid state, linking to /payouts/[period].
 *
 * The ledger holds committed lines only (a review batch's rows are staging,
 * in rep_payout_import_rows), so nothing here filters by batch status.
 */

type Line = PayoutRow & { label: string; rep: string | null; paid: string | null };

async function Residuals({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant, profile, isAdmin } = await loadMerchantPage(id);
  const supabase = await createClient();

  // By the merchant's id, or its MID for lines matched before merchant_id was
  // recorded. MIDs are 6-20 letters or digits, so the filter text is safe.
  // row-cap: one merchant's lines: a few a month
  let query = supabase.from("rep_payout_rows").select(PAYOUT_ROW_COLUMNS);
  query =
    merchant.mid && /^[A-Za-z0-9]{1,40}$/.test(merchant.mid)
      ? query.or(`merchant_id.eq.${merchant.id},mid.eq.${merchant.mid}`)
      : query.eq("merchant_id", merchant.id);
  const { data, error } = await query
    .order("period", { ascending: false })
    .order("processor", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    return <p className="text-sm text-destructive">Could not load residuals: {error.message}</p>;
  }
  const rows = (data ?? []) as PayoutRow[];

  // The override names, and an admin's rep names and paid months, each need
  // only the rows, so all three reads run together.
  const adminReads = isAdmin && rows.length > 0;
  const periods = [...new Set(rows.map((r) => r.period))];
  const [views, people, closures] = await Promise.all([
    loadOverrideViews(supabase, isAdmin, overrideIdsOf(rows)),
    adminReads
      ? resolveProfileNames(supabase, [...new Set(rows.map((r) => r.agent_id))])
      : new Map<string, string>(),
    adminReads
      ? supabase.from("payout_period_closures").select("period, processor, closed_at").in("period", periods)
      : null,
  ]);
  const names = people;
  const paidAt = new Map<string, string>();
  for (const c of (closures?.data ?? []) as { period: string; processor: string; closed_at: string }[]) {
    paidAt.set(`${c.processor}|${c.period}`, c.closed_at);
  }

  const lines: Line[] = rows.map((row) => ({
    ...row,
    label:
      row.line_kind === "override"
        ? overrideLineLabel(row, views.get(row.override_id ?? -1), isAdmin)
        : row.line_kind === "adjustment"
          ? `Adjustment${row.adjustment_note ? `: ${row.adjustment_note}` : ""}`
          : row.share_role === "secondary"
            ? "Residual (shared, partner)"
            : row.share_role === "primary"
              ? "Residual (shared, signer)"
              : "Residual",
    rep: isAdmin ? (names.get(row.agent_id) ?? null) : null,
    paid: isAdmin ? (paidAt.get(`${row.processor}|${row.period}`) ?? null) : null,
  }));

  const monthHref = (row: Line) =>
    isAdmin
      ? `/payouts/${periodParam(row.period)}`
      : `/payouts/${periodParam(row.period)}/summary/${profile.id}`;

  const columns: ListColumn<Line>[] = [
    {
      header: "Month",
      primary: true,
      cell: (row) => (
        <Link href={monthHref(row)} className="underline underline-offset-4">
          {formatPeriod(row.period)}
        </Link>
      ),
    },
    { header: "Processor", cell: (row) => formatText(row.processor) },
    { header: "Line", cell: (row) => row.label },
    ...(isAdmin ? [{ header: "Rep", cell: (row: Line) => formatText(row.rep) }] : []),
    { header: "Volume", className: "tabular-nums", cell: (row) => formatMoney(row.volume) },
    { header: "Residual", className: "tabular-nums", cell: (row) => formatMoney(row.residual_income) },
    { header: "Rate", className: "tabular-nums", cell: (row) => formatPct(row.rep_split_pct === null ? null : Number(row.rep_split_pct)) },
    { header: "Payout", className: "tabular-nums font-medium", cell: (row) => formatMoney(row.rep_payout) },
    ...(isAdmin
      ? [
          {
            header: "Paid",
            cell: (row: Line) =>
              row.paid ? (
                <StatusBadge intent="success">paid</StatusBadge>
              ) : (
                <StatusBadge intent="neutral">not marked paid</StatusBadge>
              ),
          },
        ]
      : []),
  ];

  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        {isAdmin
          ? "Every committed line for this merchant, newest month first."
          : "Your committed lines for this merchant, as your statement shows them."}
      </p>
      <ListTable
        columns={columns}
        rows={lines}
        rowKey={(row) => row.id}
        emptyMessage="No committed residuals for this merchant yet."
      />
    </section>
  );
}

export default function MerchantResidualsPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TabFallback />}>
      <Residuals params={params} />
    </Suspense>
  );
}
