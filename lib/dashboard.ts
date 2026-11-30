/**
 * The dashboard's figures: the arguments for dashboard_counts() and the shape
 * it returns. Pure types and functions only -- no Supabase import.
 *
 * Since phase 3a of docs/design/merchants-and-dashboard.md the dashboard has
 * no filter bar: the lead board replaced it, and the five figures sit in a
 * compact strip that follows the board's one filter, an admin's ?rep=
 * (parsed by parseBoardParams in lib/lead-board.ts). Manager, territory,
 * stage and date range are gone from the page (decision 10).
 *
 * dashboard_counts() is UNCHANGED and keeps all six parameters: its RLS test
 * (tests/rls/dashboard-filters.test.ts) is the proof that a filter argument is
 * ANDed with the caller's policy, and a later report may use them. This page
 * sends the rep, or null, and null for the other five. It is security
 * invoker, so a rep naming another rep gets zeros, never that rep's numbers.
 */

/**
 * The strip's arguments, named exactly as the function's parameters (a typo
 * is a PostgREST 404, not a silently unfiltered page).
 */
export function dashboardCountArgs(rep: string | null) {
  return {
    agent_id_input: rep,
    manager_id_input: null,
    territory_input: null,
    status_input: null,
    from_date_input: null,
    to_date_input: null,
  };
}

/**
 * The shape dashboard_counts() returns, as PostgREST sends it. count(*) is
 * bigint, which arrives as a string -- hence the union; the page coerces.
 */
export type DashboardCounts = {
  active_merchants: number | string | null;
  active_leads: number | string | null;
  ghost_sheets_total: number | string | null;
  pre_apps_total: number | string | null;
  open_tickets: number | string | null;
  /** Null when no stage filter was applied, which is always now. */
  leads_at_stage: number | string | null;
};
