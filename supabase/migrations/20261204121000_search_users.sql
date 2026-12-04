-- =====================================================================
-- THE TOP SEARCH BOX'S USERS GROUP: search_users() (20261204121000) —
-- Part A of docs/claude/features-progress.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- search_users(query_input, limit_input) finds people by name, email or
-- agent number, for an admin to open that person's residual report.
--
--   * SECURITY INVOKER (the default, stated). Two locks, both the caller's:
--       - `(select is_admin())` in the WHERE: anyone else gets no rows at
--         all, not even their own profile -- a rep has no Users group;
--       - the profiles select policy underneath (own row, or admin).
--     It reads nothing a caller's own `select ... from profiles` could not.
--     tests/rls/search-users.test.ts asserts prosecdef is false.
--   * is_admin() is wrapped in (select ...) so it is evaluated once per
--     query, not once per profile row.
--   * The same two-character floor and LIKE escaping as search_crm.
--   * Returns id, name, email, agent number, role and is_active only:
--     never territory, manager, legal names or split rate.
--   * search_path pinned; revoke from PUBLIC and anon; EXECUTE for
--     authenticated and service_role.
-- =====================================================================
create function search_users(query_input text, limit_input int default 5)
returns table (
  user_id uuid,
  full_name text,
  email text,
  agent_number text,
  role text,
  is_active boolean
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  with term as (
    select
      '%' || replace(replace(replace(btrim(query_input), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern,
      length(btrim(coalesce(query_input, ''))) as term_length
  )
  select p.id, p.full_name, p.email, p.agent_number, p.role, p.is_active
    from public.profiles p, term t
   where (select public.is_admin())
     and t.term_length >= 2
     and (p.full_name ilike t.pattern
       or p.email ilike t.pattern
       or p.agent_number ilike t.pattern)
   order by p.full_name, p.id
   limit greatest(coalesce(limit_input, 5), 0);
$$;

revoke all on function search_users(text, int) from public;
revoke all on function search_users(text, int) from anon;
grant execute on function search_users(text, int) to authenticated, service_role;
