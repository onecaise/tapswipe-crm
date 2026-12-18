-- =====================================================================
-- PARTNER LOGIN, STEP 2: the core owner policies, definer functions,
-- authorship and audit (20261218150714) -- docs/design/partner-login.md
-- (the memo) and docs/design/partner-login-build-prompts.md (the build
-- plan, Prompt 2).
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- After this, a partner login sees and works its principal's book in the
-- core tables, at the database layer. With no agent_delegates row (prod
-- until step 4) acting_agent_id() is exactly auth.uid() for every caller,
-- so nothing anyone sees changes; tests/rls/partner-login-equivalence.test.ts
-- proves it against the schema before this migration.
--
--   0. acting_agent_id(): plpgsql now, with a fast path. A caller with no
--      live delegation gets auth.uid() straight back after one probe of
--      the partial unique index (active or not, which is what keeps every
--      switched function's answer to a deactivated rep -- "account is
--      deactivated" -- exactly as it was; every policy still pairs the
--      helper with is_active_agent()). A partner gets the principal's id
--      when both are active role 'agent', else null, never their own id.
--   1. The 40 owner policies: drop / create with the same names; the only
--      change in each is auth.uid() -> (select acting_agent_id()) on the
--      owner column, the (select ...) making it one InitPlan per statement.
--      auth.uid() stays for support_ticket_replies.author_id, both
--      bug_reports policies and the profiles own-row policy.
--   2. notes.created_by, tasks.created_by: the real author. uuid not null
--      default auth.uid() references profiles(id) (NO ACTION; profiles FKs
--      28 -> 30). Backfilled from the row's cross_agent_insert audit actor,
--      else agent_id. set_created_by() (before insert) forces auth.uid()
--      for a client role, so a client cannot spoof it, and uses
--      coalesce(auth.uid(), agent_id) where there is no JWT user. No client
--      UPDATE of it: tasks' table-level UPDATE becomes column-level.
--   3. check_duplicates, submit_pre_app, reopen_pre_app,
--      pre_app_missing_fields, pre_app_secrets_presence,
--      delete_draft_pre_app, delete_lost_lead: the owner test reads the
--      acting id; null is a refusal (explicit "is not null" / "is distinct
--      from"). Audit actors stay auth.uid().
--   4. move_lead_to_lost (still invoker): the Lost note's agent_id is the
--      lead's owner, created_by the person. It was the one place that
--      wrote auth.uid() into an owner column.
--   5. log_cross_agent_change(), log_cross_agent_reply(): a partner
--      writing in the principal's book is delegate_insert / _update /
--      _delete, read through acting_agent_id(). actor_id stays auth.uid().
--      No exception handler: both still fail closed.
--
-- Rollback: scripts/partner-login-rollback-2.sql (not a migration).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. acting_agent_id(): the fast path for everyone but a partner login.
-- ---------------------------------------------------------------------
create or replace function acting_agent_id()
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  d   agent_delegates;
begin
  -- Every caller but a partner login takes this path: one probe of the
  -- partial unique index agent_delegates_one_live_per_delegate, and
  -- auth.uid() back, exactly as before this feature (an inactive rep
  -- included: every policy pairs this with is_active_agent(), and the
  -- definers keep their own "account is deactivated" refusal).
  select * into d
    from agent_delegates
   where delegate_id = uid and revoked_at is null;
  if not found then
    return uid;
  end if;

  -- A partner login: both people active role 'agent', or no book at all.
  -- Never falls back to uid.
  if exists (select 1 from profiles me
              where me.id = uid and me.is_active and me.role = 'agent')
     and exists (select 1 from profiles pr
                  where pr.id = d.principal_id and pr.is_active and pr.role = 'agent') then
    return d.principal_id;
  end if;
  return null;
end;
$$;

revoke all on function acting_agent_id() from public;
revoke all on function acting_agent_id() from anon;
grant execute on function acting_agent_id() to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 1. The 40 owner policies. Same names, same commands; the only change in
--    each expression is auth.uid() -> (select acting_agent_id()) on the
--    owner column. support_ticket_replies keeps author_id = auth.uid().
-- ---------------------------------------------------------------------
drop policy "select own or admin" on leads;
create policy "select own or admin" on leads
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own" on leads;
create policy "insert own" on leads
  for insert
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "update own or admin" on leads;
create policy "update own or admin" on leads
  for update
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin())
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on ghost_sheets;
create policy "select own or admin" on ghost_sheets
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own" on ghost_sheets;
create policy "insert own" on ghost_sheets
  for insert
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "update own or admin" on ghost_sheets;
create policy "update own or admin" on ghost_sheets
  for update
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin())
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on pre_apps;
create policy "select own or admin" on pre_apps
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own" on pre_apps;
create policy "insert own" on pre_apps
  for insert
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "update own or admin" on pre_apps;
create policy "update own or admin" on pre_apps
  for update
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin())
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on support_tickets;
create policy "select own or admin" on support_tickets
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own" on support_tickets;
create policy "insert own" on support_tickets
  for insert
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "update own or admin" on support_tickets;
create policy "update own or admin" on support_tickets
  for update
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin())
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on tasks;
create policy "select own or admin" on tasks
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own" on tasks;
create policy "insert own" on tasks
  for insert
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "update own or admin" on tasks;
create policy "update own or admin" on tasks
  for update
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin())
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on quotes;
create policy "select own or admin" on quotes
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "update own or admin" on quotes;
create policy "update own or admin" on quotes
  for update
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin())
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own, linked only to what the caller can see" on quotes;
create policy "insert own, linked only to what the caller can see" on quotes
  for insert
  with check ((((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin()) and (lead_id is null or exists (select 1 from leads where leads.id = quotes.lead_id)) and (merchant_id is null or exists (select 1 from merchants where merchants.id = quotes.merchant_id)));

drop policy "select own or admin" on merchants;
create policy "select own or admin" on merchants
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on notes;
create policy "select own or admin" on notes
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own" on notes;
create policy "insert own" on notes
  for insert
  with check (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on rep_payout_rows;
create policy "select own or admin" on rep_payout_rows
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "select own or admin" on marketing_material_events;
create policy "select own or admin" on marketing_material_events
  for select
  using (((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin());

drop policy "insert own via own lead" on marketing_material_events;
create policy "insert own via own lead" on marketing_material_events
  for insert
  with check ((((agent_id = (select acting_agent_id())) and is_active_agent()) or is_admin()) and (lead_id is null or is_admin() or exists (select 1 from leads where leads.id = marketing_material_events.lead_id and leads.agent_id = (select acting_agent_id()))));

drop policy "select via parent pre_app" on pre_app_owners;
create policy "select via parent pre_app" on pre_app_owners
  for select
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_owners.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "insert via parent pre_app" on pre_app_owners;
create policy "insert via parent pre_app" on pre_app_owners
  for insert
  with check (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_owners.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "update via parent pre_app" on pre_app_owners;
create policy "update via parent pre_app" on pre_app_owners
  for update
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_owners.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))))
  with check (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_owners.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "delete via parent pre_app" on pre_app_owners;
create policy "delete via parent pre_app" on pre_app_owners
  for delete
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_owners.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "select via parent pre_app" on pre_app_terminal;
create policy "select via parent pre_app" on pre_app_terminal
  for select
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_terminal.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "insert via parent pre_app" on pre_app_terminal;
create policy "insert via parent pre_app" on pre_app_terminal
  for insert
  with check (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_terminal.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "update via parent pre_app" on pre_app_terminal;
create policy "update via parent pre_app" on pre_app_terminal
  for update
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_terminal.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))))
  with check (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_terminal.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "delete via parent pre_app" on pre_app_terminal;
create policy "delete via parent pre_app" on pre_app_terminal
  for delete
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_terminal.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "select via parent pre_app" on pre_app_business_profile;
create policy "select via parent pre_app" on pre_app_business_profile
  for select
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_business_profile.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "insert via parent pre_app" on pre_app_business_profile;
create policy "insert via parent pre_app" on pre_app_business_profile
  for insert
  with check (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_business_profile.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "update via parent pre_app" on pre_app_business_profile;
create policy "update via parent pre_app" on pre_app_business_profile
  for update
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_business_profile.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))))
  with check (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_business_profile.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "delete via parent pre_app" on pre_app_business_profile;
create policy "delete via parent pre_app" on pre_app_business_profile
  for delete
  using (is_admin() or (is_active_agent() and exists (select 1 from pre_apps where pre_apps.id = pre_app_business_profile.pre_app_id and pre_apps.agent_id = (select acting_agent_id()))));

drop policy "select via own quote" on quote_line_items;
create policy "select via own quote" on quote_line_items
  for select
  using ((is_active_agent() and exists (select 1 from quotes where quotes.id = quote_line_items.quote_id and quotes.agent_id = (select acting_agent_id()))) or is_admin());

drop policy "insert via own quote" on quote_line_items;
create policy "insert via own quote" on quote_line_items
  for insert
  with check ((is_active_agent() and exists (select 1 from quotes where quotes.id = quote_line_items.quote_id and quotes.agent_id = (select acting_agent_id()))) or is_admin());

drop policy "select via parent ticket" on support_ticket_replies;
create policy "select via parent ticket" on support_ticket_replies
  for select
  using (is_admin() or (is_active_agent() and exists (select 1 from support_tickets where support_tickets.id = support_ticket_replies.ticket_id and support_tickets.agent_id = (select acting_agent_id()))));

drop policy "insert via parent ticket" on support_ticket_replies;
create policy "insert via parent ticket" on support_ticket_replies
  for insert
  with check (author_id = auth.uid() and (is_admin() or (is_active_agent() and exists (select 1 from support_tickets where support_tickets.id = support_ticket_replies.ticket_id and support_tickets.agent_id = (select acting_agent_id())))));

-- ---------------------------------------------------------------------
-- 2. notes.created_by and tasks.created_by: the real author.
-- ---------------------------------------------------------------------
alter table notes add column created_by uuid references profiles(id);
alter table tasks add column created_by uuid references profiles(id);

-- Backfill. An admin's note on a rep's record has the rep's agent_id, so
-- agent_id alone would credit the rep: where audit_log holds the row's
-- cross_agent_insert with an actor, that actor wrote it; otherwise the
-- owner did (agent_id was the author until now). The audit triggers are
-- off for these two UPDATEs only (they would log every existing row as a
-- cross_agent_update by nobody) and on again before anything else runs.
alter table notes disable trigger notes_audit_cross_agent;
alter table tasks disable trigger tasks_audit_cross_agent;

do $$
declare
  notes_audit int;
  notes_owner int;
  tasks_audit int;
  tasks_owner int;
begin
  update notes n
     set created_by = a.actor_id
    from (select distinct on (row_id) row_id, actor_id
            from audit_log
           where table_name = 'notes' and action = 'cross_agent_insert'
             and actor_id is not null
           order by row_id, id) a
   where a.row_id = n.id::text;
  get diagnostics notes_audit = row_count;
  update notes set created_by = agent_id where created_by is null;
  get diagnostics notes_owner = row_count;

  update tasks t
     set created_by = a.actor_id
    from (select distinct on (row_id) row_id, actor_id
            from audit_log
           where table_name = 'tasks' and action = 'cross_agent_insert'
             and actor_id is not null
           order by row_id, id) a
   where a.row_id = t.id::text;
  get diagnostics tasks_audit = row_count;
  update tasks set created_by = agent_id where created_by is null;
  get diagnostics tasks_owner = row_count;

  raise notice 'created_by backfill: notes % from audit_log, % from agent_id; tasks % from audit_log, % from agent_id',
    notes_audit, notes_owner, tasks_audit, tasks_owner;
end $$;

alter table notes enable trigger notes_audit_cross_agent;
alter table tasks enable trigger tasks_audit_cross_agent;

alter table notes alter column created_by set not null;
alter table notes alter column created_by set default auth.uid();
alter table tasks alter column created_by set not null;
alter table tasks alter column created_by set default auth.uid();

create function set_created_by()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  -- A client (PostgREST as authenticated, or an invoker function it calls)
  -- is always the person signed in: whatever it sent is overwritten. A null
  -- uid here fails the not null, which is the refusal it should be.
  if current_user in ('authenticated', 'anon') then
    new.created_by := auth.uid();
  else
    -- No JWT user (service role, seed scripts, fixtures, imports): the
    -- signed-in person if a definer function is acting for one, else the
    -- row's owner, as every note and task was before this column.
    new.created_by := coalesce(auth.uid(), new.agent_id);
  end if;
  return new;
end;
$$;

revoke all on function set_created_by() from public;
revoke all on function set_created_by() from anon, authenticated;

create trigger notes_set_created_by
  before insert on notes
  for each row execute function set_created_by();
create trigger tasks_set_created_by
  before insert on tasks
  for each row execute function set_created_by();

-- No client UPDATE of created_by. notes has no UPDATE grant at all; tasks
-- had a table-level one, which would cover the new column, so it becomes
-- column-level over exactly the columns it had.
revoke update on tasks from authenticated;
grant update (id, agent_id, owner_type, owner_id, title, due_date, completed, created_at)
  on tasks to authenticated;

-- ---------------------------------------------------------------------
-- 3. The definer functions that decide ownership: the acting id.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_duplicates(contact_email_input text DEFAULT NULL::text, contact_phone_input text DEFAULT NULL::text, business_phone_input text DEFAULT NULL::text, mobile_phone_input text DEFAULT NULL::text, website_input text DEFAULT NULL::text, dba_input text DEFAULT NULL::text, legal_name_input text DEFAULT NULL::text, address_input text DEFAULT NULL::text, city_input text DEFAULT NULL::text, state_input text DEFAULT NULL::text, zip_input text DEFAULT NULL::text, exclude_lead_id integer DEFAULT NULL::integer, name_threshold real DEFAULT 0.4)
 RETURNS TABLE(visibility text, record_type text, record_id integer, title text, subtitle text, matched_field text, strength text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  -- Whose book "own" means (20261218150714): the caller's, or for a partner
  -- login their principal's. null (a partner whose principal is off) is never
  -- own: every match comes back redacted.
  book            uuid := acting_agent_id();
  caller_is_admin boolean;
  email_key text := dup_email(contact_email_input);
  host_key  text := dup_host(website_input);
  dba_key   text := nullif(btrim(coalesce(dba_input, '')), '');
  legal_key text := nullif(btrim(coalesce(legal_name_input, '')), '');
  addr_key  text := nullif(btrim(coalesce(address_input, '')), '');
  zip_key   text := dup_digits(zip_input);
  city_key  text := nullif(lower(btrim(coalesce(city_input, ''))), '');
  state_key text := nullif(lower(btrim(coalesce(state_input, ''))), '');
  phone_keys text[];
begin
  -- The hand-written guard that pays for `security definer`. RLS is doing none
  -- of the work below, so this is the only thing standing between a caller and
  -- a cross-book read. is_active_agent() tests `is_active` rather than role, so
  -- it covers admins too and refuses a deactivated account whose JWT is still
  -- within its hour.
  if not is_active_agent() then
    raise exception 'not authorised' using errcode = 'PT403';
  end if;

  caller_is_admin := is_admin();

  -- Seven digits, not one. See the note above: a short fragment matches a large
  -- slice of the book and teaches reps to dismiss the warning unread.
  phone_keys := array(
    select d from unnest(array[
      dup_digits(contact_phone_input),
      dup_digits(business_phone_input),
      dup_digits(mobile_phone_input)
    ]) as d
    where d is not null and length(d) >= 7
  );
  if cardinality(phone_keys) = 0 then
    phone_keys := null;
  end if;

  if name_threshold is null or name_threshold <= 0 or name_threshold > 1 then
    name_threshold := 0.4;
  end if;
  -- Transaction-local, so it cannot leak into anything else the caller does.
  perform set_config('pg_trgm.similarity_threshold', name_threshold::text, true);

  return query
  with hits as (
    -- ---- leads: exact tier ----
    select 'lead'::text as record_type, l.id as record_id, l.agent_id,
           coalesce(l.dba, l.contact_name, 'Lead #' || l.id) as title,
           l.contact_name as subtitle,
           'contact_email'::text as matched_field, 'exact'::text as strength
      from leads l
     where email_key is not null
       and (exclude_lead_id is null or l.id <> exclude_lead_id)
       and dup_email(l.contact_email) = email_key

    union all
    select 'lead', l.id, l.agent_id,
           coalesce(l.dba, l.contact_name, 'Lead #' || l.id), l.contact_name,
           'phone', 'exact'
      from leads l
     where phone_keys is not null
       and (exclude_lead_id is null or l.id <> exclude_lead_id)
       and (dup_digits(l.contact_phone)  = any(phone_keys)
         or dup_digits(l.business_phone) = any(phone_keys)
         or dup_digits(l.mobile_phone)   = any(phone_keys))

    union all
    select 'lead', l.id, l.agent_id,
           coalesce(l.dba, l.contact_name, 'Lead #' || l.id), l.contact_name,
           'website', 'exact'
      from leads l
     where host_key is not null
       and (exclude_lead_id is null or l.id <> exclude_lead_id)
       and dup_host(l.website) = host_key

    -- ---- leads: fuzzy tier ----
    union all
    select 'lead', l.id, l.agent_id,
           coalesce(l.dba, l.contact_name, 'Lead #' || l.id), l.contact_name,
           'name', 'fuzzy'
      from leads l
     where (dba_key is not null or legal_key is not null)
       and (exclude_lead_id is null or l.id <> exclude_lead_id)
       and ((dba_key   is not null and (l.dba % dba_key   or l.merchant_legal_name % dba_key))
         or (legal_key is not null and (l.dba % legal_key or l.merchant_legal_name % legal_key)))
       and greatest(
             coalesce(similarity(l.dba, dba_key), 0),
             coalesce(similarity(l.merchant_legal_name, dba_key), 0),
             coalesce(similarity(l.dba, legal_key), 0),
             coalesce(similarity(l.merchant_legal_name, legal_key), 0)
           ) >= name_threshold

    union all
    -- An address alone means nothing -- "100 Main St" exists in every town in
    -- the country. Scoped by zip, falling back to city+state when no zip was
    -- given, so this can only fire on somewhere actually nearby.
    select 'lead', l.id, l.agent_id,
           coalesce(l.dba, l.contact_name, 'Lead #' || l.id), l.contact_name,
           'address', 'fuzzy'
      from leads l
     where addr_key is not null
       and (exclude_lead_id is null or l.id <> exclude_lead_id)
       and (
             (zip_key is not null and dup_digits(l.zip) = zip_key)
          or (zip_key is null and city_key is not null and state_key is not null
              and lower(btrim(l.city)) = city_key
              and lower(btrim(l.state)) = state_key)
           )
       and l.address % addr_key
       and similarity(l.address, addr_key) >= name_threshold

    -- ---- ghost sheets ----
    union all
    select 'ghost_sheet', g.id, g.agent_id,
           coalesce(g.dba, g.contact_name, 'Ghost sheet #' || g.id), g.contact_name,
           'phone', 'exact'
      from ghost_sheets g
     where phone_keys is not null
       and dup_digits(g.contact_phone) = any(phone_keys)

    union all
    select 'ghost_sheet', g.id, g.agent_id,
           coalesce(g.dba, g.contact_name, 'Ghost sheet #' || g.id), g.contact_name,
           'name', 'fuzzy'
      from ghost_sheets g
     where (dba_key is not null or legal_key is not null)
       and ((dba_key is not null and g.dba % dba_key)
         or (legal_key is not null and g.dba % legal_key))
       and greatest(
             coalesce(similarity(g.dba, dba_key), 0),
             coalesce(similarity(g.dba, legal_key), 0)
           ) >= name_threshold

    -- ---- merchants ----
    -- The costliest miss: a rep starting to work an account the company
    -- already has. No contact columns exist here, so name is the whole
    -- surface and nothing from merchants is ever `exact`.
    union all
    select 'merchant', m.id, m.agent_id,
           coalesce(m.dba, m.legal_business_name, 'Merchant #' || m.id),
           m.legal_business_name,
           'name', 'fuzzy'
      from merchants m
     where (dba_key is not null or legal_key is not null)
       and ((dba_key   is not null and (m.dba % dba_key   or m.legal_business_name % dba_key))
         or (legal_key is not null and (m.dba % legal_key or m.legal_business_name % legal_key)))
       and greatest(
             coalesce(similarity(m.dba, dba_key), 0),
             coalesce(similarity(m.legal_business_name, dba_key), 0),
             coalesce(similarity(m.dba, legal_key), 0),
             coalesce(similarity(m.legal_business_name, legal_key), 0)
           ) >= name_threshold
  ),
  classified as (
    select case when caller_is_admin or (book is not null and h.agent_id = book) then 'own' else 'redacted' end as vis,
           h.record_type, h.record_id, h.title, h.subtitle, h.matched_field, h.strength
      from hits h
  )
  -- Own rows: one per record, naming its strongest reason. `distinct on`
  -- rather than one row per matched field, so a lead that matches on both
  -- phone and name appears once in the list the rep is shown.
  select c.vis, c.record_type, c.record_id, c.title, c.subtitle,
         c.matched_field, c.strength
    from (
      select distinct on (c2.record_type, c2.record_id) c2.*
        from classified c2
       where c2.vis = 'own'
       order by c2.record_type, c2.record_id,
                case c2.strength when 'exact' then 0 else 1 end,
                c2.matched_field
    ) c

  union all

  -- Redacted rows: AGGREGATED, and that is a disclosure control rather than
  -- tidiness. One row per record would make the row COUNT a report on how many
  -- records exist in books the caller cannot see -- a weaker leak than a name,
  -- but the same kind, and free to avoid. Grouping to
  -- (record_type, matched_field, strength) answers "a match exists, on this
  -- field" and nothing further. record_id, title and subtitle are NULL here by
  -- construction, not by the caller's good manners.
  select 'redacted', c.record_type, null::int, null::text, null::text,
         c.matched_field, c.strength
    from classified c
   where c.vis = 'redacted'
   group by c.record_type, c.matched_field, c.strength

  order by 7, 2, 6;  -- exact before fuzzy, then record type, then field
end;
$function$
;

revoke all on function check_duplicates(text, text, text, text, text, text, text, text, text, text, text, int, real) from public;
revoke all on function check_duplicates(text, text, text, text, text, text, text, text, text, text, text, int, real) from anon;
grant execute on function check_duplicates(text, text, text, text, text, text, text, text, text, text, text, int, real) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.submit_pre_app(pre_app_id_input integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  acting   uuid := acting_agent_id();
  pa       pre_apps;
  rep      profiles;
  missing  jsonb;
  n        int;
begin
  select * into pa from pre_apps where id = pre_app_id_input;
  if not found then
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  if is_admin() then
    null;                       -- an admin may submit on a rep's behalf
  -- The owner test reads the caller's BOOK (20261218150714); null (a partner
  -- whose principal is off) is a refusal, never a pass.
  elsif acting is not null and pa.agent_id = acting then
    -- Telling the OWNER their account is off discloses nothing, and beats
    -- leaving them with an unexplained "not found".
    if not is_active_agent() then
      raise exception 'account is deactivated' using errcode = 'PT403';
    end if;
  else
    -- Byte-for-byte identical to the not-found branch above.
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  if pa.status <> 'draft' then
    raise exception 'pre-app is not a draft (status: %)', pa.status using errcode = 'PT409';
  end if;

  missing := pre_app_missing_fields(pa.id);
  n := jsonb_array_length(missing);
  if n > 0 then
    raise exception '%',
      format('This pre-app cannot be submitted yet. %s missing: %s',
             case when n = 1 then 'One thing is' else n || ' things are' end,
             (select string_agg(m ->> 'label', ' ' order by ord)
                from jsonb_array_elements(missing) with ordinality as e(m, ord)))
      using errcode = 'PT422',
            detail = (select jsonb_agg(m ->> 'code' order by ord)
                        from jsonb_array_elements(missing) with ordinality as e(m, ord))::text;
  end if;

  -- The snapshot (memo §7.1, §0b.4). From the pre-app's rep, not the caller.
  -- rep_identity above guarantees both names are set; the coalesce is the A16
  -- rule written down where it applies (no LLC: the rep's own legal name),
  -- not a path the check above leaves open.
  select * into rep from profiles where id = pa.agent_id;

  perform set_config('tapswipe.pre_app_transition', 'on', true);
  update pre_apps
     set status = 'submitted',
         date_submitted = current_date,
         decline_reason = null,
         rep_legal_name = rep.legal_name,
         rep_llc_legal_name = coalesce(rep.llc_legal_name, rep.legal_name),
         split_agent_pct = rep.split_rate_pct,
         split_company_pct = 100 - rep.split_rate_pct
   where id = pa.id;
  perform set_config('tapswipe.pre_app_transition', '', true);

  insert into audit_log (actor_id, action, table_name, row_id)
  values (auth.uid(), 'submit_pre_app', 'pre_apps', pa.id::text);

  return pa.id;
end;
$function$
;

revoke all on function submit_pre_app(int) from public;
revoke all on function submit_pre_app(int) from anon;
grant execute on function submit_pre_app(int) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reopen_pre_app(pre_app_id_input integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  acting   uuid := acting_agent_id();
  pa pre_apps;
begin
  select * into pa from pre_apps where id = pre_app_id_input;
  if not found then
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  if is_admin() then
    null;
  -- The owner test reads the caller's BOOK (20261218150714); null (a partner
  -- whose principal is off) is a refusal, never a pass.
  elsif acting is not null and pa.agent_id = acting then
    if not is_active_agent() then
      raise exception 'account is deactivated' using errcode = 'PT403';
    end if;
  else
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  if pa.status <> 'declined' then
    raise exception 'only a declined pre-app can be reopened (status: %)', pa.status
      using errcode = 'PT409';
  end if;

  perform set_config('tapswipe.pre_app_transition', 'on', true);
  update pre_apps set status = 'draft' where id = pa.id;
  perform set_config('tapswipe.pre_app_transition', '', true);

  insert into audit_log (actor_id, action, table_name, row_id)
  values (auth.uid(), 'reopen_pre_app', 'pre_apps', pa.id::text);

  return pa.id;
end;
$function$
;

revoke all on function reopen_pre_app(int) from public;
revoke all on function reopen_pre_app(int) from anon;
grant execute on function reopen_pre_app(int) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pre_app_missing_fields(pre_app_id_input integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  acting   uuid := acting_agent_id();
  ws constant text := E' \t\n\r\f\x0b';
  pa pre_apps;
  rep profiles;
  bp pre_app_business_profile;
  o record;
  items jsonb := '[]'::jsonb;
  owner_count int;
  control_count int;
  tax_type_on_file text;
  who text;
  tax_step text;
begin
  select * into pa from pre_apps where id = pre_app_id_input;
  if not found then
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  if is_admin() then
    null;
  -- The owner test reads the caller's BOOK (20261218150714); null (a partner
  -- whose principal is off) is a refusal, never a pass.
  elsif acting is not null and pa.agent_id = acting then
    if not is_active_agent() then
      raise exception 'account is deactivated' using errcode = 'PT403';
    end if;
  else
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  -- Business --------------------------------------------------------------
  if coalesce(btrim(pa.dba_name, ws), '') = '' then
    items := items || jsonb_build_object('code', 'dba_name', 'step', 'business',
      'label', 'A DBA name is required.');
  end if;
  if coalesce(btrim(pa.legal_business_name, ws), '') = '' then
    items := items || jsonb_build_object('code', 'legal_business_name', 'step', 'business',
      'label', 'A legal business name is required.');
  end if;
  if coalesce(btrim(pa.contact_phone, ws), '') = '' then
    items := items || jsonb_build_object('code', 'contact_phone', 'step', 'business',
      'label', 'A contact phone is required.');
  end if;
  if coalesce(btrim(pa.physical_address, ws), '') = '' then
    items := items || jsonb_build_object('code', 'physical_address', 'step', 'business',
      'label', 'A business street address is required.');
  end if;
  -- The location rule (20261013132000), moved here: the same test
  -- approve_pre_app() and merchants_location_guard apply, so a pre-app this
  -- accepts is one approval accepts.
  if coalesce(char_length(norm_city(pa.city)) < 2, true)
     or char_length(btrim(pa.city)) > 60 then
    items := items || jsonb_build_object('code', 'city', 'step', 'business',
      'label', 'A business city is required.');
  end if;
  if coalesce(upper(btrim(pa.state)) !~ '^[A-Z]{2}$', true) then
    items := items || jsonb_build_object('code', 'state', 'step', 'business',
      'label', 'A two-letter business state is required.');
  end if;
  if coalesce(btrim(pa.zip, ws), '') !~ '^\d{5}(-\d{4})?$' then
    items := items || jsonb_build_object('code', 'zip', 'step', 'business',
      'label', 'A business ZIP code is required.');
  end if;
  -- Always 'US' while pre_apps_country_us stands; checked anyway so the rule
  -- lives in the one list and survives that CHECK being relaxed.
  if pa.country is distinct from 'US' then
    items := items || jsonb_build_object('code', 'country', 'step', 'business',
      'label', 'The business country must be United States.');
  end if;
  if coalesce(btrim(pa.legal_entity_type, ws), '') = '' then
    items := items || jsonb_build_object('code', 'legal_entity_type', 'step', 'business',
      'label', 'An entity type is required.');
  end if;
  if coalesce(upper(btrim(pa.state_incorporated)) !~ '^[A-Z]{2}$', true) then
    items := items || jsonb_build_object('code', 'state_incorporated', 'step', 'business',
      'label', 'A state of incorporation is required.');
  end if;
  if coalesce(btrim(pa.business_type, ws), '') = '' then
    items := items || jsonb_build_object('code', 'business_type', 'step', 'business',
      'label', 'A business type is required.');
  end if;
  if coalesce(btrim(pa.bank_name, ws), '') = '' then
    items := items || jsonb_build_object('code', 'bank_name', 'step', 'business',
      'label', 'A bank name is required.');
  end if;
  -- Required and above zero (memo A13): a zero estimate is a placeholder.
  if coalesce(pa.est_annual_volume, 0) <= 0 then
    items := items || jsonb_build_object('code', 'est_annual_volume', 'step', 'business',
      'label', 'Estimated annual volume must be more than zero.');
  end if;
  if coalesce(pa.est_monthly_volume, 0) <= 0 then
    items := items || jsonb_build_object('code', 'est_monthly_volume', 'step', 'business',
      'label', 'Estimated monthly volume must be more than zero.');
  end if;
  if coalesce(pa.est_average_ticket, 0) <= 0 then
    items := items || jsonb_build_object('code', 'est_average_ticket', 'step', 'business',
      'label', 'Estimated average ticket must be more than zero.');
  end if;
  if coalesce(pa.est_high_ticket, 0) <= 0 then
    items := items || jsonb_build_object('code', 'est_high_ticket', 'step', 'business',
      'label', 'Estimated high ticket must be more than zero.');
  end if;

  -- Tax ID (the phase 3 rule, 20261026140000). A row in pre_app_tax_secrets
  -- OF THE CHOSEN KIND; only submit-pre-app-secrets writes one, after the
  -- value passed the EIN or SSN validator for that kind. Three labels, one
  -- code. The step is where the fix is: the type on Business, the number on
  -- Sensitive data.
  if not exists (
    select 1 from pre_app_tax_secrets t
     where t.pre_app_id = pa.id and t.tax_id_type = pa.ein_type
  ) then
    select t.tax_id_type into tax_type_on_file
      from pre_app_tax_secrets t where t.pre_app_id = pa.id;
    tax_step := case when pa.ein_type is null then 'business' else 'secrets' end;
    items := items || jsonb_build_object('code', 'tax_id', 'step', tax_step,
      'label', case
        when pa.ein_type is null then
          'Choose an EIN type (EIN or SSN), then enter the tax ID.'
        when tax_type_on_file is not null then
          format('The tax ID on file is an %s, but EIN type says %s. Enter the %s.',
                 tax_type_on_file, pa.ein_type, pa.ein_type)
        else format('The %s (tax ID) has not been entered.', pa.ein_type)
      end);
  end if;

  -- Owners ----------------------------------------------------------------
  select count(*), count(*) filter (where percent_owned >= 51)
    into owner_count, control_count
    from pre_app_owners where pre_app_id = pa.id;

  if owner_count = 0 then
    items := items || jsonb_build_object('code', 'owner_required', 'step', 'owners',
      'label', 'Add at least one owner.');
  elsif control_count = 0 then
    -- A genuine 50/50 partnership cannot be submitted: processors want one
    -- control person. The label has to read as a rule, not a bug.
    items := items || jsonb_build_object('code', 'owner_control', 'step', 'owners',
      'label', 'One owner must hold at least 51% ownership.');
  end if;

  for o in
    select ow.*, row_number() over (order by ow.id) as n
      from pre_app_owners ow
     where ow.pre_app_id = pa.id
     order by ow.id
  loop
    who := format('Owner %s%s', o.n,
      case when coalesce(btrim(o.owner_name, ws), '') = '' then ''
           else format(' (%s)', btrim(o.owner_name, ws)) end);

    items := items || (
      select coalesce(jsonb_agg(jsonb_build_object(
               'code', f.code, 'step', 'owners', 'owner_id', o.id,
               'label', format('%s: %s is required.', who, f.label))
             order by f.ord), '[]'::jsonb)
        from (values
          (1,  'owner_name',               'name',               coalesce(btrim(o.owner_name, ws), '') = ''),
          (2,  'owner_title',              'title',              coalesce(btrim(o.title, ws), '') = ''),
          (3,  'owner_percent_owned',      'percent owned',      coalesce(o.percent_owned, 0) <= 0),
          (4,  'owner_dob',                'date of birth',      o.dob is null),
          (5,  'owner_home_phone',         'home phone',         coalesce(btrim(o.home_phone, ws), '') = ''),
          (6,  'owner_id_type',            'ID type',            coalesce(btrim(o.id_type, ws), '') = ''),
          (7,  'owner_id_number',          'ID number',          coalesce(btrim(o.id_number, ws), '') = ''),
          (8,  'owner_id_state',           'ID state',           coalesce(upper(btrim(o.id_state)) !~ '^[A-Z]{2}$', true)),
          (9,  'owner_id_issue_date',      'ID issue date',      o.id_issue_date is null),
          (10, 'owner_id_expiration_date', 'ID expiration date', o.id_expiration_date is null),
          (11, 'owner_home_address',       'home street address', coalesce(btrim(o.home_address, ws), '') = ''),
          (12, 'owner_home_city',          'home city',          coalesce(btrim(o.home_city, ws), '') = ''),
          (13, 'owner_home_state',         'home state',         coalesce(upper(btrim(o.home_state)) !~ '^[A-Z]{2}$', true)),
          (14, 'owner_home_zip',           'home ZIP code',      coalesce(btrim(o.home_zip, ws), '') !~ '^\d{5}(-\d{4})?$'),
          (15, 'owner_home_country',       'home country (United States)', o.home_country is distinct from 'US'),
          (16, 'owner_length_of_ownership','length of ownership', coalesce(btrim(o.length_of_ownership, ws), '') = '')
        ) as f(ord, code, label, missing)
       where f.missing
    );

    if not exists (select 1 from pre_app_owner_secrets s where s.pre_app_owner_id = o.id) then
      items := items || jsonb_build_object('code', 'owner_ssn', 'step', 'secrets',
        'owner_id', o.id, 'label', format('%s: no SSN on file.', who));
    end if;
  end loop;

  -- Card mix: two independent pairs, each checked only when filled. moto and
  -- internet are informational and never summed.
  select * into bp from pre_app_business_profile where pre_app_id = pa.id;
  if found then
    if (bp.card_swiped_pct is not null or bp.card_keyed_pct is not null)
       and coalesce(bp.card_swiped_pct, 0) + coalesce(bp.card_keyed_pct, 0) <> 100 then
      items := items || jsonb_build_object('code', 'card_swiped_keyed_total', 'step', 'profile',
        'label', 'Swiped and keyed percentages must total 100.');
    end if;
    if (bp.card_present_pct is not null or bp.card_not_present_pct is not null)
       and coalesce(bp.card_present_pct, 0) + coalesce(bp.card_not_present_pct, 0) <> 100 then
      items := items || jsonb_build_object('code', 'card_present_total', 'step', 'profile',
        'label', 'Card-present and card-not-present percentages must total 100.');
    end if;
  end if;

  -- Banking: existence only. The RP password is deliberately not required.
  if not exists (select 1 from pre_app_banking_secrets where pre_app_id = pa.id) then
    items := items || jsonb_build_object('code', 'banking', 'step', 'secrets',
      'label', 'Banking details (routing and account number) have not been entered.');
  end if;

  -- Rep identity (memo §0.6, §7.1): the pre-app's rep, NOT the caller, so an
  -- admin submitting on a rep's behalf is held to the same rule. The profile
  -- CHECKs forbid blank, so null is the whole test.
  select * into rep from profiles where id = pa.agent_id;
  if rep.legal_name is null or rep.llc_legal_name is null then
    items := items || jsonb_build_object('code', 'rep_identity', 'step', 'review',
      'label', 'The rep''s legal name and LLC legal name are not on their profile yet. An admin adds them in Manage Users.');
  end if;

  return items;
end;
$function$
;

revoke all on function pre_app_missing_fields(int) from public;
revoke all on function pre_app_missing_fields(int) from anon;
grant execute on function pre_app_missing_fields(int) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.pre_app_secrets_presence(pre_app_id_input integer)
 RETURNS TABLE(banking_on_file boolean, owners_missing_ssn integer, tax_id_on_file boolean, tax_id_type_on_file text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  acting   uuid := acting_agent_id();
  pa pre_apps;
begin
  select * into pa from pre_apps where id = pre_app_id_input;
  if not found then
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  -- Byte-for-byte the guard submit_pre_app uses, for the same reason: "not
  -- yours" and "doesn't exist" must be indistinguishable.
  if is_admin() then
    null;
  -- The owner test reads the caller's BOOK (20261218150714); null (a partner
  -- whose principal is off) is a refusal, never a pass.
  elsif acting is not null and pa.agent_id = acting then
    if not is_active_agent() then
      raise exception 'account is deactivated' using errcode = 'PT403';
    end if;
  else
    raise exception 'pre-app not found' using errcode = 'PT404';
  end if;

  -- Existence and counting only. No *_encrypted column is named anywhere in
  -- this body, so no ciphertext can leave even though the definer privilege
  -- could read one. tests/rls/pre-app-secrets-presence.test.ts pins that from
  -- pg_get_functiondef rather than trusting this comment.
  return query
    select
      exists (
        select 1 from pre_app_banking_secrets b where b.pre_app_id = pa.id
      ),
      (
        select count(*)::int
          from pre_app_owners o
         where o.pre_app_id = pa.id
           and not exists (
             select 1 from pre_app_owner_secrets s
              where s.pre_app_owner_id = o.id
           )
      ),
      exists (
        select 1 from pre_app_tax_secrets t
         where t.pre_app_id = pa.id and t.tax_id_type = pa.ein_type
      ),
      (select t.tax_id_type from pre_app_tax_secrets t where t.pre_app_id = pa.id);
end;
$function$
;

revoke all on function pre_app_secrets_presence(int) from public;
revoke all on function pre_app_secrets_presence(int) from anon;
grant execute on function pre_app_secrets_presence(int) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.delete_draft_pre_app(pre_app_id_input integer, apply_input boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  caller  uuid := auth.uid();          -- the person: the audit actor
  acting  uuid := acting_agent_id();   -- the book (20261218150714); null refuses
  admin   boolean := is_admin();
  app     record;
  owner_name text;
  n_notes int;
  n_tasks int;
  n_docs  int;
begin
  if caller is null or not (admin or is_active_agent()) then
    raise exception 'Pre-app not found.' using errcode = 'P0002';
  end if;

  select id, agent_id, status, dba_name
    into app
    from pre_apps
   where id = pre_app_id_input
   for update;

  if not found or (not admin and app.agent_id is distinct from acting) then
    raise exception 'Pre-app not found.' using errcode = 'P0002';
  end if;

  if app.status <> 'draft' then
    raise exception 'Only a draft pre-app can be deleted. This one is %.', app.status
      using errcode = 'PT409';
  end if;

  if exists (select 1 from merchants m where m.pre_app_id = app.id) then
    raise exception 'This pre-app is linked to a merchant, so it cannot be deleted. An admin must remove the link on the merchant first.'
      using errcode = 'PT409';
  end if;

  select count(*) into n_docs from documents d where d.owner_type = 'pre_app' and d.owner_id = app.id;
  if n_docs > 0 then
    raise exception 'This pre-app has % file(s) from the retired Documents feature, so it cannot be deleted here. Ask the CRM owner to remove those files first.', n_docs
      using errcode = 'PT409';
  end if;

  select count(*) into n_notes from notes n where n.owner_type = 'pre_app' and n.owner_id = app.id;
  select count(*) into n_tasks from tasks t where t.owner_type = 'pre_app' and t.owner_id = app.id;
  select p.full_name into owner_name from profiles p where p.id = app.agent_id;

  -- A preview (the confirm dialog's "exactly what will be removed") stops
  -- here, having written nothing. Every refusal above is raised in a preview
  -- too, so the dialog can say why instead of offering the button.
  if not coalesce(apply_input, false) then
    return jsonb_build_object('preview', true, 'id', app.id, 'name', app.dba_name, 'status', app.status, 'notes', n_notes, 'tasks', n_tasks);
  end if;

  insert into audit_log (actor_id, action, table_name, row_id, detail)
  values (
    caller,
    'pre_app_deleted',
    'pre_apps',
    app.id::text,
    left(format('kind=pre_app id=%s name=%s owner=%s (%s) status=%s notes=%s tasks=%s',
                app.id,
                quote_literal(left(coalesce(app.dba_name, ''), 200)),
                quote_literal(left(coalesce(owner_name, ''), 200)),
                app.agent_id,
                app.status,
                n_notes,
                n_tasks), 1000)
  );

  delete from notes n where n.owner_type = 'pre_app' and n.owner_id = app.id;
  delete from tasks t where t.owner_type = 'pre_app' and t.owner_id = app.id;
  delete from pre_apps p where p.id = app.id;

  return jsonb_build_object('deleted', true, 'id', app.id, 'notes', n_notes, 'tasks', n_tasks);
end;
$function$
;

revoke all on function delete_draft_pre_app(int, boolean) from public;
revoke all on function delete_draft_pre_app(int, boolean) from anon;
grant execute on function delete_draft_pre_app(int, boolean) to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.delete_lost_lead(lead_id_input integer, apply_input boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  caller  uuid := auth.uid();          -- the person: the audit actor
  acting  uuid := acting_agent_id();   -- the book (20261218150714); null refuses
  admin   boolean := is_admin();
  lead    record;
  owner_name text;
  n_notes int;
  n_tasks int;
  n_quotes int;
  n_docs  int;
  n_apps  int;
begin
  if caller is null or not (admin or is_active_agent()) then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;

  select id, agent_id, status, dba
    into lead
    from leads
   where id = lead_id_input
   for update;

  if not found or (not admin and lead.agent_id is distinct from acting) then
    raise exception 'Lead not found.' using errcode = 'P0002';
  end if;

  if lead.status <> 'lost' then
    raise exception 'Only a lost lead can be deleted. Move it to Lost first.'
      using errcode = 'PT409';
  end if;

  select count(*) into n_apps from pre_apps p where p.lead_id = lead.id;
  if n_apps > 0 then
    raise exception 'This lead has a pre-app, so it cannot be deleted. Delete the draft pre-app first; a lead whose pre-app was submitted stays as the record of it.'
      using errcode = 'PT409';
  end if;

  select count(*) into n_docs from documents d where d.owner_type = 'lead' and d.owner_id = lead.id;
  if n_docs > 0 then
    raise exception 'This lead has % file(s) from the retired Documents feature, so it cannot be deleted here. Ask the CRM owner to remove those files first.', n_docs
      using errcode = 'PT409';
  end if;

  select count(*) into n_notes from notes n where n.owner_type = 'lead' and n.owner_id = lead.id;
  select count(*) into n_tasks from tasks t where t.owner_type = 'lead' and t.owner_id = lead.id;
  select count(*) into n_quotes from quotes q where q.lead_id = lead.id;
  select p.full_name into owner_name from profiles p where p.id = lead.agent_id;

  -- A preview (the confirm dialog's "exactly what will be removed") stops
  -- here, having written nothing. Every refusal above is raised in a preview
  -- too, so the dialog can say why instead of offering the button.
  if not coalesce(apply_input, false) then
    return jsonb_build_object('preview', true, 'id', lead.id, 'name', coalesce(lead.dba, 'Lead #' || lead.id), 'status', lead.status, 'notes', n_notes, 'tasks', n_tasks, 'proposals', n_quotes);
  end if;

  insert into audit_log (actor_id, action, table_name, row_id, detail)
  values (
    caller,
    'lead_deleted',
    'leads',
    lead.id::text,
    left(format('kind=lead id=%s name=%s owner=%s (%s) status=%s notes=%s tasks=%s proposals=%s',
                lead.id,
                quote_literal(left(coalesce(lead.dba, 'Lead #' || lead.id), 200)),
                quote_literal(left(coalesce(owner_name, ''), 200)),
                lead.agent_id,
                lead.status,
                n_notes,
                n_tasks,
                n_quotes), 1000)
  );

  delete from notes n where n.owner_type = 'lead' and n.owner_id = lead.id;
  delete from tasks t where t.owner_type = 'lead' and t.owner_id = lead.id;
  delete from leads l where l.id = lead.id;

  return jsonb_build_object('deleted', true, 'id', lead.id, 'notes', n_notes, 'tasks', n_tasks, 'proposals', n_quotes);
end;
$function$
;

revoke all on function delete_lost_lead(int, boolean) from public;
revoke all on function delete_lost_lead(int, boolean) from anon;
grant execute on function delete_lost_lead(int, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 4. move_lead_to_lost (stays invoker): the Lost note in the lead's book.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.move_lead_to_lost(lead_id_input integer, from_status_input text, reason_input text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  why   text := btrim(coalesce(reason_input, ''));
  owner uuid;
begin
  if why = '' then
    raise exception 'Say why the lead was lost.' using errcode = '22023';
  end if;
  if length(why) > 1000 then
    raise exception 'Keep the reason to 1000 characters.' using errcode = '22023';
  end if;
  if from_status_input is null or from_status_input = 'lost' then
    raise exception 'This lead is already lost.' using errcode = '22023';
  end if;

  update leads
     set status = 'lost', lost_reason = why
   where id = lead_id_input
     and status = from_status_input
  returning agent_id into owner;
  if not found then
    return false;
  end if;

  -- The note belongs to the lead's book and names the real person as its
  -- author (20261218150714): a partner login, or an admin, moving a rep's
  -- lead writes it into the rep's book with created_by = themselves.
  -- (set_created_by() forces created_by to auth.uid() for a client anyway.)
  insert into notes (agent_id, owner_type, owner_id, body, created_by)
  values (owner, 'lead', lead_id_input, 'Moved to Lost: ' || why, auth.uid());

  return true;
end;
$function$
;

revoke all on function move_lead_to_lost(int, text, text) from public;
revoke all on function move_lead_to_lost(int, text, text) from anon;
grant execute on function move_lead_to_lost(int, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 5. The audit triggers: partner work is delegate_*, still fail-closed.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_cross_agent_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor        uuid := auth.uid();
  row_agent_id uuid;
  new_agent_id uuid;
begin
  -- INSERT gets its own branch first because OLD is NOT ASSIGNED for an insert.
  -- Reading it here -- even inside a CASE that ought not to evaluate -- risks
  -- "record old is not assigned yet", which would break every insert on all
  -- seven tables. Nothing below touches OLD until TG_OP has ruled INSERT out.
  if TG_OP = 'INSERT' then
    row_agent_id := (to_jsonb(NEW) ->> 'agent_id')::uuid;
    if actor is distinct from row_agent_id then
      insert into audit_log (actor_id, action, table_name, row_id)
      values (
        actor,
        case when (actor is not null and acting_agent_id() is distinct from actor and acting_agent_id() = row_agent_id) then 'delegate_insert'
             else 'cross_agent_insert' end,
        TG_TABLE_NAME, to_jsonb(NEW) ->> 'id'
      );
    end if;
    return null;
  end if;

  -- UPDATE or DELETE from here, so OLD is assigned.
  row_agent_id := (to_jsonb(OLD) ->> 'agent_id')::uuid;

  if TG_OP = 'UPDATE' then
    new_agent_id := (to_jsonb(NEW) ->> 'agent_id')::uuid;
    -- Reassignment before ownership, and separate from it: an admin moving a
    -- record they themselves own into another rep's book has
    -- actor = OLD.agent_id, so the ownership test below would skip it.
    if new_agent_id is distinct from row_agent_id then
      insert into audit_log (actor_id, action, table_name, row_id)
      values (actor, 'record_reassigned', TG_TABLE_NAME, to_jsonb(OLD) ->> 'id');
      return null;
    end if;
  end if;

  if actor is distinct from row_agent_id then
    insert into audit_log (actor_id, action, table_name, row_id)
    values (
      actor,
      case when (actor is not null and acting_agent_id() is distinct from actor and acting_agent_id() = row_agent_id) then
             case TG_OP when 'DELETE' then 'delegate_delete'
                        else 'delegate_update' end
           else
             case TG_OP when 'DELETE' then 'cross_agent_delete'
                        else 'cross_agent_update' end
      end,
      TG_TABLE_NAME,
      to_jsonb(OLD) ->> 'id'
    );
  end if;

  -- AFTER trigger: the return value is ignored.
  return null;
end;
$function$
;

revoke all on function log_cross_agent_change() from public;
revoke all on function log_cross_agent_change() from anon, authenticated;

CREATE OR REPLACE FUNCTION public.log_cross_agent_reply()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor         uuid := auth.uid();
  ticket_owner  uuid;
  reply         jsonb;
begin
  -- Branch before touching either record. OLD is NOT ASSIGNED on an INSERT and
  -- NEW is not on a DELETE, and reading the wrong one raises "record is not
  -- assigned yet" -- which would break every reply. Same trap
  -- log_cross_agent_change() opens with a comment about.
  if TG_OP = 'DELETE' then
    reply := to_jsonb(OLD);
  else
    reply := to_jsonb(NEW);
  end if;

  select agent_id into ticket_owner
    from support_tickets
   where id = (reply ->> 'ticket_id')::int;

  -- A rep's own replies on their own ticket are ordinary work. Everything else
  -- -- an admin answering, or a rep somehow reaching another book -- is what
  -- the trail is for.
  if actor is distinct from ticket_owner then
    insert into audit_log (actor_id, action, table_name, row_id)
    values (
      actor,
      case when (actor is not null and acting_agent_id() is distinct from actor and acting_agent_id() = ticket_owner) then
             case TG_OP when 'DELETE' then 'delegate_delete'
                        when 'UPDATE' then 'delegate_update'
                        else 'delegate_insert' end
           else
             case TG_OP when 'DELETE' then 'cross_agent_delete'
                        when 'UPDATE' then 'cross_agent_update'
                        else 'cross_agent_insert' end
      end,
      TG_TABLE_NAME,
      reply ->> 'id'
    );
  end if;

  -- AFTER trigger: the return value is ignored.
  return null;
end;
$function$
;

revoke all on function log_cross_agent_reply() from public;
revoke all on function log_cross_agent_reply() from anon, authenticated;
