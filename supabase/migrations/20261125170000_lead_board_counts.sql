-- =====================================================================
-- THE LEAD BOARD'S COLUMN COUNTS: lead_board_counts() (20261125170000) —
-- phase 3a of docs/design/merchants-and-dashboard.md (§3.3).
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- lead_board_counts(agent_id_input) returns one row per lead stage the caller
-- can see, with how many leads are at it, in ONE snapshot (seven head:true
-- counts would be seven reads that can disagree, and PostgREST aggregates are
-- off by default on Supabase).
--
--   * SECURITY INVOKER (the default, stated): the caller's own leads policy
--     scopes every count -- a rep counts their own leads, an admin the
--     company's. agent_id_input is an admin's narrowing to one rep; for a rep
--     naming anyone else it is ANDed with the policy and returns nothing (the
--     dashboard_counts() property). tests/rls/lead-board.test.ts asserts
--     prosecdef is false.
--   * Every status outside the board's vocabulary -- the rows
--     leads_status_vocabulary (NOT VALID) never checked -- is folded into ONE
--     row, 'needs_review', so the board can say "4 leads need a stage" without
--     a column for each stray value.
--   * Stages with no leads are absent; the page fills them with zero.
--   * search_path pinned; revoke from PUBLIC and anon; EXECUTE for
--     authenticated and service_role.
-- =====================================================================
create function lead_board_counts(agent_id_input uuid default null)
returns table (status text, n bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select case
           when l.status in ('new', 'contacted', 'qualified', 'proposal_sent',
                             'application_sent', 'nurturing', 'lost')
             then l.status
           else 'needs_review'
         end as status,
         count(*) as n
    from leads l
   where agent_id_input is null or l.agent_id = agent_id_input
   group by 1
   order by 1;
$$;

revoke all on function lead_board_counts(uuid) from public;
revoke all on function lead_board_counts(uuid) from anon;
grant execute on function lead_board_counts(uuid) to authenticated, service_role;
