# Dashboard KPI cards (Part C, Dec 2026)

The eight cards on `/dashboard`, each defined exactly: formula, source, month.
The same definitions are in each card's tooltip (`KPI_DEFINITIONS` in
`lib/dashboard-kpis.ts`). Everything is summed in Postgres by three **security
invoker** functions, so each caller's own RLS decides what is counted — a rep
sees their own book, an admin the company (or one agent with the Agent filter,
or their own book in "My accounts"). Nothing reads ledger lines into the app.

| Function | Migration | Returns |
| --- | --- | --- |
| `kpi_residual_months(agent, processor)` | `20261204140000`, rules corrected by `20261204151000` (uses `ledger_baseline_month()`, `20261204150000`) | one row per residual month: volume, ISO net, net yield, active, new live, at-risk count and amount, latest line time |
| `kpi_pre_app_months(agent, processor)` | `20261204141000` | one row per submission month: submitted, approved, declined |
| `kpi_ticket_months(agent)` | `20261204142000` | one row per month opened: opened, open now, High/Urgent open now |

The page sums or picks month rows (a few dozen numbers) and divides for the
approval rate. Pinned: `tests/rls/dashboard-kpis.test.ts` (every figure equals
the database's own sum to the cent over 1,300 ledger lines, per scope and filter;
the merchant rules on a hand-built case), `tests/unit/dashboard-kpis.test.ts`,
`e2e/dashboard-kpis.spec.ts`.

## Which month a card uses

- **Residual cards** (Processing volume, ISO Net, Active merchants, Net yield,
  Revenue at risk) use the **latest closed month inside the selected period**: the
  newest month with committed ledger lines whose month overlaps the period. The
  caption names it ("Oct 2026 · latest closed month"), or says "No closed month in
  …" and shows a dash. The comparison is the latest closed month inside the
  comparison period. A committed ledger month is "closed" here; Mark paid is not
  required (an unpaid month can still be replaced, and the figure follows it).
- **New live merchants** uses every closed month inside the period.
- **Approval rate** uses the calendar period (by submission date).
- **Open support tickets** is a snapshot of now; the period does not apply.

Periods: This month, Last month, Last 3 months (default — residuals arrive after
the month, so "this month" usually has no closed month yet), Last 6 months, Year
to date, Custom. Compare to: the previous period (the same number of whole months
immediately before) or the same dates a year earlier.

Source lines everywhere: `rep_payout_rows` **import** lines only (`line_kind` not
`adjustment` or `override`), exactly as `payout_period_summary()` counts them. A
merchant is `mid_key(mid)`, so a shared account's signer and partner lines are one
merchant. Null figures count as 0.

## The cards

1. **Processing volume** = `sum(volume)` for the month.
2. **ISO Net** = `sum(residual_income)` for the month — the ISO's residual, before
   the rep split.
3. **Active merchants** = merchants with `volume <> 0` or `residual_income <> 0`
   in the month.
4. **Net yield (bps)** = ISO Net ÷ Processing volume × 10,000 for the month; a dash
   when volume is 0.
5. **New live merchants** = merchants whose **first** month with volume or residual
   other than zero is a closed month inside the period — **except the baseline**:
   the earliest committed month on the system (`ledger_baseline_month()`,
   `20261204150000`) counts nobody as new, because every merchant already live
   when the CRM's residuals begin has that month as its first and the CRM cannot
   know since when. The baseline is the system's month, not the caller's (a rep who
   joined later would otherwise see their whole first book as new); the helper is a
   guarded definer that returns only that one date. Said in the card's tooltip.
6. **Revenue at risk** — the rule, stated on the card: *a merchant is at risk when
   its residual in the latest closed month is more than 30% below its average over
   the three calendar months before it, at a processor that has lines in that
   month* — so a processor whose file has not been imported yet does not flag its
   whole book. The average is over the prior months **the merchant actually has
   lines in**: with one or two, the average of those; with none, it is never
   flagged (`20261204151000`; before that, a missing month counted as $0 and the
   sum was divided by three). A merchant with no line this month counts as $0 this
   month. The figure is Σ(average − this month) over those merchants; the card
   also says how many. A merchant moved to another rep shows as at risk for the old
   owner in a rep's own view.
7. **Approval rate** = approved ÷ (approved + declined) for pre-apps **submitted**
   in the period, by their status today. Still-waiting pre-apps count in neither.
   With none decided it shows "—" and "0 approved · 0 declined". (There is no
   decision date on `pre_apps`, so "decided in the period" is not computable — see
   below.)
8. **Open support tickets** = tickets with `status = 'open'` now — the same rule as
   the record strip's Open tickets, so the two agree — with how many are High or
   Urgent. Sparkline: tickets opened per month.

Sparklines: six months ending at the card's month (residual cards) or at the
period's end (approvals, tickets), plain inline SVG, a gap where a month has no
data. Deltas: percent change against the comparison; green/red by whether up is
good (down is good for Revenue at risk). Filters: Agent (admins, Everyone mode;
writes `?rep=`, the same parameter as the board's Rep filter), Processor (residual
cards and approval rate; tickets have no processor).

## Not built, and the data it would need

- **Past-SLA tickets**: tickets have no SLA, due time or first-response time.
  Needs `support_tickets.due_at` (or an SLA policy per priority) and a
  `closed_at` / `first_response_at`.
- **Approval rate by decision date**: needs `pre_apps.decided_at`, set by
  `approve_pre_app()` / `decline_pre_app()` (today only `audit_log`, which reps
  cannot read, records when).
- **Estimated monthly volume** in the pipeline (summary line, column subtitles,
  "Est. $X/mo" on cards): leads have no estimated-volume field. Needs
  `leads.est_monthly_volume numeric`.
- **Trend of open tickets over time**: needs `closed_at` on tickets to know how
  many were open at a past date; the sparkline shows tickets opened instead.
