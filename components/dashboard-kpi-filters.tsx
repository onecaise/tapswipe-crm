"use client";

import Link from "next/link";
import { useState } from "react";

import {
  KPI_COMPARES,
  KPI_COMPARE_LABELS,
  KPI_PERIODS,
  KPI_PERIOD_LABELS,
  type KpiParams,
} from "@/lib/dashboard-kpis";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const SELECT = cn(
  "flex h-9 w-full min-w-[9rem] rounded-md border border-input bg-card px-3 py-1 text-base transition-colors",
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:text-sm",
);

/**
 * The KPI filter row: Period (with From/To for Custom), Compare to, Agent
 * (admins in Everyone mode) and Processor. A plain GET form like every other
 * filter here, so it works without JavaScript and the view lives in the URL;
 * the only script is showing the two date fields while Custom is chosen.
 *
 * The Agent select writes ?rep= -- the SAME parameter as the lead board's Rep
 * filter -- so the cards, the record strip and the board always describe one
 * person. The board's own stage rides along.
 */
export function DashboardKpiFilters({
  params,
  agents,
  agentValue,
  processors,
  stage,
}: {
  params: KpiParams;
  /** Null hides the Agent filter (a rep, or an admin in My accounts). */
  agents: { value: string; label: string }[] | null;
  agentValue: string | null;
  processors: { value: string; label: string }[];
  stage: string;
}) {
  const [period, setPeriod] = useState(params.period);

  return (
    <form
      method="get"
      action="/dashboard"
      className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4"
      aria-label="Dashboard filters"
      data-testid="kpi-filters"
    >
      <div className="grid gap-1.5">
        <Label htmlFor="kpi-period" className="text-xs text-muted-foreground">
          Period
        </Label>
        <select
          id="kpi-period"
          name="period"
          className={SELECT}
          value={period}
          onChange={(e) => setPeriod(e.target.value as KpiParams["period"])}
        >
          {KPI_PERIODS.map((p) => (
            <option key={p} value={p}>
              {KPI_PERIOD_LABELS[p]}
            </option>
          ))}
        </select>
      </div>

      {period === "custom" && (
        <>
          <div className="grid gap-1.5">
            <Label htmlFor="kpi-from" className="text-xs text-muted-foreground">
              From
            </Label>
            <Input id="kpi-from" name="from" type="date" defaultValue={params.from ?? ""} required className="h-9" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="kpi-to" className="text-xs text-muted-foreground">
              To
            </Label>
            <Input id="kpi-to" name="to" type="date" defaultValue={params.to ?? ""} required className="h-9" />
          </div>
        </>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="kpi-compare" className="text-xs text-muted-foreground">
          Compare to
        </Label>
        <select id="kpi-compare" name="compare" className={SELECT} defaultValue={params.compare}>
          {KPI_COMPARES.map((c) => (
            <option key={c} value={c}>
              {KPI_COMPARE_LABELS[c]}
            </option>
          ))}
        </select>
      </div>

      {agents !== null && (
        <div className="grid gap-1.5">
          <Label htmlFor="kpi-rep" className="text-xs text-muted-foreground">
            Agent
          </Label>
          <select id="kpi-rep" name="rep" className={SELECT} defaultValue={agentValue ?? ""}>
            <option value="">All agents</option>
            {agents.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="kpi-processor" className="text-xs text-muted-foreground">
          Processor
        </Label>
        <select id="kpi-processor" name="processor" className={SELECT} defaultValue={params.processor ?? ""}>
          <option value="">All processors</option>
          {processors.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      {stage !== "new" && <input type="hidden" name="stage" value={stage} />}

      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="outline" className="min-h-9">
          Apply
        </Button>
        <Link href="/dashboard" className="text-sm text-muted-foreground underline underline-offset-4">
          Reset
        </Link>
      </div>
    </form>
  );
}
