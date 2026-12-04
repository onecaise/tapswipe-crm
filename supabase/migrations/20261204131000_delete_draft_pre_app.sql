-- =====================================================================
-- DELETING A DRAFT PRE-APP: delete_draft_pre_app(int) (20261204131000) —
-- Part B of docs/claude/features-progress.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- The only way a pre-app is deleted (20261204130000 closed the client
-- DELETE). Permanent. Who: the pre-app's owner while an active rep, or any
-- admin. What: a DRAFT only -- submitted, approved and declined pre-apps can
-- never be deleted, by anyone.
--
--   * SECURITY DEFINER, justified: the caller holds no DELETE on pre_apps;
--     notes have no client delete at all (append-only); audit_log has no
--     client insert; the four *_secrets tables have no grant to anyone. Its
--     own guard comes first: an admin, or an active rep (is_active_agent())
--     who owns the row. Anyone else -- another rep, a deactivated rep -- is
--     told "not found", exactly as for an id that does not exist (P0002),
--     so the function is no oracle for other books.
--   * The row is locked (for update) before the checks, so a submit racing
--     the delete either lands first (and the delete is refused) or waits.
--   * Refused, PT409, with a message a person can act on:
--       - status <> 'draft'  ("Only a draft pre-app can be deleted ...");
--       - a merchant row points at it (merchants.pre_app_id) -- the FK is
--         `on delete set null`, so deleting would silently cut the merchant
--         loose from its application;
--       - legacy `documents` rows on it (the closed Documents feature,
--         20261013121000): their files sit in the `documents` bucket and
--         nothing may remove them from SQL; the pre-app stays until they are
--         dealt with (docs/claude/features-decisions.md, Part B).
--   * Removes what the pre-app owns: its notes and tasks (owner_type
--     'pre_app'), then the row itself, whose FKs cascade to pre_app_owners,
--     pre_app_terminal, pre_app_business_profile and all four *_secrets
--     tables (the encrypted SSN, bank, terminal password and tax ID).
--     Current pre-apps have no uploaded files: there is no upload path since
--     the legacy documents feature was closed, so no storage object and no
--     Edge Function is involved.
--   * One audit_log row BEFORE the delete, action 'pre_app_deleted', row_id
--     the pre-app id, detail: kind, id, DBA, owner name and id, status at
--     deletion, counts removed. Who and when are actor_id and created_at.
--     NO sensitive content: nothing from the secrets tables, the owners'
--     details or the banking profile is read. No exception handler: if the
--     audit insert fails the delete does not happen (fails closed).
--   * apply_input false (the default) is a PREVIEW: the same guard, lock and
--     refusals, then the counts the confirm dialog names, and nothing
--     written. Only apply_input true deletes. (The counts come from here,
--     not the browser: a rep cannot see a note an admin wrote on their
--     record, so a client count could understate what is removed.)
--   * Returns jsonb {deleted, id, notes, tasks}.
--   * search_path pinned; revoke from PUBLIC and anon; EXECUTE for
--     authenticated and service_role.
-- =====================================================================
create function delete_draft_pre_app(pre_app_id_input int, apply_input boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller  uuid := auth.uid();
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

  if not found or (not admin and app.agent_id is distinct from caller) then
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
$$;

revoke all on function delete_draft_pre_app(int, boolean) from public;
revoke all on function delete_draft_pre_app(int, boolean) from anon;
grant execute on function delete_draft_pre_app(int, boolean) to authenticated, service_role;
