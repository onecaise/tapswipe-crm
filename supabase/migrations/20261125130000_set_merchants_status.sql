-- =====================================================================
-- BULK MERCHANT STATUS (20261125130000) — phase 1b of
-- docs/design/merchants-and-dashboard.md (§1.5, "Status and export").
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- set_merchants_status(merchant_ids, status_input) sets the status of up to
-- 200 merchants at once for an admin, and records each change.
--
-- WHY A FUNCTION, when a client `update().in('id', ids)` is atomic too: the
-- client update cannot write an audit row when the admin happens to own the
-- merchant (log_cross_agent_change() records only cross-agent writes, and
-- names no old or new value), and a count mismatch noticed afterwards cannot
-- be rolled back from the browser. Here the change and its audit rows are one
-- statement's transaction.
--
--   * security definer, search_path pinned, is_admin() FIRST (PT403): it
--     writes audit_log, which no client role may insert into. No other
--     argument is looked at for a non-admin.
--   * 1-200 ids, no nulls, no duplicates (22023): the owner's limit
--     (decision 4). No automatic chunking -- one admin action is one
--     all-or-nothing request.
--   * status_input must be in the merchants.status vocabulary (22023 with a
--     showable message, before the CHECK would refuse it).
--   * Rows are locked in id order (FOR UPDATE), then ONE update changes every
--     merchant whose status differs. A merchant already at the status, or an
--     id that names no merchant, changes nothing and writes nothing.
--   * One audit_log row per changed merchant: action 'set_merchant_status',
--     table_name 'merchants', row_id the merchant id, detail '<old> -> <new>'.
--     No exception handler: if the audit insert fails, the status change
--     rolls back with it (fails closed).
--   * Returns the number of merchants changed.
--
-- Status changes nobody's pay, so there is no preview or reason (the design's
-- "a confirm"). The ids are sent by the browser; the function trusts nothing
-- about them but their shape, and the admin check is the authorization.
-- =====================================================================
create function set_merchants_status(merchant_ids int[], status_input text)
returns int
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ids     int[];
  changed int;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  if merchant_ids is null or cardinality(merchant_ids) = 0 then
    raise exception 'Choose at least one merchant.' using errcode = '22023';
  end if;
  if cardinality(merchant_ids) > 200 then
    raise exception 'At most 200 merchants can be changed at once.' using errcode = '22023';
  end if;
  if array_position(merchant_ids, null) is not null then
    raise exception 'A merchant id is missing.' using errcode = '22023';
  end if;
  select array_agg(distinct i order by i) into ids from unnest(merchant_ids) i;
  if cardinality(ids) <> cardinality(merchant_ids) then
    raise exception 'A merchant is listed twice.' using errcode = '22023';
  end if;
  if status_input is null or status_input not in ('active', 'inactive', 'other') then
    raise exception 'Status must be active, inactive or other.' using errcode = '22023';
  end if;

  perform 1 from merchants where id = any(ids) order by id for update;

  with before as (
    select id, status from merchants
     where id = any(ids) and status is distinct from status_input
  ),
  updated as (
    update merchants m
       set status = status_input
      from before b
     where m.id = b.id
    returning m.id, b.status as old_status
  ),
  logged as (
    insert into audit_log (actor_id, action, table_name, row_id, detail)
    select auth.uid(), 'set_merchant_status', 'merchants', u.id::text,
           u.old_status || ' -> ' || status_input
      from updated u
     order by u.id
    returning 1
  )
  select count(*) into changed from logged;

  return changed;
end;
$$;

revoke all on function set_merchants_status(int[], text) from public;
revoke all on function set_merchants_status(int[], text) from anon;
grant execute on function set_merchants_status(int[], text) to authenticated, service_role;
