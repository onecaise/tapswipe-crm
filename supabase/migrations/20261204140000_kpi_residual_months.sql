-- =====================================================================
-- THE DASHBOARD'S RESIDUAL KPIs: kpi_residual_months(uuid, text)
-- (20261204140000) — Part C, docs/design/dashboard-kpis.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- One row per committed residual month the caller can see, with every
-- residual-based figure the dashboard's KPI cards show, summed HERE (never
-- by pulling ledger lines into the app: PostgREST's 1,000-row cap,
-- docs/claude/row-cap-sweep.md). The page picks the latest month inside the
-- selected period, its comparison month and the sparkline from these rows.
--
--   * SECURITY INVOKER (the default, stated): the caller's own
--     rep_payout_rows policy scopes every sum. A rep's figures are their own
--     lines; an admin's the company's. agent_id_input (an admin's Agent
--     filter or "My accounts") and processor_input are ANDed with it, so
--     they can only narrow -- a rep naming another rep gets no rows.
--     tests/rls/dashboard-kpis.test.ts asserts prosecdef is false.
--   * Lines: import lines only (line_kind not 'adjustment' / 'override'),
--     as payout_period_summary() counts them. A merchant is mid_key(mid),
--     so a shared account's signer and partner lines are ONE merchant.
--   * Per month:
--       volume              sum(volume)
--       iso_net             sum(residual_income)   (the ISO's residual)
--       net_yield_bps       iso_net / volume * 10000, null when volume is 0
--       active_merchants    merchants with volume <> 0 or residual <> 0
--       new_live_merchants  active merchants whose FIRST active month is this one
--       at_risk_merchants   merchants whose residual this month is more than
--       at_risk_amount        30% below their average over the three calendar
--                           months before it (a month with no line = $0),
--                           having had residual then, at a processor that
--                           has lines this month (so a processor whose file
--                           is not in yet does not flag its whole book).
--                           amount = sum(average - this month).
--       last_line_at        max(created_at): when that month's lines landed
--     numeric, unrounded. Null figures count as 0.
--   * Read-only (stable, sql). search_path pinned; revoke from PUBLIC and
--     anon; EXECUTE for authenticated and service_role.
-- =====================================================================
create function kpi_residual_months(agent_id_input uuid default null, processor_input text default null)
returns table (
  period date,
  volume numeric,
  iso_net numeric,
  net_yield_bps numeric,
  active_merchants bigint,
  new_live_merchants bigint,
  at_risk_merchants bigint,
  at_risk_amount numeric,
  last_line_at timestamptz
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with lines as (
    select r.period,
           mid_key(r.mid) as m,
           r.processor,
           coalesce(r.volume, 0) as v,
           coalesce(r.residual_income, 0) as res,
           r.created_at
      from rep_payout_rows r
     where r.line_kind not in ('adjustment', 'override')
       and (agent_id_input is null or r.agent_id = agent_id_input)
       and (processor_input is null or r.processor = processor_input)
  ),
  per_merchant as (
    select l.period, l.m, sum(l.v) as v, sum(l.res) as res
      from lines l
     group by l.period, l.m
  ),
  firsts as (
    select pm.m, min(pm.period) as first_period
      from per_merchant pm
     where pm.v <> 0 or pm.res <> 0
     group by pm.m
  ),
  months as (
    select l.period,
           sum(l.v) as volume,
           sum(l.res) as iso_net,
           max(l.created_at) as last_line_at
      from lines l
     group by l.period
  ),
  processors_in as (
    select distinct l.period, l.processor from lines l
  ),
  prior3 as (
    -- For each month M and merchant: the residual over M-1..M-3, at a
    -- processor that has lines in M.
    select mo.period, l.m, sum(l.res) / 3.0 as avg_res
      from months mo
      join lines l
        on l.period >= (mo.period - interval '3 months')::date
       and l.period < mo.period
      join processors_in p on p.period = mo.period and p.processor is not distinct from l.processor
     group by mo.period, l.m
  ),
  risk as (
    select t.period,
           count(*) as n,
           sum(t.avg_res - coalesce(pm.res, 0)) as amount
      from prior3 t
      left join per_merchant pm on pm.period = t.period and pm.m = t.m
     where t.avg_res > 0
       and coalesce(pm.res, 0) < 0.7 * t.avg_res
     group by t.period
  )
  select mo.period,
         mo.volume,
         mo.iso_net,
         case when mo.volume = 0 then null else mo.iso_net / mo.volume * 10000 end,
         (select count(*) from per_merchant pm where pm.period = mo.period and (pm.v <> 0 or pm.res <> 0)),
         (select count(*) from firsts f where f.first_period = mo.period),
         coalesce(rk.n, 0),
         coalesce(rk.amount, 0),
         mo.last_line_at
    from months mo
    left join risk rk on rk.period = mo.period
   order by mo.period desc;
$$;

revoke all on function kpi_residual_months(uuid, text) from public;
revoke all on function kpi_residual_months(uuid, text) from anon;
grant execute on function kpi_residual_months(uuid, text) to authenticated, service_role;
