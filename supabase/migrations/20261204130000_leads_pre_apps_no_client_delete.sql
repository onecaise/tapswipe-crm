-- =====================================================================
-- LEADS AND PRE-APPS ARE DELETED ONLY THROUGH THE AUDITED FUNCTIONS
-- (20261204130000) — Part B of docs/claude/features-progress.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- Until now `authenticated` held DELETE on leads and pre_apps, and the
-- "admin delete only" policies let an admin remove ANY lead or pre-app --
-- a submitted or approved pre-app, a live lead -- straight from PostgREST,
-- with nothing but the cross-agent trigger's id-only row to show for it.
-- Part B's rule is that only a DRAFT pre-app or a LOST lead can ever be
-- deleted, by its owner or an admin, through delete_draft_pre_app() /
-- delete_lost_lead() (the next two migrations), which refuse everything
-- else and write an audit entry first.
--
-- So the verb is closed at the GRANT, the layer a policy cannot reopen
-- (CLAUDE.md: "a column that must be immutable is a GRANT, not a policy";
-- the same holds for a verb). The two "admin delete only" policies are
-- dropped with it, so no policy suggests a path that does not exist.
--
-- Unchanged: SELECT, INSERT and UPDATE; every other table's deletes; the
-- service role (fixtures, Edge Functions) and the cascades from a parent
-- the functions delete.
-- =====================================================================
revoke delete on leads from authenticated;
revoke delete on pre_apps from authenticated;

drop policy if exists "admin delete only" on leads;
drop policy if exists "admin delete only" on pre_apps;
