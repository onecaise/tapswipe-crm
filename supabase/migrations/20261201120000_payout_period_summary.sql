-- =====================================================================
-- THE PAYOUTS INDEX'S MONTH TOTALS: payout_period_summary() (20261201120000)
-- — docs/claude/row-cap-sweep.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- /payouts listed each month by reading EVERY ledger line through PostgREST
-- and summing in the page's server render. PostgREST stops at max_rows
-- (1000) without saying so, so past a thousand lines the oldest months
-- vanished and the month at the cut was under-counted (perf-audit §5.1:
-- July 2026 $27,491.93 for a true $36,678.73). This returns one row per
-- month instead, summed here, exactly.
--
--   * SECURITY INVOKER (the default, stated): the caller's own
--     rep_payout_rows policy scopes every sum -- an admin's months are the
--     company's, a rep's are their own lines only. No agent filter, no
--     argument: there is nothing to widen. tests/rls/payout-period-summary
--     .test.ts asserts prosecdef is false.
--   * The figures are lib/payouts.ts payoutTotals(), moved into SQL:
--       rows         import lines (not adjustments, not overrides)
--       adjustments  adjustment lines;  overrides  override lines
--       volume, residual_income   import lines only, null as 0
--       rep_payout   every line (the generated column; null as 0)
--       unfilled     import lines with no residual_income or no rep_split_pct
--     numeric, unrounded: the page rounds at the cent for display.
--   * One row per month, newest first: under max_rows for 83 years.
--   * Read-only (stable, sql). search_path pinned; revoke from PUBLIC and
--     anon; EXECUTE for authenticated and service_role.
-- =====================================================================
create function payout_period_summary()
returns table (
  period date,
  rows bigint,
  adjustments bigint,
  overrides bigint,
  volume numeric,
  residual_income numeric,
  rep_payout numeric,
  unfilled bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select r.period,
         count(*) filter (where r.line_kind not in ('adjustment', 'override')),
         count(*) filter (where r.line_kind = 'adjustment'),
         count(*) filter (where r.line_kind = 'override'),
         coalesce(sum(r.volume) filter (where r.line_kind not in ('adjustment', 'override')), 0),
         coalesce(sum(r.residual_income) filter (where r.line_kind not in ('adjustment', 'override')), 0),
         coalesce(sum(r.rep_payout), 0),
         count(*) filter (where r.line_kind not in ('adjustment', 'override')
                            and (r.residual_income is null or r.rep_split_pct is null))
    from rep_payout_rows r
   group by r.period
   order by r.period desc;
$$;

revoke all on function payout_period_summary() from public;
revoke all on function payout_period_summary() from anon;
grant execute on function payout_period_summary() to authenticated, service_role;
