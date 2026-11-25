-- =====================================================================
-- BULK "ASSIGN AGENT": move_merchants() (20261125140000) — phase 1c of
-- docs/design/merchants-and-dashboard.md (§1.5.3).
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- move_merchants(merchant_ids, to_agent_id, reason, expected, apply) moves up
-- to 200 merchants into another rep's book. Moving a merchant changes who is
-- paid its residuals from the next month committed, so it is a payroll change:
-- a PREVIEW first, a written reason, all or nothing, and an audit row per
-- merchant.
--
-- ONE FUNCTION, CALLED TWICE. apply => false is the preview: it decides every
-- merchant and writes nothing. apply => true decides everything AGAIN under
-- locks and then writes all of it or none of it. The rules exist once, here,
-- so the preview can never disagree with the apply (the
-- share_correction_posting_period() lesson).
--
--   * security definer, search_path pinned, is_admin() FIRST (PT403). Definer
--     because it must call merchant_has_live_share() /
--     merchant_has_live_override() (no client EXECUTE) and write audit_log
--     (no insert policy).
--   * 1-200 ids, no nulls, no duplicates; to_agent_id required; reason 10-500
--     characters after trim (the Reopen rule); on apply, `expected` is
--     required -- {"<merchant id>": "<owner uuid at preview>"}, built from the
--     preview's result. All 22023.
--   * LOCKS on apply, in the order every money function takes them: the share
--     advisory lock hashtext('tapswipe.merchant_rep_shares'), then the
--     merchants rows, FOR UPDATE, in id order.
--   * Each merchant, in id order, is one of:
--       changes    -- it moves;
--       unchanged  -- already in the target's book; skipped, writes nothing;
--       refused    -- with a code:
--         not_found              no such merchant (or deleted since)
--         changed_since_preview  apply only: its owner is not the one the
--                                preview showed (or it was not previewed)
--         target_not_found       to_agent_id is no profile
--         target_inactive        to_agent_id is deactivated (the house profile
--                                is an ordinary profile and is allowed)
--         live_share             a shared-account split is live; end it first
--         live_override          an override is live -- ANY override, owner-
--                                or company-funded (20261116120000 kept that
--                                rule in guard_merchant_split_and_owner())
--     plus awaiting_commit (a warning, not a refusal): its MID or id is on a
--     row of a residual batch still in 'review'. commit v3 refuses a row whose
--     owner changed after the read, so that file must be read again.
--   * APPLY IS ALL OR NOTHING. Any refused merchant raises PT409, its message
--     the count and its DETAIL the refused list as JSON
--     ([{merchant_id, code, message}]), and nothing is written. The dialog
--     then offers to continue with the ones that can move, which is a NEW
--     preview of just those ids.
--   * AUDIT, failing closed, no exception handler: one audit_log row per moved
--     merchant -- action 'move_merchant', table_name 'merchants', row_id the
--     merchant id, detail '<from name> -> <to name>; reason: <reason>' (names
--     cut to 200 characters each, so the detail fits its 1000). The owner
--     change also fires log_cross_agent_change() (a second, coarser
--     record_reassigned row -- the documented deliberate duplication).
--   * guard_merchant_split_and_owner() still runs under the UPDATE and
--     refuses the same two cases (live share, live override): this function's
--     check names them all at once, the trigger is the backstop.
--
-- PAID MONTHS. Nothing here touches the ledger. A committed month changes only
-- by a replace, which pays the WHOLE month again from the owners and rates at
-- that moment, and a replace (like a delete) is refused once the month is
-- marked paid; a paid month is corrected only by an adjustment line. So a move
-- cannot change a paid month, and is not refused because the merchant has
-- one (docs/claude/merchants-build-decisions.md, A1).
--
-- Result (jsonb): {applied, to, to_name, changes, unchanged, refused,
-- entries: [{merchant_id, dba, mid, from, from_name, to, to_name, outcome,
-- code, message, awaiting_commit}], awaiting: [{batch_id, processor, period}]}
-- -- awaiting lists the review batches carrying a merchant that would move.
-- =====================================================================
create function move_merchants(
  merchant_ids int[],
  to_agent_id  uuid,
  reason       text,
  expected     jsonb default null,
  apply        boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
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
$$;

revoke all on function move_merchants(int[], uuid, text, jsonb, boolean) from public;
revoke all on function move_merchants(int[], uuid, text, jsonb, boolean) from anon;
grant execute on function move_merchants(int[], uuid, text, jsonb, boolean)
  to authenticated, service_role;
