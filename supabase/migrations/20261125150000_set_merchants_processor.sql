-- =====================================================================
-- BULK "UPDATE PROCESSOR": set_merchants_processor() (20261125150000) —
-- phase 1c of docs/design/merchants-and-dashboard.md (§1.5.3).
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- set_merchants_processor(merchant_ids, processor_code, reason, expected,
-- apply) sets the processor of up to 200 merchants. Residual files are matched
-- to merchants by MID, not by processor, so this does not change a rate or who
-- is paid; it changes which processor's file is EXPECTED to carry the MID (a
-- file from another processor asks the admin to confirm a processor_mismatch).
-- The owner asked for it to be handled as a payroll change all the same:
-- preview, reason, all or nothing, audited -- the shape of move_merchants()
-- (20261125140000), whose header explains it in full.
--
--   * security definer, search_path pinned, is_admin() FIRST (PT403).
--   * 1-200 distinct ids; reason 10-500 characters; `expected` required on
--     apply -- {"<merchant id>": "<processor code at preview>" | null}. 22023.
--   * processor_code NULL means "Not set", which is allowed. Any other value
--     must be a processors.code: otherwise every merchant is refused
--     unknown_processor (the foreign key would refuse it; this says so first
--     and by name).
--   * Locks on apply: the share advisory lock, then the merchants rows FOR
--     UPDATE in id order (the order every money function uses).
--   * Outcomes per merchant: changes | unchanged | refused (not_found,
--     changed_since_preview, unknown_processor), and awaiting_commit when the
--     merchant is on a row of a batch still in 'review' (commit v3 will ask
--     to confirm a processor mismatch there).
--   * Apply is all or nothing: a refusal raises PT409 with the refused list
--     as JSON in DETAIL and writes nothing.
--   * One audit_log row per changed merchant: action
--     'set_merchant_processor', table_name 'merchants', row_id the merchant
--     id, detail '<old or "not set"> -> <new or "not set">; reason: <reason>'.
--     No exception handler (fails closed).
--   * Never touches the ledger; paid months are untouched by construction
--     (move_merchants' header, "PAID MONTHS").
--
-- Result (jsonb): {applied, to, changes, unchanged, refused, entries:
-- [{merchant_id, dba, mid, from, to, outcome, code, message,
-- awaiting_commit}], awaiting: [{batch_id, processor, period}]}.
-- =====================================================================
create function set_merchants_processor(
  merchant_ids   int[],
  processor_code text,
  reason         text,
  expected       jsonb default null,
  apply          boolean default false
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
  known       boolean;
  r           record;
  outcome     text;
  rcode        text;
  msg         text;
  waiting     boolean;
  entries     jsonb := '[]'::jsonb;
  refused     jsonb := '[]'::jsonb;
  changing    int[] := '{}';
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
    raise exception 'At most 200 merchants can be changed at once.' using errcode = '22023';
  end if;
  if array_position(merchant_ids, null) is not null then
    raise exception 'A merchant id is missing.' using errcode = '22023';
  end if;
  select array_agg(distinct i order by i) into ids from unnest(merchant_ids) i;
  if cardinality(ids) <> cardinality(merchant_ids) then
    raise exception 'A merchant is listed twice.' using errcode = '22023';
  end if;
  if length(why) < 10 or length(why) > 500 then
    raise exception 'Give a reason of 10 to 500 characters. It is kept in the audit log.'
      using errcode = '22023';
  end if;
  if doing and (expected is null or jsonb_typeof(expected) <> 'object') then
    raise exception 'Preview the change before applying it.' using errcode = '22023';
  end if;

  if doing then
    perform pg_advisory_xact_lock(hashtext('tapswipe.merchant_rep_shares'));
    perform 1 from merchants where id = any(ids) order by id for update;
  end if;

  known := processor_code is null
           or exists (select 1 from processors where code = processor_code);

  for r in
    select i.id as merchant_id, m.id as found, m.dba, m.mid, m.processor
      from unnest(ids) as i(id)
      left join merchants m on m.id = i.id
     order by i.id
  loop
    rcode := null;
    if r.found is null then
      outcome := 'refused'; rcode := 'not_found';
      msg := 'This merchant no longer exists.';
    elsif doing and (not (expected ? r.merchant_id::text)
                     or (expected ->> r.merchant_id::text) is distinct from r.processor) then
      outcome := 'refused'; rcode := 'changed_since_preview';
      msg := 'Its processor changed after the preview. Preview again.';
    elsif r.processor is not distinct from processor_code then
      outcome := 'unchanged';
      msg := 'Already set to this processor.';
    elsif not known then
      outcome := 'refused'; rcode := 'unknown_processor';
      msg := '"' || processor_code || '" is not a processor in the CRM.';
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
      changing := changing || r.merchant_id;
    elsif outcome = 'unchanged' then
      n_unchanged := n_unchanged + 1;
    else
      n_refused := n_refused + 1;
      refused := refused || jsonb_build_object('merchant_id', r.merchant_id, 'code', rcode,
                                               'message', msg);
    end if;

    entries := entries || jsonb_build_object(
      'merchant_id', r.merchant_id, 'dba', r.dba, 'mid', r.mid,
      'from', r.processor, 'to', processor_code,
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
                   join merchants m on m.id = any(changing)
                  where x.batch_id = b.id
                    and (x.merchant_id = m.id
                         or (m.mid is not null and mid_key(x.mid_raw) = mid_key(m.mid))));

  if doing then
    if n_refused > 0 then
      raise exception '% of these merchants cannot be changed, so none were. Preview again to continue with the others.', n_refused
        using errcode = 'PT409', detail = refused::text;
    end if;

    if n_changes > 0 then
      insert into audit_log (actor_id, action, table_name, row_id, detail)
      select auth.uid(), 'set_merchant_processor', 'merchants', m.id::text,
             coalesce(m.processor, 'not set') || ' -> ' || coalesce(processor_code, 'not set')
             || '; reason: ' || why
        from merchants m
       where m.id = any(changing)
       order by m.id;

      update merchants set processor = processor_code where id = any(changing);
    end if;
  end if;

  return jsonb_build_object(
    'applied', doing, 'to', processor_code,
    'changes', n_changes, 'unchanged', n_unchanged, 'refused', n_refused,
    'entries', entries, 'awaiting', awaiting);
end;
$$;

revoke all on function set_merchants_processor(int[], text, text, jsonb, boolean) from public;
revoke all on function set_merchants_processor(int[], text, text, jsonb, boolean) from anon;
grant execute on function set_merchants_processor(int[], text, text, jsonb, boolean)
  to authenticated, service_role;
