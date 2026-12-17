-- Partner login, step 1: ROLLBACK. NOT a migration.
--
-- Undoes 20261217163453_partner_login_delegates.sql. If it is ever needed,
-- copy it into a new forward migration (npx supabase migration new
-- partner_login_rollback_1) and ship that through the usual path
-- (docs/design/partner-login-build-prompts.md §6). Do not run it by hand.
--
-- What it does, in one transaction:
--   1. Refuses (raises) while any live delegation exists: remove partner
--      access first (revoke_agent_delegate), so nobody loses a login's book
--      without an audited decision.
--   2. Restores the five guarded functions to their text before
--      20261217163453 (set_user_role 20260811094500, set_agent_number
--      20260817101500, move_merchants 20261125140000, set_merchant_override
--      20261116120000, set_merchant_rep_share 20261102120000), with their
--      privilege lines.
--   3. Drops my_acting_context(), acting_agent_id(), add_agent_delegate(),
--      revoke_agent_delegate() and the agent_delegates table (its policy,
--      indexes and history rows go with it; audit_log keeps the record).
--
-- tests/rls/partner-login-rollback.test.ts proves the result equals the
-- schema before 20261217163453: the same pg_policies and the same
-- pg_get_functiondef text for the five functions, and no agent_delegates
-- object left.

do $$
begin
  if exists (select 1 from agent_delegates where revoked_at is null) then
    raise exception 'partner-login-rollback-1: % live partner login(s). Remove partner access first.',
      (select count(*) from agent_delegates where revoked_at is null);
  end if;
end
$$;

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

drop function my_acting_context();
drop function acting_agent_id();
drop function add_agent_delegate(uuid, uuid, text);
drop function revoke_agent_delegate(bigint, text);
drop table agent_delegates;
