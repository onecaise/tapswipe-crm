import { createClient } from "@/lib/supabase/server";
import {
  KPI_COMPARE_LABELS,
  buildKpiCards,
  compareRange,
  dataFreshness,
  dayLabel,
  monthLabel,
  periodRange,
  type KpiParams,
  type PreAppMonthRow,
  type ResidualMonthRow,
  type TicketMonthRow,
} from "@/lib/dashboard-kpis";
import { DashboardKpiFilters } from "@/components/dashboard-kpi-filters";
import { KpiCard } from "@/components/kpi-card";

/**
 * The dashboard's KPI section (Part C, docs/design/dashboard-kpis.md): the
 * filter row, the "Data as of" line and eight cards.
 *
 * Three reads, each one invoker aggregate returning a row per month
 * (kpi_residual_months, kpi_pre_app_months, kpi_ticket_months): the caller's
 * own RLS decides what is summed, so a rep's cards are their own book and an
 * admin's the company's. `agent` is an admin's Agent filter or their "My
 * accounts" id; for a rep it is always null (RLS is their filter). Nothing
 * reads a ledger line.
 */
export async function DashboardKpis({
  params,
  agent,
  agents,
  processors,
  stage,
  today,
}: {
  params: KpiParams;
  agent: string | null;
  /** The Agent filter's options, or null where it is not offered. */
  agents: { value: string; label: string }[] | null;
  processors: { value: string; label: string }[];
  stage: string;
  /** YYYY-MM-DD. */
  today: string;
}) {
  const supabase = await createClient();
  // row-cap: each returns one row per month
  const [residual, preApps, tickets] = await Promise.all([
    supabase.rpc("kpi_residual_months", { agent_id_input: agent, processor_input: params.processor }),
    supabase.rpc("kpi_pre_app_months", { agent_id_input: agent, processor_input: params.processor }),
    supabase.rpc("kpi_ticket_months", { agent_id_input: agent }),
  ]);
  const failed = residual.error ?? preApps.error ?? tickets.error;

  const range = periodRange(params, today);
  const compare = compareRange(range, params.compare);
  const residualRows = (residual.data ?? []) as ResidualMonthRow[];
  const cards = failed
    ? []
    : buildKpiCards({
        residual: residualRows,
        preApps: (preApps.data ?? []) as PreAppMonthRow[],
        tickets: (tickets.data ?? []) as TicketMonthRow[],
        range,
        compare,
      });
  const fresh = dataFreshness(residualRows);

  return (
    <section aria-labelledby="kpi-heading" className="flex flex-col gap-3" data-testid="dashboard-kpis">
      <h2 id="kpi-heading" className="sr-only">
        Key figures
      </h2>
      <DashboardKpiFilters params={params} agents={agents} agentValue={agent} processors={processors} stage={stage} />

      <p className="text-xs text-muted-foreground" data-testid="kpi-freshness">
        {fresh.asOf ? (
          <>
            Data as of <span className="font-medium text-foreground">{dayLabel(fresh.asOf)}</span>
            {fresh.through && (
              <>
                {" "}
                · Residuals through <span className="font-medium text-foreground">{monthLabel(fresh.through)}</span>
              </>
            )}
          </>
        ) : (
          "No residuals imported yet."
        )}
        {" "}
        · {dayLabel(range.from)} – {dayLabel(range.to)}, compared with {dayLabel(compare.from)} – {dayLabel(compare.to)}
      </p>

      {failed ? (
        <p className="text-sm text-destructive">Could not load the key figures: {failed.message}</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="kpi-grid">
          {cards.map((card) => (
            <KpiCard key={card.key} card={card} compareLabel={KPI_COMPARE_LABELS[params.compare]} />
          ))}
        </div>
      )}
    </section>
  );
}
