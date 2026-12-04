-- =====================================================================
-- DELETING A LOST LEAD: delete_lost_lead(int) (20261204132000) — Part B of
-- docs/claude/features-progress.md.
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- The only way a lead is deleted (20261204130000 closed the client DELETE).
-- Permanent. Who: the lead's owner while an active rep, or any admin. What:
-- a LOST lead only -- a lead at any other stage can never be deleted.
--
--   * SECURITY DEFINER, justified as for delete_draft_pre_app(): no client
--     DELETE on leads, none on notes, no client insert on audit_log. Guard
--     first: an admin, or the active rep who owns the lead; anyone else is
--     "not found" (P0002), the same answer as an id that does not exist.
--   * The row is locked (for update) before the checks.
--   * Refused, PT409, with what to do instead:
--       - status <> 'lost' ("Move it to Lost first");
--       - any pre-app points at it (pre_apps.lead_id, any status -- a
--         submitted or approved one is the lead's win, and a merchant comes
--         from a pre-app, so this also covers "a lead with a merchant"):
--         delete the draft pre-app first, or keep the lead;
--       - legacy `documents` rows on it (as for pre-apps).
--   * Removes what the lead owns: its notes and tasks (owner_type 'lead'),
--     then the row, whose FKs cascade to its proposals (quotes and their
--     line items) and its marketing-material sends (activity). A ghost
--     sheet the lead was converted from is NOT deleted: its lead_id is set
--     null (the FK's own rule), so it reads as unconverted again.
--   * One audit_log row BEFORE the delete, action 'lead_deleted': kind, id,
--     DBA, owner name and id, status at deletion, counts removed. Who and
--     when are actor_id and created_at. Nothing else of the lead (no
--     contact details, no Lost reason) is copied. No exception handler.
--   * apply_input false (the default) is a PREVIEW: the same guard, lock and
--     refusals, then the counts the confirm dialog names, and nothing
--     written. Only apply_input true deletes. (The counts come from here,
--     not the browser: a rep cannot see a note an admin wrote on their
--     record, so a client count could understate what is removed.)
--   * Returns jsonb {deleted, id, notes, tasks, proposals}.
--   * search_path pinned; revoke from PUBLIC and anon; EXECUTE for
--     authenticated and service_role.
-- =====================================================================
create function delete_lost_lead(lead_id_input int, apply_input boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller  uuid := auth.uid();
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

  if not found or (not admin and lead.agent_id is distinct from caller) then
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
$$;

revoke all on function delete_lost_lead(int, boolean) from public;
revoke all on function delete_lost_lead(int, boolean) from anon;
grant execute on function delete_lost_lead(int, boolean) to authenticated, service_role;
