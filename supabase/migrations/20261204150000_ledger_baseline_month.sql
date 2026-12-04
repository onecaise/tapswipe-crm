-- =====================================================================
-- THE LEDGER'S BASELINE MONTH: ledger_baseline_month() (20261204150000) —
-- Part C follow-up, docs/design/dashboard-kpis.md ("New live merchants").
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- The earliest month with committed residual import lines ON THE SYSTEM.
-- Every merchant already live when the CRM's residuals begin has that month
-- as its first, so "first active month = this month" cannot mean "new" there:
-- kpi_residual_months() treats it as a baseline and counts no new live
-- merchants in it.
--
--   * SECURITY DEFINER, justified: it must be the system's month, not the
--     caller's. A rep's own earliest line could be any later month (a rep who
--     joined in June), and computing it under their RLS would call their
--     whole first book "new". It returns ONE date and nothing else -- no
--     figure, no merchant, no rep.
--   * Guard first: an admin or an active agent gets the date; anyone else
--     (no session, a deactivated rep) gets null.
--   * Import lines only, as every KPI counts them. Null on an empty ledger.
--   * stable, sql; search_path pinned; revoke from PUBLIC and anon; EXECUTE
--     for authenticated and service_role.
-- =====================================================================
create function ledger_baseline_month()
returns date
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
           when (select is_admin()) or (select is_active_agent())
             then (select min(r.period)
                     from rep_payout_rows r
                    where r.line_kind not in ('adjustment', 'override'))
         end;
$$;

revoke all on function ledger_baseline_month() from public;
revoke all on function ledger_baseline_month() from anon;
grant execute on function ledger_baseline_month() to authenticated, service_role;
