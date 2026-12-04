-- =====================================================================
-- ONE PERSON'S PAYOUT MONTHS: agent_payout_summary(uuid) (20261204122000)
-- — Part A of docs/claude/features-progress.md: an admin's "My accounts"
-- payouts index, and the residual report a Users search result opens.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- payout_period_summary() narrowed to one agent_id: one row per month in
-- which that person has a ledger line, with the same figures, summed here
-- (never pulled into the app: PostgREST's 1,000-row cap,
-- docs/claude/row-cap-sweep.md).
--
--   * SECURITY INVOKER (the default, stated): the caller's own
--     rep_payout_rows policy scopes every sum FIRST, and agent_id_input is
--     ANDed with it. An admin gets that person's months; a rep gets their
--     own months for their own id and NOTHING for anyone else's -- it can
--     only narrow. tests/rls/agent-payout-summary.test.ts asserts
--     prosecdef is false.
--   * A line belongs to the person whose agent_id it carries, exactly as
--     the per-agent statement (/payouts/<month>/summary/<agent>) reads it:
--     a shared-account partner's line is on the partner's months, an
--     override credit on the recipient's.
--   * Figures as payout_period_summary(): rows / adjustments / overrides
--     counts, import-line volume and residual_income, rep_payout over every
--     line, unfilled import lines. numeric, unrounded.
--   * A null agent_id_input matches nothing.
--   * search_path pinned; revoke from PUBLIC and anon; EXECUTE for
--     authenticated and service_role.
-- =====================================================================
create function agent_payout_summary(agent_id_input uuid)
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
   where r.agent_id = agent_id_input
   group by r.period
   order by r.period desc;
$$;

revoke all on function agent_payout_summary(uuid) from public;
revoke all on function agent_payout_summary(uuid) from anon;
grant execute on function agent_payout_summary(uuid) to authenticated, service_role;
