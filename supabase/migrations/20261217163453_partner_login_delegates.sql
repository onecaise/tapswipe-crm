-- =====================================================================
-- PARTNER LOGIN, STEP 1: agent_delegates, acting_agent_id(),
-- my_acting_context(), add_/revoke_agent_delegate() and five guards
-- (20261217163453) — docs/design/partner-login.md (the memo) and
-- docs/design/partner-login-build-prompts.md (the build plan, Prompt 1).
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- A partner login is a second person working one rep's book: their own
-- auth user and profile (role 'agent', no agent number, no records of their
-- own), linked to the rep (the PRINCIPAL) by one live agent_delegates row.
--
-- THIS STEP IS DARK. No policy and no existing function reads the table or
-- the helper yet (Prompt 2 switches the owner policies), so a partner sees
-- an empty CRM, and with no delegation row acting_agent_id() is exactly
-- auth.uid() for every active user. Nothing anyone can see changes.
--
--   * agent_delegates: admin-managed, like merchant_overrides. No agent_id
--     column, so step 1 of the four-step checklist does not apply; steps
--     2-4 do: RLS enabled here, one admin SELECT policy, explicit grants
--     (authenticated SELECT; service_role SELECT and DELETE, for the
--     teardowns; nobody INSERT or UPDATE; nothing to anon). Written only by
--     add_agent_delegate() / revoke_agent_delegate(). History is kept:
--     revoking sets revoked_at, it never deletes. Two profiles FKs, both
--     NO ACTION (26 -> 28). No created_by / revoked_by: audit_log says who.
--     One live principal per partner (unique partial index); a principal
--     may have several partners.
--   * acting_agent_id(): whose BOOK the caller works. Definer (it reads
--     agent_delegates and the principal's profile, which the caller may
--     not), stable, search_path pinned. null for a caller with no active
--     profile; auth.uid() for a caller with no live delegation; the
--     principal's id when caller and principal are both active role
--     'agent'; null otherwise. It NEVER falls back to auth.uid() for a
--     caller who has a live delegation: a broken delegation means no book.
--   * my_acting_context(): the partner's only view of the principal:
--     { acting_agent_id, is_delegate, principal: { id, full_name,
--     agent_number, is_active } }, built with jsonb_build_object. The
--     principal key is ABSENT (not null) unless the caller is an active
--     profile with a live delegation. Nothing else of the principal's
--     profile (no territory, manager, legal names, split, email). The
--     profiles SELECT policy does not change.
--   * add_agent_delegate() / revoke_agent_delegate(): definer, is_admin()
--     first (PT403), search_path pinned, a reason of 10-500 characters,
--     one audit_log row each (actor auth.uid(), the reason in detail), no
--     exception handler. add locks both profiles rows before deciding.
--   * Five guards, each one statement after is_admin(), each function
--     re-created from its current text (20260811094500, 20260817101500,
--     20261125140000, 20261116120000, 20261102120000) with nothing else
--     changed and its privilege lines restated: a live partner login can
--     never be made admin, given an agent number, given merchants, made an
--     override recipient or a share party, and a rep with a live partner
--     cannot be made admin (remove the partner first).
--
-- Rollback: scripts/partner-login-rollback-1.sql (not a migration; copied
-- into a new forward migration if ever needed). It refuses while any live
-- delegation exists.
-- =====================================================================

create table agent_delegates (
  id           bigint generated always as identity primary key,
  -- The partner's own login and profile.
  delegate_id  uuid not null references profiles(id),
  -- The rep whose book they work.
  principal_id uuid not null references profiles(id),
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  constraint agent_delegates_not_self check (delegate_id <> principal_id)
);

-- One live principal per partner; revoked rows are history and stay.
create unique index agent_delegates_one_live_per_delegate
  on agent_delegates (delegate_id) where revoked_at is null;
create index agent_delegates_live_principal_idx
  on agent_delegates (principal_id) where revoked_at is null;

alter table agent_delegates enable row level security;

create policy "admin only select" on agent_delegates
  for select using (is_admin());

-- The local stack's default ACL would otherwise hand service_role extra
-- privileges on a table postgres creates (docs/claude/grants-inventory.md).
revoke all on agent_delegates from public, anon, authenticated, service_role;
revoke all on sequence agent_delegates_id_seq from public, anon, authenticated, service_role;
grant select on agent_delegates to authenticated;
grant select, delete on agent_delegates to service_role;

-- ---------------------------------------------------------------------
-- acting_agent_id(): the one place the partner rule lives.
-- ---------------------------------------------------------------------
create function acting_agent_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select case
    when not me.is_active then null
    when d.id is null then auth.uid()            -- not a partner: today's behaviour
    when pr.is_active and pr.role = 'agent' and me.role = 'agent' then d.principal_id
    else null                                    -- principal off, or a role wrong: no book at all
  end
  from profiles me
  left join agent_delegates d on d.delegate_id = me.id and d.revoked_at is null
  left join profiles pr on pr.id = d.principal_id
  where me.id = auth.uid();
$$;

revoke all on function acting_agent_id() from public;
revoke all on function acting_agent_id() from anon;
grant execute on function acting_agent_id() to authenticated, service_role;

-- ---------------------------------------------------------------------
-- my_acting_context(): the principal's display name and number, for the
-- partner only. Keys the caller may not see are absent, not null.
-- ---------------------------------------------------------------------
create function my_acting_context()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
           'acting_agent_id', acting_agent_id(),
           'is_delegate', d.id is not null)
         || case
              when d.id is not null and coalesce(me.is_active, false) then
                jsonb_build_object('principal', jsonb_build_object(
                  'id', pr.id,
                  'full_name', pr.full_name,
                  'agent_number', pr.agent_number,
                  'is_active', pr.is_active))
              else '{}'::jsonb
            end
    from (select auth.uid() as uid) caller
    left join profiles me on me.id = caller.uid
    left join agent_delegates d on d.delegate_id = caller.uid and d.revoked_at is null
    left join profiles pr on pr.id = d.principal_id;
$$;

revoke all on function my_acting_context() from public;
revoke all on function my_acting_context() from anon;
grant execute on function my_acting_context() to authenticated, service_role;

-- ---------------------------------------------------------------------
-- add_agent_delegate(): an admin links a partner login to a rep.
-- ---------------------------------------------------------------------
create function add_agent_delegate(
  delegate_id_input  uuid,
  principal_id_input uuid,
  reason_input       text
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  why       text := btrim(coalesce(reason_input, ''));
  partner   profiles;
  principal profiles;
  holder    text;
  owned     text;
  new_id    bigint;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  if delegate_id_input is null or principal_id_input is null then
    raise exception 'Choose the partner login and the rep whose book they will work.'
      using errcode = '22023';
  end if;

  if length(why) < 10 or length(why) > 500 then
    raise exception 'Give a reason of 10 to 500 characters. It is kept in the audit log.'
      using errcode = '22023';
  end if;

  if delegate_id_input = principal_id_input then
    raise exception 'A login cannot be a partner of its own book.'
      using errcode = '22023';
  end if;

  -- Both rows locked before anything is decided, so two adds (or an add and
  -- a role change) cannot both pass on a stale read.
  perform 1 from profiles
   where id in (delegate_id_input, principal_id_input)
   order by id
   for update;

  select * into partner from profiles where id = delegate_id_input;
  if not found then
    raise exception 'That partner login does not exist.' using errcode = 'PT404';
  end if;

  select * into principal from profiles where id = principal_id_input;
  if not found then
    raise exception 'That rep does not exist.' using errcode = 'PT404';
  end if;

  -- The partner login.
  if partner.role = 'admin' then
    raise exception '% is an admin. An admin can never be a partner login.',
      partner.full_name using errcode = 'PT409';
  end if;

  if not partner.is_active then
    raise exception '% is deactivated. Reactivate the login before making it a partner login.',
      partner.full_name using errcode = 'PT409';
  end if;

  select p.full_name into holder
    from agent_delegates d
    join profiles p on p.id = d.principal_id
   where d.delegate_id = partner.id and d.revoked_at is null;
  if found then
    raise exception '% is already a partner login for %. Remove that partner access first.',
      partner.full_name, holder using errcode = 'PT409';
  end if;

  if exists (select 1 from agent_delegates
              where principal_id = partner.id and revoked_at is null) then
    raise exception '% has partner logins of their own, so they cannot also be a partner login.',
      partner.full_name using errcode = 'PT409';
  end if;

  if partner.agent_number is not null then
    raise exception '% has agent number %. A partner login has no agent number of its own: clear it first.',
      partner.full_name, partner.agent_number using errcode = 'PT409';
  end if;

  -- A partner login has no book of its own: once a policy reads the helper,
  -- that book would vanish from their view.
  select t.name into owned
    from (values
            (1,  'merchants',                 exists (select 1 from merchants                 where agent_id = partner.id)),
            (2,  'leads',                     exists (select 1 from leads                     where agent_id = partner.id)),
            (3,  'ghost_sheets',              exists (select 1 from ghost_sheets              where agent_id = partner.id)),
            (4,  'pre_apps',                  exists (select 1 from pre_apps                  where agent_id = partner.id)),
            (5,  'support_tickets',           exists (select 1 from support_tickets           where agent_id = partner.id)),
            (6,  'notes',                     exists (select 1 from notes                     where agent_id = partner.id)),
            (7,  'tasks',                     exists (select 1 from tasks                     where agent_id = partner.id)),
            (8,  'quotes',                    exists (select 1 from quotes                    where agent_id = partner.id)),
            (9,  'marketing_material_events', exists (select 1 from marketing_material_events where agent_id = partner.id)),
            (10, 'rep_payout_rows',           exists (select 1 from rep_payout_rows           where agent_id = partner.id))
         ) as t(ord, name, has_rows)
   where t.has_rows
   order by t.ord
   limit 1;
  if owned is not null then
    raise exception '% already owns records (%). A partner login must have no book of its own.',
      partner.full_name, owned using errcode = 'PT409';
  end if;

  -- Live = could still pay a month: open-ended, or ending after the latest
  -- committed month for the merchant (merchant_has_live_override's rule).
  if exists (
    select 1
      from merchant_overrides o
      join merchants m on m.id = o.merchant_id
     where o.recipient_id = partner.id
       and (o.effective_to is null
            or o.effective_to > coalesce(
                 (select max(l.period) from rep_payout_rows l
                   where (l.merchant_id = m.id or l.mid = m.mid)
                     and l.line_kind = 'import'),
                 '-infinity'::date))
  ) then
    raise exception '% receives a live override, so they cannot be a partner login. End the override first.',
      partner.full_name using errcode = 'PT409';
  end if;

  if exists (
    select 1
      from merchant_rep_shares s
      join merchants m on m.id = s.merchant_id
     where partner.id in (s.primary_agent_id, s.secondary_agent_id)
       and (s.effective_to is null
            or s.effective_to > coalesce(
                 (select max(l.period) from rep_payout_rows l
                   where (l.merchant_id = m.id or l.mid = m.mid)
                     and l.line_kind = 'import'),
                 '-infinity'::date))
  ) then
    raise exception '% is a party to a live shared account, so they cannot be a partner login. End the share first.',
      partner.full_name using errcode = 'PT409';
  end if;

  -- The rep whose book they work.
  if principal.role <> 'agent' or not principal.is_active then
    raise exception '% is not an active rep. A partner login works an active rep''s book.',
      principal.full_name using errcode = 'PT409';
  end if;

  if exists (select 1 from agent_delegates
              where delegate_id = principal.id and revoked_at is null) then
    raise exception '% is a partner login themselves, so they cannot have partner logins.',
      principal.full_name using errcode = 'PT409';
  end if;

  insert into agent_delegates (delegate_id, principal_id)
  values (partner.id, principal.id)
  returning id into new_id;

  insert into audit_log (actor_id, action, table_name, row_id, detail)
  values (auth.uid(), 'add_agent_delegate', 'agent_delegates', new_id::text,
          left(coalesce(partner.full_name, 'unknown'), 200) || ' -> '
          || left(coalesce(principal.full_name, 'unknown'), 200)
          || '; reason: ' || why);

  return new_id;
end;
$$;

revoke all on function add_agent_delegate(uuid, uuid, text) from public;
revoke all on function add_agent_delegate(uuid, uuid, text) from anon;
grant execute on function add_agent_delegate(uuid, uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- revoke_agent_delegate(): the kill switch. Sets revoked_at; the row stays.
-- ---------------------------------------------------------------------
create function revoke_agent_delegate(
  delegation_id_input bigint,
  reason_input        text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  why text := btrim(coalesce(reason_input, ''));
  d   agent_delegates;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  if delegation_id_input is null then
    raise exception 'Choose the partner access to remove.' using errcode = '22023';
  end if;

  if length(why) < 10 or length(why) > 500 then
    raise exception 'Give a reason of 10 to 500 characters. It is kept in the audit log.'
      using errcode = '22023';
  end if;

  select * into d from agent_delegates where id = delegation_id_input for update;
  if not found then
    raise exception 'That partner access does not exist.' using errcode = 'PT404';
  end if;

  if d.revoked_at is not null then
    raise exception 'This partner access was already removed.' using errcode = 'PT409';
  end if;

  update agent_delegates set revoked_at = now() where id = d.id;

  insert into audit_log (actor_id, action, table_name, row_id, detail)
  values (auth.uid(), 'revoke_agent_delegate', 'agent_delegates', d.id::text,
          'reason: ' || why);
end;
$$;

revoke all on function revoke_agent_delegate(bigint, text) from public;
revoke all on function revoke_agent_delegate(bigint, text) from anon;
grant execute on function revoke_agent_delegate(bigint, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- The five guards. Each function below is its current definition with ONE
-- statement added straight after the is_admin() check (two for
-- set_user_role: the partner, and the principal); nothing else changes.
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_user_role(target_user_id uuid, new_role text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  target profiles;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  -- Partner login (20261217163453): a live partner login is never an admin,
  -- and a rep with a live partner login is not made one (remove it first).
  if new_role = 'admin' and exists (select 1 from agent_delegates
                                     where delegate_id = target_user_id and revoked_at is null) then
    raise exception 'This user is a partner login, so they can never be an admin. Remove their partner access first.'
      using errcode = 'PT409';
  end if;
  if new_role = 'admin' and exists (select 1 from agent_delegates
                                     where principal_id = target_user_id and revoked_at is null) then
    raise exception 'This rep has a partner login, so they cannot be made an admin. Remove the partner access first.'
      using errcode = 'PT409';
  end if;

  if new_role not in ('agent', 'admin') then
    raise exception 'role must be agent or admin' using errcode = 'PT400';
  end if;

  if target_user_id = auth.uid() then
    raise exception 'you cannot change your own role' using errcode = 'PT409';
  end if;

  select * into target from profiles where id = target_user_id;
  if not found then
    raise exception 'user not found' using errcode = 'PT404';
  end if;

  -- No-op rather than an audit row claiming a role changed when it did not.
  if target.role = new_role then
    return;
  end if;

  if new_role = 'agent' then
    if not exists (
      select 1 from profiles
       where role = 'admin' and is_active and id <> target_user_id
    ) then
      raise exception 'cannot demote the last active admin'
        using errcode = 'PT409';
    end if;
  end if;

  update profiles set role = new_role where id = target_user_id;

  -- Distinct verbs rather than one action plus a detail column: audit_log has no
  -- detail column, and the direction is the whole point of the entry.
  insert into audit_log (actor_id, action, table_name, row_id)
  values (
    auth.uid(),
    case when new_role = 'admin'
         then 'promote_user_to_admin'
         else 'demote_user_to_agent' end,
    'profiles',
    target_user_id::text
  );
end;
$function$
;

revoke all on function set_user_role(uuid, text) from public;
revoke all on function set_user_role(uuid, text) from anon;
grant execute on function set_user_role(uuid, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_agent_number(target_user_id uuid, new_agent_number text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  normalised text;
  target profiles;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  -- Partner login (20261217163453): a live partner login has no agent number.
  if nullif(btrim(coalesce(new_agent_number, '')), '') is not null
     and exists (select 1 from agent_delegates
                  where delegate_id = target_user_id and revoked_at is null) then
    raise exception 'This user is a partner login, so they cannot hold an agent number. They work under their rep''s number.'
      using errcode = 'PT409';
  end if;

  normalised := nullif(btrim(coalesce(new_agent_number, '')), '');

  -- Matches isAgentNumber() in supabase/functions/_shared/admin-users.ts, which
  -- create-user applies to this same column on the way in. Both sides trim and
  -- cap at 32; keep them in step or one path accepts what the other rejects.
  if normalised is not null and length(normalised) > 32 then
    raise exception 'agent number must be 32 characters or fewer'
      using errcode = 'PT400';
  end if;

  select * into target from profiles where id = target_user_id;
  if not found then
    raise exception 'user not found' using errcode = 'PT404';
  end if;

  -- `is not distinct from` rather than `=`, so clearing an already-empty number
  -- is the no-op it looks like rather than falling through to an audit row
  -- claiming something changed.
  if target.agent_number is not distinct from normalised then
    return;
  end if;

  if normalised is not null and exists (
    select 1 from profiles
     where agent_number = normalised and id <> target_user_id
  ) then
    raise exception 'agent number % is already assigned to another rep',
      normalised using errcode = 'PT409';
  end if;

  update profiles set agent_number = normalised where id = target_user_id;

  -- Distinct verbs rather than one action, for the reason set_user_role gives:
  -- audit_log has no detail column, so the direction lives in `action` or is
  -- lost.
  insert into audit_log (actor_id, action, table_name, row_id)
  values (
    auth.uid(),
    case when normalised is null
         then 'clear_agent_number'
         else 'set_agent_number' end,
    'profiles',
    target_user_id::text
  );
end;
$function$
;

revoke all on function set_agent_number(uuid, text) from public;
revoke all on function set_agent_number(uuid, text) from anon;
grant execute on function set_agent_number(uuid, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.move_merchants(merchant_ids integer[], to_agent_id uuid, reason text, expected jsonb DEFAULT NULL::jsonb, apply boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  ids         int[];
  why         text := btrim(coalesce(reason, ''));
  doing       boolean := coalesce(apply, false);
  target      profiles;
  target_code text;
  target_msg  text;
  r           record;
  outcome     text;
  rcode        text;
  msg         text;
  waiting     boolean;
  entries     jsonb := '[]'::jsonb;
  refused     jsonb := '[]'::jsonb;
  moving      int[] := '{}';
  n_changes   int := 0;
  n_unchanged int := 0;
  n_refused   int := 0;
  awaiting    jsonb;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  -- Partner login (20261217163453): a live partner login owns no merchants,
  -- in a preview as in an apply.
  if exists (select 1 from agent_delegates
              where delegate_id = to_agent_id and revoked_at is null) then
    raise exception 'That user is a partner login, so they cannot own merchants. Move the merchants to the rep whose book they work.'
      using errcode = 'PT409';
  end if;

  if merchant_ids is null or cardinality(merchant_ids) = 0 then
    raise exception 'Choose at least one merchant.' using errcode = '22023';
  end if;
  if cardinality(merchant_ids) > 200 then
    raise exception 'At most 200 merchants can be moved at once.' using errcode = '22023';
  end if;
  if array_position(merchant_ids, null) is not null then
    raise exception 'A merchant id is missing.' using errcode = '22023';
  end if;
  select array_agg(distinct i order by i) into ids from unnest(merchant_ids) i;
  if cardinality(ids) <> cardinality(merchant_ids) then
    raise exception 'A merchant is listed twice.' using errcode = '22023';
  end if;
  if to_agent_id is null then
    raise exception 'Choose the rep to move these merchants to.' using errcode = '22023';
  end if;
  if length(why) < 10 or length(why) > 500 then
    raise exception 'Give a reason of 10 to 500 characters. It is kept in the audit log.'
      using errcode = '22023';
  end if;
  if doing and (expected is null or jsonb_typeof(expected) <> 'object') then
    raise exception 'Preview the move before applying it.' using errcode = '22023';
  end if;

  if doing then
    perform pg_advisory_xact_lock(hashtext('tapswipe.merchant_rep_shares'));
    perform 1 from merchants where id = any(ids) order by id for update;
  end if;

  select * into target from profiles where id = to_agent_id;
  if target.id is null then
    target_code := 'target_not_found';
    target_msg  := 'That rep does not exist.';
  elsif not target.is_active then
    target_code := 'target_inactive';
    target_msg  := coalesce(target.full_name, 'That rep') || ' is deactivated. Choose an active rep.';
  end if;

  for r in
    select i.id as merchant_id, m.id as found, m.dba, m.mid, m.agent_id,
           p.full_name as from_name
      from unnest(ids) as i(id)
      left join merchants m on m.id = i.id
      left join profiles p on p.id = m.agent_id
     order by i.id
  loop
    rcode := null;
    if r.found is null then
      outcome := 'refused'; rcode := 'not_found';
      msg := 'This merchant no longer exists.';
    elsif doing and (not (expected ? r.merchant_id::text)
                     or (expected ->> r.merchant_id::text) is distinct from r.agent_id::text) then
      outcome := 'refused'; rcode := 'changed_since_preview';
      msg := 'Its owner changed after the preview. Preview again.';
    elsif r.agent_id = to_agent_id then
      outcome := 'unchanged';
      msg := 'Already in this rep''s book.';
    elsif target_code is not null then
      outcome := 'refused'; rcode := target_code; msg := target_msg;
    elsif merchant_has_live_share(r.merchant_id) then
      outcome := 'refused'; rcode := 'live_share';
      msg := 'This merchant has a shared-account split. End it before moving the merchant.';
    elsif merchant_has_live_override(r.merchant_id) then
      outcome := 'refused'; rcode := 'live_override';
      msg := 'This merchant has an override. End it before moving the merchant.';
    else
      outcome := 'changes';
      msg := null;
    end if;

    waiting := r.found is not null and exists (
      select 1
        from rep_payout_import_rows x
        join rep_payout_batches b on b.id = x.batch_id
       where b.status = 'review'
         and (x.merchant_id = r.merchant_id
              or (r.mid is not null and mid_key(x.mid_raw) = mid_key(r.mid))));

    if outcome = 'changes' then
      n_changes := n_changes + 1;
      moving := moving || r.merchant_id;
    elsif outcome = 'unchanged' then
      n_unchanged := n_unchanged + 1;
    else
      n_refused := n_refused + 1;
      refused := refused || jsonb_build_object('merchant_id', r.merchant_id, 'code', rcode,
                                               'message', msg);
    end if;

    entries := entries || jsonb_build_object(
      'merchant_id', r.merchant_id, 'dba', r.dba, 'mid', r.mid,
      'from', r.agent_id, 'from_name', r.from_name,
      'to', to_agent_id, 'to_name', target.full_name,
      'outcome', outcome, 'code', rcode, 'message', msg,
      'awaiting_commit', waiting);
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
           'batch_id', b.id, 'processor', b.processor,
           'period', to_char(b.period, 'YYYY-MM-DD'))
           order by b.period, b.processor, b.id), '[]'::jsonb)
    into awaiting
    from rep_payout_batches b
   where b.status = 'review'
     and exists (select 1
                   from rep_payout_import_rows x
                   join merchants m on m.id = any(moving)
                  where x.batch_id = b.id
                    and (x.merchant_id = m.id
                         or (m.mid is not null and mid_key(x.mid_raw) = mid_key(m.mid))));

  if doing then
    if n_refused > 0 then
      raise exception '% of these merchants cannot be moved, so none were. Preview again to continue with the others.', n_refused
        using errcode = 'PT409', detail = refused::text;
    end if;

    if n_changes > 0 then
      insert into audit_log (actor_id, action, table_name, row_id, detail)
      select auth.uid(), 'move_merchant', 'merchants', m.id::text,
             left(coalesce(p.full_name, 'unknown'), 200) || ' -> '
             || left(coalesce(target.full_name, 'unknown'), 200)
             || '; reason: ' || why
        from merchants m
        left join profiles p on p.id = m.agent_id
       where m.id = any(moving)
       order by m.id;

      update merchants set agent_id = to_agent_id where id = any(moving);
    end if;
  end if;

  return jsonb_build_object(
    'applied', doing,
    'to', to_agent_id, 'to_name', target.full_name,
    'changes', n_changes, 'unchanged', n_unchanged, 'refused', n_refused,
    'entries', entries, 'awaiting', awaiting);
end;
$function$
;

revoke all on function move_merchants(int[], uuid, text, jsonb, boolean) from public;
revoke all on function move_merchants(int[], uuid, text, jsonb, boolean) from anon;
grant execute on function move_merchants(int[], uuid, text, jsonb, boolean) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_merchant_override(merchant_id_input integer, recipient_id_input uuid, override_pct_input numeric, effective_from_input date, funded_by_input text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  m          merchants;
  recipient  profiles;
  pre_status text;
  latest     date;
  open_one   merchant_overrides;
  new_id     int;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  -- Partner login (20261217163453): a live partner login receives no override.
  if exists (select 1 from agent_delegates
              where delegate_id = recipient_id_input and revoked_at is null) then
    raise exception 'That person is a partner login, so they cannot receive an override.'
      using errcode = 'PT409';
  end if;

  perform pg_advisory_xact_lock(hashtext('tapswipe.merchant_rep_shares'));

  if merchant_id_input is null or recipient_id_input is null
     or override_pct_input is null or effective_from_input is null
     or funded_by_input is null then
    raise exception 'Every field is required to set an override: who receives it, the percent, the first month and who pays it.'
      using errcode = '22023';
  end if;

  if funded_by_input not in ('owner', 'company') then
    raise exception 'Paid from must be the owner''s side or the company''s share.'
      using errcode = '22023';
  end if;

  select * into m from merchants where id = merchant_id_input for update;
  if not found then
    raise exception 'merchant not found' using errcode = 'PT404';
  end if;

  -- A4b: set only once the pre-app is submitted. A merchant exists from
  -- approval; this refuses one whose pre-app says otherwise. A merchant an
  -- admin made by hand has no pre-app and is allowed.
  if m.pre_app_id is not null then
    select status into pre_status from pre_apps where id = m.pre_app_id;
    if pre_status is distinct from 'submitted' and pre_status is distinct from 'approved' then
      raise exception 'This merchant''s pre-app has not been submitted, so it cannot carry an override yet.'
        using errcode = 'PT409';
    end if;
  end if;

  if m.mid is null or btrim(m.mid) = '' then
    raise exception 'This merchant has no MID, so no residual could ever carry an override. Add the MID first.'
      using errcode = 'PT409';
  end if;

  if override_pct_input <> round(override_pct_input, 2)
     or override_pct_input <= 0 or override_pct_input > 50 then
    raise exception 'An override is a percent of the full residual, above 0 and in hundredths at most, like 10 or 2.5.'
      using errcode = '22023';
  end if;

  if m.split_agent_pct is null then
    raise exception 'This merchant has no split rate yet. Set its rate before giving it an override.'
      using errcode = 'PT409';
  end if;

  if m.split_agent_pct = 0 then
    raise exception 'This merchant''s rate is 0, so it cannot carry an override.'
      using errcode = 'PT409';
  end if;

  -- The cap (memo §0b.5), in both modes (docs/design/override-funding.md D1):
  -- at most the merchant's rate -- not always 50.
  if override_pct_input > m.split_agent_pct then
    raise exception 'An override cannot be more than this merchant''s rate: %.',
      trim_scale(m.split_agent_pct)
      using errcode = '22023';
  end if;

  if extract(day from effective_from_input) <> 1 then
    raise exception 'An override starts on the first day of a month.'
      using errcode = '22023';
  end if;

  select * into recipient from profiles where id = recipient_id_input;
  if not found then
    raise exception 'recipient not found' using errcode = 'PT404';
  end if;

  if not recipient.is_active then
    raise exception '% is deactivated, so a new override cannot name them.', recipient.full_name
      using errcode = 'PT409';
  end if;

  if recipient.id = m.agent_id then
    raise exception 'The owner cannot also receive the override on their own merchant. Name their manager or another person.'
      using errcode = '22023';
  end if;

  if exists (
    select 1 from merchant_rep_shares s
     where s.merchant_id = m.id
       and recipient.id in (s.primary_agent_id, s.secondary_agent_id)
       and daterange(s.effective_from, s.effective_to)
           && daterange(effective_from_input, null)
  ) then
    raise exception '% is a party to this merchant''s shared account, so they cannot also receive its override.',
      recipient.full_name
      using errcode = 'PT409';
  end if;

  select max(period) into latest
    from rep_payout_rows
   where (merchant_id = m.id or mid = m.mid)
     and line_kind = 'import';

  if latest is not null and effective_from_input <= latest then
    raise exception '% is already committed for this MID. An override can only start after it; a committed month is corrected with an adjustment.',
      to_char(latest, 'FMMonth YYYY')
      using errcode = 'PT409';
  end if;

  select * into open_one
    from merchant_overrides
   where merchant_id = m.id and effective_to is null;

  if found then
    if open_one.effective_from >= effective_from_input then
      raise exception 'This merchant already has an override starting %. Cancel or end that one first.',
        to_char(open_one.effective_from, 'FMMonth YYYY')
        using errcode = 'PT409';
    end if;

    update merchant_overrides
       set effective_to = effective_from_input
     where id = open_one.id;

    insert into audit_log (actor_id, action, table_name, row_id)
    values (auth.uid(), 'end_merchant_override', 'merchant_overrides',
            open_one.id::text);
  end if;

  if exists (
    select 1 from merchant_overrides
     where merchant_id = m.id
       and daterange(effective_from, effective_to)
           && daterange(effective_from_input, null)
  ) then
    raise exception 'That month overlaps another override on this merchant.'
      using errcode = 'PT409';
  end if;

  insert into merchant_overrides (
    merchant_id, recipient_id, override_pct, effective_from, funded_by
  )
  values (
    m.id, recipient.id, override_pct_input, effective_from_input, funded_by_input
  )
  returning id into new_id;

  insert into audit_log (actor_id, action, table_name, row_id, detail)
  values (auth.uid(), 'set_merchant_override', 'merchant_overrides',
          new_id::text, 'funded_by=' || funded_by_input);

  return new_id;
end;
$function$
;

revoke all on function set_merchant_override(int, uuid, numeric, date, text) from public;
revoke all on function set_merchant_override(int, uuid, numeric, date, text) from anon;
grant execute on function set_merchant_override(int, uuid, numeric, date, text) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_merchant_rep_share(merchant_id_input integer, primary_agent_id_input uuid, secondary_agent_id_input uuid, primary_rep_pct_input numeric, secondary_rep_pct_input numeric, effective_from_input date)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  m          merchants;
  rep        profiles;
  owner_name text;
  latest     date;
  open_share merchant_rep_shares;
  new_id     int;
  recipient  text;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = 'PT403';
  end if;

  -- Partner login (20261217163453): a live partner login is never a share party.
  if exists (select 1 from agent_delegates
              where delegate_id in (primary_agent_id_input, secondary_agent_id_input)
                and revoked_at is null) then
    raise exception 'A partner login cannot be a party to a shared account. Name the rep whose book they work.'
      using errcode = 'PT409';
  end if;

  perform pg_advisory_xact_lock(hashtext('tapswipe.merchant_rep_shares'));

  if merchant_id_input is null or primary_agent_id_input is null
     or secondary_agent_id_input is null or primary_rep_pct_input is null
     or secondary_rep_pct_input is null or effective_from_input is null then
    raise exception 'Every field is required to set a shared account.'
      using errcode = '22023';
  end if;

  select * into m from merchants where id = merchant_id_input;
  if not found then
    raise exception 'merchant not found' using errcode = 'PT404';
  end if;

  if m.mid is null or btrim(m.mid) = '' then
    raise exception 'This merchant has no MID, so no residual could ever match a share on it. Add the MID first.'
      using errcode = 'PT409';
  end if;

  if primary_agent_id_input = secondary_agent_id_input then
    raise exception 'The signer and the partner must be two different reps.'
      using errcode = '22023';
  end if;

  -- Both reps must exist and be active. A NEW share naming someone who has
  -- left is almost certainly a mistake (design §9, Q10); an existing share
  -- keeps paying a rep deactivated later, which is a different question.
  for rep in
    select * from profiles
     where id in (primary_agent_id_input, secondary_agent_id_input)
  loop
    if not rep.is_active then
      raise exception '% is deactivated, so a new share cannot name them.', rep.full_name
        using errcode = 'PT409';
    end if;
  end loop;
  if (select count(*) from profiles
       where id in (primary_agent_id_input, secondary_agent_id_input)) <> 2 then
    raise exception 'rep not found' using errcode = 'PT404';
  end if;

  -- The owner rule (memo §2.5, A22): residuals are paid to the merchant's
  -- owner, so the owner is the only possible signer.
  if primary_agent_id_input <> m.agent_id then
    select full_name into owner_name from profiles where id = m.agent_id;
    raise exception 'The signer of a shared account is the merchant''s owner, %. Name them as the signer, or move the merchant first.',
      coalesce(owner_name, 'its owner')
      using errcode = 'PT409';
  end if;

  -- An override is paid out of the parties' side, so its recipient cannot
  -- be one of them (memo §4.1; 20261102120000).
  select p.full_name into recipient
    from merchant_overrides o
    join profiles p on p.id = o.recipient_id
   where o.merchant_id = m.id
     and o.recipient_id in (primary_agent_id_input, secondary_agent_id_input)
     and daterange(o.effective_from, o.effective_to)
         && daterange(effective_from_input, null)
   limit 1;
  if recipient is not null then
    raise exception '% receives this merchant''s override, so they cannot also be a party to its shared account. End the override first.',
      recipient
      using errcode = 'PT409';
  end if;

  if m.split_agent_pct is null then
    raise exception 'This merchant has no split rate yet. Set its rate before sharing it.'
      using errcode = 'PT409';
  end if;

  if m.split_agent_pct = 0 then
    raise exception 'This merchant''s rate is 0, so there is no rep side to share.'
      using errcode = 'PT409';
  end if;

  if primary_rep_pct_input <> round(primary_rep_pct_input, 2)
     or secondary_rep_pct_input <> round(secondary_rep_pct_input, 2)
     or primary_rep_pct_input <= 0 or secondary_rep_pct_input <= 0
     or primary_rep_pct_input + secondary_rep_pct_input <> m.split_agent_pct then
    raise exception 'The two shares must each be above 0, in hundredths at most, and add up to this merchant''s rate: %.',
      trim_scale(m.split_agent_pct)
      using errcode = '22023';
  end if;

  if extract(day from effective_from_input) <> 1 then
    raise exception 'A share starts on the first day of a month.'
      using errcode = '22023';
  end if;

  select max(period) into latest
    from rep_payout_rows
   where (merchant_id = m.id or mid = m.mid)
     and line_kind = 'import';

  if latest is not null and effective_from_input <= latest then
    raise exception '% is already committed for this MID. A share can only start after it; earlier months are corrected with an adjustment.',
      to_char(latest, 'FMMonth YYYY')
      using errcode = 'PT409';
  end if;

  select * into open_share
    from merchant_rep_shares
   where merchant_id = m.id and effective_to is null;

  if found then
    if open_share.effective_from >= effective_from_input then
      raise exception 'This merchant already has a share starting %. Cancel or end that one first.',
        to_char(open_share.effective_from, 'FMMonth YYYY')
        using errcode = 'PT409';
    end if;

    update merchant_rep_shares
       set effective_to = effective_from_input
     where id = open_share.id;

    insert into audit_log (actor_id, action, table_name, row_id)
    values (auth.uid(), 'end_merchant_rep_share', 'merchant_rep_shares',
            open_share.id::text);
  end if;

  -- Overlap with a share that is already closed but runs past the new start
  -- (one ended in the future). The new share is open-ended, so anything
  -- reaching past effective_from_input collides.
  if exists (
    select 1 from merchant_rep_shares
     where merchant_id = m.id
       and daterange(effective_from, effective_to)
           && daterange(effective_from_input, null)
  ) then
    raise exception 'That month overlaps another share on this merchant.'
      using errcode = 'PT409';
  end if;

  insert into merchant_rep_shares (
    merchant_id, primary_agent_id, secondary_agent_id,
    primary_rep_pct, secondary_rep_pct, effective_from
  )
  values (
    m.id, primary_agent_id_input, secondary_agent_id_input,
    primary_rep_pct_input, secondary_rep_pct_input, effective_from_input
  )
  returning id into new_id;

  insert into audit_log (actor_id, action, table_name, row_id)
  values (auth.uid(), 'set_merchant_rep_share', 'merchant_rep_shares',
          new_id::text);

  return new_id;
end;
$function$
;

revoke all on function set_merchant_rep_share(int, uuid, uuid, numeric, numeric, date) from public;
revoke all on function set_merchant_rep_share(int, uuid, uuid, numeric, numeric, date) from anon;
grant execute on function set_merchant_rep_share(int, uuid, uuid, numeric, numeric, date) to authenticated, service_role;
