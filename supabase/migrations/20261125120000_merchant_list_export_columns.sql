-- =====================================================================
-- MERCHANTS LIST VIEW, EXPORT COLUMNS (20261125120000) — phase 1b of
-- docs/design/merchants-and-dashboard.md (§1.5, "Status and export").
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- The Excel export (the export-merchants Edge Function) reads the rows it
-- writes through this view, with the CALLER's session, so RLS decides what
-- reaches the file exactly as it decides what the list shows. Its columns
-- (design §1.5) are the list's plus four the view did not carry: street,
-- ZIP, the company rate and the owner's agent code. They are appended here,
-- at the end, because `create or replace view` may only add columns after
-- the existing ones; every existing column keeps its name, type and place.
--
--   agent_code  profiles.agent_number, through the same left join and the
--               same caller's profiles policy as agent_name: a rep gets their
--               own code, an admin everyone's. A display code, never a join
--               key (CLAUDE.md, the residual parser rule).
--
-- SECURITY INVOKER IS RESTATED. `create or replace view` is given the
-- option again explicitly rather than trusted to keep it, so this file reads
-- the same whatever the replace semantics: the view must never run as its
-- owner (tests/rls/merchant-list-view.test.ts asserts the reloptions and,
-- by recreating it without them, that the rep test catches the loss).
--
-- Nothing secret lives on merchants or in these profile columns.
-- =====================================================================
create or replace view merchant_list
with (security_invoker = true)
as
select m.id,
       m.agent_id,
       m.mid,
       m.dba,
       m.legal_business_name,
       m.status,
       m.processor,
       m.split_agent_pct,
       m.date_added,
       m.city,
       m.state,
       p.full_name        as agent_name,
       lower(m.dba)       as dba_sort,
       mid_key(m.mid)     as mid_sort,
       lower(p.full_name) as agent_sort,
       m.street,
       m.zip,
       m.split_company_pct,
       p.agent_number     as agent_code
  from merchants m
  left join profiles p on p.id = m.agent_id;

comment on view merchant_list is
  'The merchants list page (one page at a time) and the export-merchants file. security_invoker: the caller''s own merchants and profiles policies apply. Read-only.';

-- Grants, restated: exactly SELECT for authenticated, nothing for anon or
-- service_role (export-merchants reads through the caller-scoped client).
revoke all on merchant_list from public;
revoke all on merchant_list from anon, authenticated, service_role;
grant select on merchant_list to authenticated;
