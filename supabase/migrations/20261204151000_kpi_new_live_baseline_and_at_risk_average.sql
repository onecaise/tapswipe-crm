-- =====================================================================
-- KPI RULE CORRECTIONS: kpi_residual_months(uuid, text) re-created
-- (20261204151000) — Part C follow-up, docs/design/dashboard-kpis.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- Same signature, same columns, same scoping (SECURITY INVOKER: the caller's
-- rep_payout_rows policy, agent and processor only narrow). Two rules change:
--
--   * new_live_merchants: a merchant whose first active month is the
--     ledger's BASELINE month (ledger_baseline_month(), the earliest
--     committed month on the system) is not new -- it was live before the
--     CRM's residuals begin, and nothing says since when. The baseline month
--     therefore always shows 0 new live merchants.
--   * at_risk: the prior average is over the months among the three before
--     that the MERCHANT actually has lines in (at a processor that has lines
--     this month), not a fixed divide-by-three. One or two prior months:
--     the average of those. No prior month: never flagged. Still flagged
--     when this month's residual is more than 30% below that average,
--     including no line at all this month; amount = sum(average - this month).
--
-- Everything else as 20261204140000. search_path pinned; revoke from PUBLIC
-- and anon; EXECUTE for authenticated and service_role (re-stated, as the
-- function is re-created).
-- =====================================================================
create or replace function kpi_residual_months(agent_id_input uuid default null, processor_input text default null)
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
  baseline as (
    select ledger_baseline_month() as month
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
    -- For each month M and merchant: the average of its monthly residual
    -- over the months among M-1..M-3 in which it HAS lines at a processor
    -- that has lines in M. A merchant with none is absent, so never flagged.
    select mo.period, pm.m, avg(pm.res) as avg_res
      from months mo
      join per_merchant pm
        on pm.period >= (mo.period - interval '3 months')::date
       and pm.period < mo.period
     where exists (
             select 1
               from lines l
               join processors_in p on p.period = mo.period and p.processor is not distinct from l.processor
              where l.m = pm.m and l.period = pm.period
           )
     group by mo.period, pm.m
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
         (select count(*)
            from firsts f, baseline b
           where f.first_period = mo.period
             and f.first_period is distinct from b.month),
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
