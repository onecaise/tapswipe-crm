-- =====================================================================
-- GLOBAL SEARCH, NARROWED TO ONE OWNER: search_crm(text, int, uuid)
-- (20261204120000) — Part A of docs/claude/features-progress.md, the
-- "Everyone / My accounts" switch for an admin who also owns accounts.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- search_crm(query_input, limit_input) gains a third argument,
-- owner_id_input uuid default null. Null is the old function exactly. A
-- uuid keeps only the rows whose agent_id is that uuid, in all five kinds.
--
--   * Still SECURITY INVOKER (the default, stated): the caller's own select
--     policies scope every table first. owner_id_input is ANDed with them,
--     so it can only NARROW: a rep naming another rep gets nothing back,
--     never that rep's records (the dashboard_counts() /
--     lead_board_counts() property). tests/rls/dashboard-and-search.test.ts
--     asserts prosecdef is false and the narrowing.
--   * Dropped and re-created rather than overloaded: a second
--     search_crm(text, int) beside search_crm(text, int, uuid default null)
--     would make every two-argument call ambiguous. A caller still sending
--     two named arguments (an app deployed before this) reaches the new
--     function through the default.
--   * search_path pinned; revoke from PUBLIC and anon; EXECUTE for
--     authenticated and service_role.
-- =====================================================================
drop function if exists search_crm(text, int);

create function search_crm(
  query_input text,
  limit_input int default 5,
  owner_id_input uuid default null
)
returns table (
  kind text,
  record_id int,
  title text,
  subtitle text
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with term as (
    select
      '%' ||
      -- Backslash first: escaping it after the others would re-escape the
      -- backslashes this expression just introduced. ILIKE treats \ as its
      -- escape character, so a rep typing '%' searches for a percent sign
      -- instead of matching every row they can see.
      replace(replace(replace(btrim(query_input), '\', '\\'), '%', '\%'), '_', '\_')
      || '%' as pattern,
      -- Below two characters the function returns nothing, so an empty or
      -- single-keystroke query doesn't select the caller's whole book.
      length(btrim(coalesce(query_input, ''))) as term_length
  ),
  hits as (
    select * from (
      select 1 as rank, 'lead'::text as kind, l.id as record_id,
             coalesce(l.dba, l.contact_name, 'Lead #' || l.id) as title,
             l.contact_name as subtitle
        from public.leads l, term t
       where t.term_length >= 2
         and (owner_id_input is null or l.agent_id = owner_id_input)
         and (l.dba ilike t.pattern
           or l.contact_name ilike t.pattern
           or l.contact_phone ilike t.pattern
           or l.contact_email ilike t.pattern
           or l.merchant_legal_name ilike t.pattern)
       order by l.dba
       limit limit_input
    ) lead_hits
    union all
    select * from (
      select 2 as rank, 'pre_app'::text as kind, p.id as record_id,
             p.dba_name as title,
             coalesce(p.legal_business_name, p.contact_name) as subtitle
        from public.pre_apps p, term t
       where t.term_length >= 2
         and (owner_id_input is null or p.agent_id = owner_id_input)
         and (p.dba_name ilike t.pattern
           or p.legal_business_name ilike t.pattern
           or p.contact_name ilike t.pattern
           or p.email_address ilike t.pattern)
       order by p.dba_name
       limit limit_input
    ) pre_app_hits
    union all
    select * from (
      select 3 as rank, 'merchant'::text as kind, m.id as record_id,
             m.dba as title,
             coalesce(m.legal_business_name, m.mid) as subtitle
        from public.merchants m, term t
       where t.term_length >= 2
         and (owner_id_input is null or m.agent_id = owner_id_input)
         and (m.dba ilike t.pattern
           or m.legal_business_name ilike t.pattern
           or m.mid ilike t.pattern)
       order by m.dba
       limit limit_input
    ) merchant_hits
    union all
    select * from (
      select 4 as rank, 'ghost_sheet'::text as kind, g.id as record_id,
             coalesce(g.dba, g.contact_name, 'Ghost sheet #' || g.id) as title,
             g.contact_name as subtitle
        from public.ghost_sheets g, term t
       where t.term_length >= 2
         and (owner_id_input is null or g.agent_id = owner_id_input)
         and (g.dba ilike t.pattern
           or g.contact_name ilike t.pattern
           or g.contact_phone ilike t.pattern)
       order by g.dba
       limit limit_input
    ) ghost_sheet_hits
    union all
    select * from (
      select 5 as rank, 'support_ticket'::text as kind, s.id as record_id,
             s.subject as title,
             coalesce(s.category, s.serial_number_imei) as subtitle
        from public.support_tickets s, term t
       where t.term_length >= 2
         and (owner_id_input is null or s.agent_id = owner_id_input)
         and (s.subject ilike t.pattern
           or s.serial_number_imei ilike t.pattern
           or s.category ilike t.pattern)
       order by s.subject
       limit limit_input
    ) support_ticket_hits
  )
  select h.kind, h.record_id, h.title, h.subtitle
    from hits h
   order by h.rank, h.title;
$$;

revoke all on function search_crm(text, int, uuid) from public;
revoke all on function search_crm(text, int, uuid) from anon;
grant execute on function search_crm(text, int, uuid) to authenticated, service_role;
