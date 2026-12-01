import Link from "next/link";
import { notFound } from "next/navigation";
import { Fragment, Suspense } from "react";
import { ArrowLeftIcon } from "lucide-react";

import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { fetchAllPages } from "@/lib/fetch-all";
import {
  EMPTY,
  formatMoney,
  formatPct,
  formatPeriod,
  formatText,
  periodParam,
} from "@/lib/format";
import {
  PAYOUT_ROW_COLUMNS,
  PAYOUT_SHARE_ADMIN_COLUMNS,
  isPartnerLine,
  parsePeriodParam,
  payoutTotals,
  payoutMonthLabel,
  splitPayoutLines,
  type PayoutRow,
} from "@/lib/payouts";
import {
  loadAdminShareViews,
  loadOwnShareViews,
  type AdminShareView,
  type OwnShareView,
} from "@/lib/rep-shares";
import { loadOverrideViews, overrideIdsOf } from "@/lib/overrides";
import { PayoutAdjustments } from "@/components/payout-adjustments";
import {
  PayoutFilterRow,
  PayoutMonthProvider,
  PayoutMonthToolbar,
  PayoutRepGroup,
} from "@/components/payout-month-ledger";
import { PayoutMonthPaid } from "@/components/payout-month-paid";
import { PayoutOverrides } from "@/components/payout-overrides";
import { PageHeader } from "@/components/page-header";
import { PageShell } from "@/components/page-shell";
import { PayoutExportButton } from "@/components/payout-export-button";
import { PayoutPeriodDelete } from "@/components/payout-period-delete";
import { StatCard } from "@/components/stat-card";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

/**
 * One period's ledger, grouped by rep.
 *
 * Role-aware through RLS rather than through a branch here: an admin's query
 * returns every rep's rows and a rep's returns their own, so the grouping code is
 * the same and a rep simply gets one group.
 *
 * Read-only for every role, admins included (20261102140000): a committed line
 * is never edited. A fix is a replace of the processor-month until it is
 * marked paid, or an adjustment line after (/payouts). The `isAdmin` branches
 * below are about what is SHOWN -- both parties of a shared account, the
 * per-processor delete -- never about editing.
 */

type Rep = { id: string; full_name: string; agent_number: string | null };

type Group = {
  agentId: string;
  rep: Rep | undefined;
  rows: PayoutRow[];
};

function groupByAgent(rows: PayoutRow[], reps: Map<string, Rep>): Group[] {
  const byAgent = new Map<string, PayoutRow[]>();

  for (const row of rows) {
    const existing = byAgent.get(row.agent_id);
    if (existing) {
      existing.push(row);
    } else {
      byAgent.set(row.agent_id, [row]);
    }
  }

  return [...byAgent.entries()]
    .map(([agentId, group]) => ({
      agentId,
      rep: reps.get(agentId),
      rows: group,
    }))
    // By rep name, so an admin reading a long period gets a stable order rather
    // than whatever the processor's file happened to be sorted by.
    .sort((a, b) =>
      (a.rep?.full_name ?? "").localeCompare(b.rep?.full_name ?? ""),
    );
}

/** The month's import lines counted per processor (NULL: before processors were recorded). */
function processorsIn(rows: PayoutRow[]): [string | null, number][] {
  const counts = new Map<string | null, number>();
  for (const row of rows) {
    if (row.line_kind !== "import") continue;
    counts.set(row.processor, (counts.get(row.processor) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => (a ?? "").localeCompare(b ?? ""));
}

async function PeriodLedger({
  params,
}: {
  params: Promise<{ period: string }>;
}) {
  const { period: periodSegment } = await params;
  const period = parsePeriodParam(periodSegment);

  // A malformed segment is a 404, not a fallback to some default period. Showing
  // one month's figures under another month's URL is the kind of wrong that gets
  // paid out before anyone notices.
  if (period === null) notFound();

  const profile = await requireUser();
  const isAdmin = profile.role === "admin";
  const supabase = await createClient();

  // The share snapshot (both parties' figures and the account residual) is
  // asked for on an admin's read only. A rep's own share comes from
  // my_share_partners() below, so nothing on a rep's render can show the
  // partner's (docs/design/residual-splits.md §8).
  //
  // The processor-months strip needs only the period, so an admin's three
  // reads for it start now, beside the ledger, rather than after it.
  const statusesPromise = isAdmin ? loadProcessorStatuses(supabase, period) : null;

  // Paged: one month passes PostgREST's 1,000-row cap once the company has
  // that many merchant and override lines in it (docs/claude/row-cap-sweep.md).
  // id ends the order so no line repeats or drops between pages.
  const { data, error } = await fetchAllPages((from, to) =>
    supabase
      .from("rep_payout_rows")
      .select(
        isAdmin
          ? `${PAYOUT_ROW_COLUMNS}, ${PAYOUT_SHARE_ADMIN_COLUMNS}`
          : PAYOUT_ROW_COLUMNS,
      )
      .eq("period", period)
      .order("mid", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );

  if (error) {
    return (
      <p className="text-sm text-destructive">
        Could not load this period: {error.message}
      </p>
    );
  }

  const rows = (data ?? []) as unknown as PayoutRow[];

  // No rows the caller may see and no rows at all are deliberately the same
  // answer. Distinguishing them would turn this URL into an oracle for which
  // periods exist and how much other reps earned in them — the same reasoning the
  // merchants detail page gives for 404-over-403.
  if (rows.length === 0) notFound();

  // Everything below needs only the rows (or the period), not each other, so
  // the four reads run together: rep names, shares, override recipients and
  // the processor-months strip. Each one's result is used exactly as when they
  // ran one after another.
  const agentIds = [...new Set(rows.map((row) => row.agent_id))];

  // Shared lines (phase 7). An admin sees both parties and both figures; a
  // rep sees the partner's name and their own share, from my_share_partners()
  // -- the only path a rep has to either.
  const shareIds = [
    ...new Set(
      rows.map((row) => row.rep_share_id).filter((id): id is number => id !== null),
    ),
  ];

  const [{ data: repData, error: repError }, adminShares, ownShares, overrideViews, statuses] =
    await Promise.all([
      supabase.from("profiles").select("id, full_name, agent_number").in("id", agentIds),
      isAdmin
        ? loadAdminShareViews(supabase, shareIds)
        : Promise.resolve(new Map<number, AdminShareView>()),
      isAdmin
        ? Promise.resolve(new Map<number, OwnShareView>())
        : loadOwnShareViews(supabase, false, profile.id, shareIds),
      // Override lines (20261102120000): who receives each one. An admin reads
      // the table; a rep reads my_override_recipients(), which names the
      // recipient of their own debits only (memo A4c).
      loadOverrideViews(supabase, isAdmin, overrideIdsOf(rows)),
      // The processor-months strip, for an admin only: the same three reads
      // /payouts makes, scoped to this month. rep_payout_batches and
      // payout_period_closures are admin-SELECT, so a rep's query would return
      // nothing anyway; the strip is simply not asked for.
      statusesPromise,
    ]);

  // Surfaced rather than swallowed. This error was discarded, and the failure it
  // produced was silent and wrong-looking rather than absent: an empty map makes
  // every group render "Unknown rep" with an em-dash agent number, which reads as
  // corrupted data on a page about who gets paid. The rows are still correct and
  // still worth showing, so this is a banner above them rather than a thrown
  // error — but it has to say so.
  const reps = new Map<string, Rep>(
    ((repData ?? []) as Rep[]).map((rep) => [rep.id, rep]),
  );

  const groups = groupByAgent(rows, reps);
  const overall = payoutTotals(rows);

  // One rep (a rep reading their own month) opens expanded; several start
  // collapsed, so one rep's 80 lines no longer push the others down.
  const openByDefault = groups.length === 1;

  return (
    <div className="flex flex-col gap-6">
      {repError !== null && (
        <p className="text-sm text-destructive">
          Rep names could not be loaded ({repError.message}). The figures below
          are still this period&rsquo;s.
        </p>
      )}
      {/* The header lives inside the boundary because its title comes from the
          period, which is dynamic data — awaiting params in the default export
          would put that access outside the Suspense boundary and cacheComponents
          rejects it at build time. */}
      <PageHeader
        title={formatPeriod(period)}
        action={
          // Not admin-only: the export is scoped by RLS, so a rep exporting
          // gets their own rows. A download only: it is not an import
          // format, and nothing edits a committed line.
          <PayoutExportButton period={period} label="Export XLSX" />
        }
      />

      {isAdmin && (
        <ProcessorMonths period={period} processors={processorsIn(rows)} statuses={statuses} />
      )}

      <div className="grid gap-3 sm:grid-cols-4">
        <StatCard label="Merchants" value={overall.rows} />
        <StatCard label="Volume" value={formatMoney(overall.volume)} />
        <StatCard
          label="Residual income"
          value={formatMoney(overall.residualIncome)}
        />
        <StatCard label="Payout" value={formatMoney(overall.repPayout)} />
      </div>

      <PayoutMonthProvider>
        <PayoutMonthToolbar showBulk={groups.length > 1} />

        <div className="flex flex-col gap-3">
          {groups.map((group) => {
            const totals = payoutTotals(group.rows);
            // Merchant lines in the table; override lines and adjustment lines
            // each in their own block under it. A rep can hold only adjustments
            // in a month nobody has imported yet, and a recipient only overrides.
            const { imports, overrides, adjustments } = splitPayoutLines(group.rows);
            const name = group.rep?.full_name ?? "Unknown rep";
            const agentNumber = group.rep?.agent_number ?? EMPTY;

            return (
              <PayoutRepGroup
                key={group.agentId}
                name={name}
                agentNumber={agentNumber}
                repText={`${name} ${agentNumber}`}
                lineTexts={[...imports, ...overrides].map(lineText)}
                defaultOpen={openByDefault}
                summary={
                  <RepSummary
                    totals={totals}
                    summaryHref={`/payouts/${periodParam(period)}/summary/${group.agentId}`}
                  />
                }
              >
                {imports.length > 0 && (
                  <MerchantLines
                    lines={imports}
                    isAdmin={isAdmin}
                    adminShares={adminShares}
                    ownShares={ownShares}
                  />
                )}

                <PayoutOverrides
                  lines={overrides}
                  views={overrideViews}
                  repName={name === "Unknown rep" ? "this rep" : name}
                  isAdmin={isAdmin}
                />

                <PayoutAdjustments
                  lines={adjustments}
                  repName={name === "Unknown rep" ? "this rep" : name}
                />
              </PayoutRepGroup>
            );
          })}
        </div>
      </PayoutMonthProvider>
    </div>
  );
}

/** What the filter matches a line by: its MID and merchant name. */
function lineText(row: PayoutRow): string {
  return `${row.mid ?? ""} ${row.merchant_name ?? ""}`;
}

/**
 * A rep's row: the counts the old section header carried, the payout total,
 * and the statement link. Every figure is payoutTotals(group.rows), exactly
 * as before; only the layout changed.
 */
function RepSummary({
  totals,
  summaryHref,
}: {
  totals: ReturnType<typeof payoutTotals>;
  summaryHref: string;
}) {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return (
    <div
      data-testid="payout-rep-summary"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground lg:justify-end"
    >
      <span>{plural(totals.rows, "merchant")}</span>
      {totals.overrides > 0 && <span>{plural(totals.overrides, "override line")}</span>}
      {totals.adjustments > 0 && <span>{plural(totals.adjustments, "adjustment")}</span>}
      {totals.unfilled > 0 && (
        <StatusBadge intent="warning">{totals.unfilled} with no figure</StatusBadge>
      )}
      {/* Above the row's disclosure button (its ::after covers the row). */}
      <Link href={summaryHref} className="relative z-10 underline underline-offset-4">
        Payout summary
      </Link>
      <span className="ml-auto text-base font-semibold text-foreground tabular-nums lg:ml-0">
        <Money value={totals.repPayout} />
      </span>
    </div>
  );
}

/** A rep's merchant lines: the same eight columns and share markers as before. */
function MerchantLines({
  lines,
  isAdmin,
  adminShares,
  ownShares,
}: {
  lines: readonly PayoutRow[];
  isAdmin: boolean;
  adminShares: Map<number, AdminShareView>;
  ownShares: Map<number, OwnShareView>;
}) {
  return (
    // No card of its own: the rep's card is the border. It still scrolls
    // sideways inside itself on a narrow screen, never the page.
    <div className="relative -mx-4 w-auto overflow-x-auto">
      <table className="w-full caption-bottom text-sm">
        <TableHeader>
          <TableRow>
            <TableHead>MID</TableHead>
            <TableHead>Merchant</TableHead>
            <TableHead>Volume</TableHead>
            <TableHead>Avg ticket</TableHead>
            <TableHead>Total cost</TableHead>
            <TableHead>Residual income</TableHead>
            <TableHead>Split</TableHead>
            <TableHead>Payout</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lines.map((row) => (
            <Fragment key={row.id}>
              <PayoutFilterRow text={lineText(row)}>
                <TableCell className="font-mono text-xs">{row.mid}</TableCell>
                <TableCell>
                  {/* CAPPED AND TRUNCATED, and this is load-bearing rather
                      than cosmetic. TableCell sets whitespace-nowrap, a
                      column is as wide as its widest cell, and merchant_name
                      is free text straight out of a processor's spreadsheet
                      — so one long trading name stretched this column past
                      the viewport and pushed all six money columns out of
                      the horizontally-scrolling container. `title` keeps the
                      full name reachable; the MID beside it is the row's real
                      identity anyway.

                      Links through only when the MID matched a merchant
                      record; an unmatched MID renders as plain text rather
                      than a dead link. A partner cannot open the merchant
                      (design §8: no RLS widening), so on a rep's page the
                      partner's line names it as plain text too. */}
                  <span
                    className="block max-w-[22ch] truncate"
                    title={row.merchant_name ?? undefined}
                  >
                    {row.merchant_id === null || (!isAdmin && isPartnerLine(row)) ? (
                      formatText(row.merchant_name)
                    ) : (
                      <Link
                        href={`/merchants/${row.merchant_id}`}
                        className="underline underline-offset-4"
                      >
                        {formatText(row.merchant_name)}
                      </Link>
                    )}
                  </span>
                </TableCell>
                <TableCell>{formatMoney(row.volume)}</TableCell>
                <TableCell>{formatMoney(row.average_ticket)}</TableCell>
                <TableCell>
                  <Money value={row.total_cost} />
                </TableCell>
                <TableCell>
                  <Money value={row.residual_income} />
                </TableCell>
                <TableCell>{formatPct(row.rep_split_pct)}</TableCell>
                <TableCell className="font-medium">
                  <Money value={row.rep_payout} />
                </TableCell>
              </PayoutFilterRow>
              {row.rep_share_id !== null && (
                // A full-width row under the shared line rather than more
                // text in its cells: the cells are nowrap and the money
                // columns must stay on screen (the long-name bug), while
                // this row wraps freely.
                <PayoutFilterRow
                  text={lineText(row)}
                  className="hover:bg-transparent"
                  testId="payout-share-marker"
                >
                  <TableCell
                    colSpan={8}
                    className="whitespace-normal pt-0 text-xs text-muted-foreground"
                  >
                    {isAdmin ? (
                      <AdminShareMarker row={row} share={adminShares.get(row.rep_share_id)} />
                    ) : (
                      <RepShareMarker row={row} view={ownShares.get(row.rep_share_id)} />
                    )}
                  </TableCell>
                </PayoutFilterRow>
              )}
            </Fragment>
          ))}
        </TableBody>
      </table>
    </div>
  );
}

type ProcessorStatus = { batchId: number; closedAt: string | null; staleOverrides: number };

/**
 * The month's committed batches, closures and pending funding changes, per
 * processor: the same three reads /payouts makes, filtered to one month.
 */
async function loadProcessorStatuses(
  supabase: Awaited<ReturnType<typeof createClient>>,
  period: string,
): Promise<{ byProcessor: Map<string, ProcessorStatus>; error: string | null }> {
  const [batches, closures, pending] = await Promise.all([
    supabase
      .from("rep_payout_batches")
      .select("id, processor")
      .eq("status", "committed")
      .eq("period", period),
    supabase.from("payout_period_closures").select("processor, closed_at").eq("period", period),
    supabase.rpc("override_funding_pending"),
  ]);
  const error = batches.error ?? closures.error ?? pending.error;
  const byProcessor = new Map<string, ProcessorStatus>();
  if (error) return { byProcessor, error: error.message };

  const closed = new Map(
    ((closures.data ?? []) as { processor: string; closed_at: string }[]).map((c) => [c.processor, c.closed_at]),
  );
  const stale = new Map(
    ((pending.data ?? []) as { processor: string; period: string; override_count: number }[])
      .filter((p) => p.period === period)
      .map((p) => [p.processor, Number(p.override_count)]),
  );
  for (const batch of (batches.data ?? []) as { id: number; processor: string }[]) {
    byProcessor.set(batch.processor, {
      batchId: batch.id,
      closedAt: closed.get(batch.processor) ?? null,
      staleOverrides: stale.get(batch.processor) ?? 0,
    });
  }
  return { byProcessor, error: null };
}

/**
 * The one place for the month's actions, admin only: each processor in the
 * month with its status and its actions — Mark paid or Reopen
 * (PayoutMonthPaid, as on /payouts) and Delete (PayoutPeriodDelete). A
 * processor with lines but no committed batch (seeded before batches were
 * recorded) has only Delete.
 */
function ProcessorMonths({
  period,
  processors,
  statuses,
}: {
  period: string;
  processors: [string | null, number][];
  statuses: { byProcessor: Map<string, ProcessorStatus>; error: string | null } | null;
}) {
  if (processors.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {statuses?.error && (
        <p className="text-sm text-destructive">
          Could not load the month&rsquo;s paid state: {statuses.error}
        </p>
      )}
      <ul className="flex flex-col divide-y rounded-xl border bg-card" aria-label="Processor months">
        {processors.map(([processor, count]) => {
          const status = processor === null ? undefined : statuses?.byProcessor.get(processor);
          return (
            <li
              key={processor ?? ""}
              data-testid="month-processor"
              className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-1.5">
                <span className="text-sm font-medium">
                  {processor ?? "No processor recorded"}
                  {status && (
                    <Link
                      href={`/payouts/import/${status.batchId}`}
                      className="ml-2 font-normal text-muted-foreground underline underline-offset-4"
                    >
                      import #{status.batchId}
                    </Link>
                  )}
                </span>
                {status && processor !== null && (
                  <PayoutMonthPaid
                    period={period}
                    processor={processor}
                    label={payoutMonthLabel(processor, period)}
                    closedAt={status.closedAt}
                    staleOverrides={status.staleOverrides}
                  />
                )}
              </div>
              {/* One delete per processor in the month: a file is one
                  processor's, and delete_payout_period deletes that
                  processor's import lines only (adjustments stay). */}
              <PayoutPeriodDelete period={period} processor={processor} rowCount={count} />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * Under a shared line, for an admin: both parties and both figures and the
 * account residual, read-only (the file sets it at commit). The partner's line
 * says where its figures come from.
 */
function AdminShareMarker({
  row,
  share,
}: {
  row: PayoutRow;
  share: AdminShareView | undefined;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="min-w-0 break-words">
        <span className="font-medium text-foreground">Shared</span>
        {" · "}
        {share?.primary_name ?? "Signer"} {formatPct(row.primary_rep_pct ?? null)}
        {" / "}
        {share?.secondary_name ?? "Partner"} {formatPct(row.secondary_rep_pct ?? null)}
        {" · account residual "}
        {formatMoney(row.account_residual_income ?? null)}
        {isPartnerLine(row) &&
          " · Partner's line: its residual and split follow the signer's line."}
      </p>
    </div>
  );
}

/**
 * Under a shared line, for the rep it belongs to: the partner's name and
 * their own share. Nothing else is available to render -- `view` is what
 * my_share_partners() returned.
 */
function RepShareMarker({
  row,
  view,
}: {
  row: PayoutRow;
  view: OwnShareView | undefined;
}) {
  return (
    <p className="min-w-0 break-words">
      <span className="font-medium text-foreground">Shared account</span>
      {view && (
        <>
          {" with "}
          {view.partner_name} · your share {formatPct(view.own_rep_pct)}
        </>
      )}
      {isPartnerLine(row) && " · The account's volume is reported on the signer's line."}
    </p>
  );
}

/**
 * A money cell that marks a negative.
 *
 * `destructive`, not a status colour: the status palette is for state
 * vocabularies, and a clawback is a value rather than a state. It is also not a
 * badge — every figure in these columns is money, so only the sign needs to stand
 * out.
 */
function Money({ value }: { value: number | null }) {
  const negative = value !== null && value < 0;
  return (
    <span className={negative ? "text-destructive" : undefined}>
      {formatMoney(value)}
    </span>
  );
}

export default function PeriodPage({
  params,
}: {
  params: Promise<{ period: string }>;
}) {
  // params is passed down unawaited on purpose. Awaiting it here would put
  // dynamic data access outside the Suspense boundary, which cacheComponents
  // rejects at build time — the same shape the merchants detail page uses, and
  // the reason PageHeader is rendered by the child rather than here.
  return (
    <PageShell width="list">
      <Button asChild variant="ghost" size="sm" className="self-start">
        <Link href="/payouts">
          <ArrowLeftIcon size={16} />
          All periods
        </Link>
      </Button>

      <Suspense
        fallback={
          <p className="text-sm text-muted-foreground">Loading period…</p>
        }
      >
        <PeriodLedger params={params} />
      </Suspense>
    </PageShell>
  );
}
