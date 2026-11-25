-- =====================================================================
-- MOVING A LEAD TO LOST, WITH ITS REASON AS A NOTE: move_lead_to_lost()
-- (20261125180000) — phase 3a of docs/design/merchants-and-dashboard.md
-- (§3.4, decision 9 as the owner decided it).
--
-- Matches docs/tapswipe_crm_schema.sql, which was updated first.
--
-- Every other move on the lead board is the existing client UPDATE of
-- leads.status. A move to Lost also saves WHY, as a note on the lead, so there
-- is a record of who moved it there and why (the owner chose this over a
-- stage-history table). One function, so the stage and the note land together
-- or not at all.
--
--   * SECURITY INVOKER: nothing here needs more than the caller may do. RLS
--     decides both writes -- "update own or admin" on leads, "insert own" on
--     notes, both ((agent_id = auth.uid() and is_active_agent()) or
--     is_admin()). A deactivated rep, or a rep aiming at someone else's lead,
--     updates no row.
--   * The reason is trimmed; blank, or over 1000 characters, is 22023 with a
--     showable message, before either write. A move FROM lost is 22023 too
--     (nothing to move).
--   * update leads set status = 'lost', lost_reason = <reason>
--       where id = lead_id_input and status = from_status_input
--     -- the optimistic check: a lead moved elsewhere since the board loaded,
--     or not the caller's, matches no row. Then it RETURNS FALSE and writes
--     nothing; the two cases are indistinguishable, as everywhere.
--   * Otherwise one note: agent_id = the caller, owner ('lead', the lead),
--     body 'Moved to Lost: <reason>'. notes is append-only, so the record of
--     who and why cannot be rewritten. Returns true.
--   * An admin moving a rep's lead also gets log_cross_agent_change()'s
--     cross_agent_update row from the leads trigger, as any admin edit does.
--   * No new table: no new profiles FK, no teardown list change.
--   * search_path pinned; revoke from PUBLIC and anon; EXECUTE for
--     authenticated and service_role.
-- =====================================================================
create function move_lead_to_lost(
  lead_id_input     int,
  from_status_input text,
  reason_input      text
)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  why   text := btrim(coalesce(reason_input, ''));
  moved int;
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
     and status = from_status_input;
  get diagnostics moved = row_count;
  if moved = 0 then
    return false;
  end if;

  insert into notes (agent_id, owner_type, owner_id, body)
  values (auth.uid(), 'lead', lead_id_input, 'Moved to Lost: ' || why);

  return true;
end;
$$;

revoke all on function move_lead_to_lost(int, text, text) from public;
revoke all on function move_lead_to_lost(int, text, text) from anon;
grant execute on function move_lead_to_lost(int, text, text) to authenticated, service_role;
