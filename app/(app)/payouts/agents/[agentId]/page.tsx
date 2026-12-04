import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatMoney, formatPeriod, periodParam } from "@/lib/format";
import { toPeriodSummaries, type PeriodSummaryRow } from "@/lib/payouts";
import { PageHeader } from "@/components/page-header";
import { PageShell } from "@/components/page-shell";
import { StatCard } from "@/components/stat-card";
import { StatusBadge } from "@/components/status-badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One person's residual report: every month they have ledger lines in, with
 * that month's totals and links to their statement and to the month. Opened
 * from the top search box's Users group (Part A, docs/claude/features-decisions.md).
 *
 * ADMIN ONLY, and 404 for anyone else -- never 403, never a redirect that
 * says the page exists (CLAUDE.md: "not yours" and "doesn't exist" look the
 * same). A rep has their own months on /payouts already.
 *
 * The figures come from agent_payout_summary() (20261204122000): one row per
 * month, summed in Postgres, invoker, so the admin's ledger policy decides
 * what is summed. Nothing here reads ledger lines, so PostgREST's 1,000-row
 * cap cannot cut it short. The grand totals add those month rows -- a few
 * dozen numbers, not lines.
 */
async function AgentReport({ params }: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await params;
  const profile = await requireUser();
  if (profile.role !== "admin" || !UUID.test(agentId)) notFound();

  const supabase = await createClient();
  const [person, summary] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, full_name, email, agent_number, role, is_active")
      .eq("id", agentId)
      .maybeSingle(),
    // row-cap: one row per month
    supabase.rpc("agent_payout_summary", { agent_id_input: agentId }),
  ]);

  if (person.error || summary.error) {
    return (
      <p className="text-sm text-destructive">
        Could not load this report: {(person.error ?? summary.error)!.message}
      </p>
    );
  }
  const who = person.data as {
    id: string;
    full_name: string;
    email: string | null;
    agent_number: string | null;
    role: string;
    is_active: boolean;
  } | null;
  if (!who) notFound();

  const months = toPeriodSummaries((summary.data ?? []) as PeriodSummaryRow[]);
  const total = months.reduce(
    (acc, m) => ({
      volume: acc.volume + m.volume,
      residual: acc.residual + m.residualIncome,
      payout: acc.payout + m.repPayout,
    }),
    { volume: 0, residual: 0, payout: 0 },
  );

  return (
    <div className="flex flex-col gap-6" data-testid="agent-report">
      <PageHeader
        title={`${who.full_name} — residuals`}
        subtitle={[
          who.agent_number ? `Agent # ${who.agent_number}` : "No agent number",
          who.email ?? null,
          who.role === "admin" ? "admin" : null,
          who.is_active ? null : "inactive",
        ]
          .filter(Boolean)
          .join(" · ")}
      />

      {months.length === 0 ? (
        <p className="text-sm text-muted-foreground">No residual lines recorded for {who.full_name}.</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard label="Months" value={months.length} />
            <StatCard label="Total payout" value={formatMoney(total.payout)} />
            <StatCard label="Residual income" value={formatMoney(total.residual)} />
          </div>

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead>Merchants</TableHead>
                <TableHead>Volume</TableHead>
                <TableHead>Residual income</TableHead>
                <TableHead>Payout</TableHead>
                <TableHead>Figures</TableHead>
                <TableHead>Statement</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {months.map((m) => (
                <TableRow key={m.period} data-testid="agent-report-month">
                  <TableCell className="font-medium">
                    <Link href={`/payouts/${periodParam(m.period)}`} className="underline underline-offset-4">
                      {formatPeriod(m.period)}
                    </Link>
                  </TableCell>
                  <TableCell>{m.rows}</TableCell>
                  <TableCell>{formatMoney(m.volume)}</TableCell>
                  <TableCell>{formatMoney(m.residualIncome)}</TableCell>
                  <TableCell className="font-medium" data-testid="agent-report-payout">
                    {formatMoney(m.repPayout)}
                  </TableCell>
                  <TableCell>
                    {m.unfilled === 0 ? (
                      <StatusBadge intent="success">complete</StatusBadge>
                    ) : (
                      <StatusBadge intent="warning">{m.unfilled} with no figure</StatusBadge>
                    )}
                  </TableCell>
                  <TableCell>
                    <Link
                      href={`/payouts/${periodParam(m.period)}/summary/${who.id}`}
                      className="underline underline-offset-4"
                    >
                      Statement
                    </Link>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </div>
  );
}

export default function AgentReportPage({ params }: { params: Promise<{ agentId: string }> }) {
  return (
    <PageShell width="list">
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading report…</p>}>
        <AgentReport params={params} />
      </Suspense>
    </PageShell>
  );
}
