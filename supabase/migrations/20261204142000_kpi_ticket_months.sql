-- =====================================================================
-- THE DASHBOARD'S SUPPORT-TICKET KPI: kpi_ticket_months(uuid)
-- (20261204142000) — Part C, docs/design/dashboard-kpis.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- One row per calendar month of support_tickets.created_at the caller can
-- see: tickets opened that month, and how many of them are open NOW and open
-- at High or Urgent priority now. The page sums open_now / high_open_now over
-- every month for the card's figures (a snapshot, today, whatever the
-- period) and draws "opened per month" as the sparkline.
--
--   * "Open" is status = 'open', exactly as dashboard_counts() counts the
--     strip's Open tickets, so the two never disagree. High priority is
--     priority in ('High', 'Urgent') (TICKET_PRIORITIES in
--     lib/support-tickets.ts). There is no SLA or due date on a ticket, so
--     "past SLA" is not computed.
--   * SECURITY INVOKER (the default, stated): the caller's support_tickets
--     policy scopes it; agent_id_input only narrows. No processor argument:
--     a ticket has no processor of its own.
--   * Read-only (stable, sql). search_path pinned; revoke from PUBLIC and
--     anon; EXECUTE for authenticated and service_role.
-- =====================================================================
create function kpi_ticket_months(agent_id_input uuid default null)
returns table (
  month date,
  opened bigint,
  open_now bigint,
  high_open_now bigint
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select date_trunc('month', t.created_at)::date,
         count(*),
         count(*) filter (where t.status = 'open'),
         count(*) filter (where t.status = 'open' and t.priority in ('High', 'Urgent'))
    from support_tickets t
   where agent_id_input is null or t.agent_id = agent_id_input
   group by 1
   order by 1 desc;
$$;

revoke all on function kpi_ticket_months(uuid) from public;
revoke all on function kpi_ticket_months(uuid) from anon;
grant execute on function kpi_ticket_months(uuid) to authenticated, service_role;
