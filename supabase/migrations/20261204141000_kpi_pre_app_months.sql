-- =====================================================================
-- THE DASHBOARD'S APPROVAL RATE: kpi_pre_app_months(uuid, text)
-- (20261204141000) — Part C, docs/design/dashboard-kpis.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- One row per calendar month of pre_apps.date_submitted the caller can see:
-- how many were submitted that month, and how many of THOSE are now approved
-- or declined. The page sums the months inside the selected period, so
-- approval rate = approved / (approved + declined) for pre-apps SUBMITTED in
-- the period. (pre_apps stores no decision date, so "decided in the period"
-- cannot be computed; the cohort is the submission month. A pre-app still
-- waiting is in neither count. A declined one that was reopened is a draft
-- again and leaves the cohort until it is resubmitted.)
--
--   * SECURITY INVOKER (the default, stated): the caller's pre_apps policy
--     scopes the counts; agent_id_input and processor_input only narrow.
--     tests/rls/dashboard-kpis.test.ts asserts prosecdef is false.
--   * Drafts (no date_submitted) are not counted.
--   * Read-only (stable, sql). search_path pinned; revoke from PUBLIC and
--     anon; EXECUTE for authenticated and service_role.
-- =====================================================================
create function kpi_pre_app_months(agent_id_input uuid default null, processor_input text default null)
returns table (
  month date,
  submitted bigint,
  approved bigint,
  declined bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select date_trunc('month', p.date_submitted)::date,
         count(*),
         count(*) filter (where p.status = 'approved'),
         count(*) filter (where p.status = 'declined')
    from pre_apps p
   where p.date_submitted is not null
     and (agent_id_input is null or p.agent_id = agent_id_input)
     and (processor_input is null or p.processor = processor_input)
   group by 1
   order by 1 desc;
$$;

revoke all on function kpi_pre_app_months(uuid, text) from public;
revoke all on function kpi_pre_app_months(uuid, text) from anon;
grant execute on function kpi_pre_app_months(uuid, text) to authenticated, service_role;
