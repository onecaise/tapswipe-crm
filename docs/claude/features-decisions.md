# Features build (Dec 2026): decisions and open questions

Judgement calls made while building the three-part request of 4 Dec 2026 — Part A
(admins who also own accounts, user search), Part B (delete draft pre-apps and lost
leads), Part C (KPI dashboard and the restyled pipeline). Most conservative option
first wherever a rule was unclear. Progress and resume notes: `features-progress.md`.

## Part A — admins who also own accounts

### How an admin gets the switch

**Nothing to configure.** Every profile with `role = 'admin'` **and** a non-blank
`agent_number` gets the "Everyone / My accounts" switch in the top bar. Give an
admin an agent number on Manage Users (`set_agent_number()`, audited) and the
switch appears on their next page load; clear it and it disappears. Reps never
get it, whatever their agent number. The rule is one function,
`accountScopeEligible()` in `lib/account-scope.ts`, pinned by
`tests/unit/account-scope.test.ts`.

### What "My accounts" is

- **A narrowing in application code, never a security boundary.** It adds
  `agent_id = <the admin's own id>` to reads RLS already scopes — exactly what an
  admin's existing `?rep=` / `?agent=` filters do. RLS and grants are unchanged.
- Where it applies: the dashboard (the five figures and the lead board), the
  merchants list, the leads list, the payouts index, and the top search box
  (records only; the Users group is never narrowed). Record pages are one record
  and are not narrowed. On other pages the switch still shows, with "(not on
  this page)" beside the label.
- Carried by a cookie (`crm_account_scope`, `everyone` | `mine`, httpOnly, a year)
  set by a Server Action that re-checks eligibility; `?scope=mine|everyone`
  overrides the cookie for one view. Default Everyone. Following a link from a
  `?scope=` page drops the override (the filters' own links do not carry it);
  choosing in the switch stores the choice and removes `?scope=` from the URL.
- Visible twice: the top bar says "Viewing: My accounts" (two short words below
  `lg`), and each narrowed page carries a one-line note naming what is hidden.
- Admin controls stay: the merchants bulk bar, the Admin menu, the processor
  months on `/payouts`. The board's Rep picker and the merchants Agent filter are
  hidden while My accounts is on (they would fight it); they come back with
  Everyone.
- The payouts index in My accounts reads `agent_payout_summary(<own id>)` and adds
  a "My statement" column linking `/payouts/<month>/summary/<own id>`. The
  statement page is unchanged, so shared-partner lines and override credits appear
  exactly as they do today (a line belongs to whoever's `agent_id` it carries).

### The Users search group and the residual report

- `search_users()` is **invoker** with `(select is_admin())` in its WHERE: a rep
  gets no rows, not even their own profile. It returns id, name, email, agent
  number, role and active only — never territory, manager, legal names or split.
- A result opens `/payouts/agents/<id>`: every month that person has lines, from
  `agent_payout_summary(<id>)` (invoker, ANDed with the ledger policy). The page
  is admin-only and answers **not-found** to anyone else — a rep included, for
  their own id too (they have `/payouts`). Grand totals add the per-month rows
  the database summed (a few dozen numbers, never ledger lines).
- `search_crm` gained a third argument (`owner_id_input uuid default null`) by
  drop-and-create, not an overload, so two-argument calls stay unambiguous and an
  app deployed before the migration keeps working.

### Choices and questions (Part A)

1. **The switch shows on every page**, not only the narrowed ones, saying where it
   does not apply. Since the follow-up it also narrows **Pre-apps, Ghost sheets and
   Support tickets** (their lists; `agent_id` = the admin's own id), so it applies
   on eight surfaces; "(not on this page)" shows on the rest (Tasks, Notes,
   Proposals, Documents, record pages, admin pages).
2. **A rep opening `/payouts/agents/<own id>` gets not-found.** Conservative; their
   months are on `/payouts`.
3. **The Users group lists inactive people too**, marked "inactive", so an admin
   can still open a departed rep's history.
4. **agent_number is read in its own query** rather than added to `PROFILE_SELECT`:
   that select gates every sign-in, and a column missing on a deployed schema there
   locks everyone out (2026-09-02). A failure here only hides the switch.
5. The e2e admin persona has an agent number (9001), so it now has the switch in
   every spec; its default is Everyone, so no other spec's view changed.

## Part B — deleting draft pre-apps and lost leads

- **Two `security definer` functions are the only delete path**:
  `delete_draft_pre_app(id, apply)` and `delete_lost_lead(id, apply)`. Definer is
  justified: a rep holds no DELETE on either table, notes are append-only (no
  client delete), `audit_log` has no client insert, and the four `*_secrets`
  tables have no grant at all. Guard first: an admin, or an **active** rep who
  owns the row; anyone else — another rep, a deactivated rep, no session — gets
  "not found" (P0002), the same answer as an id that does not exist.
- **The client DELETE on `leads` and `pre_apps` is revoked** (`20261204130000`)
  and the two "admin delete only" policies dropped. Before this an admin could
  delete any lead or pre-app — submitted, approved, live — straight from
  PostgREST. "Nobody can delete a non-draft pre-app or a non-lost lead" is now
  true at the grant, for admins too. Nine existing tests that used an admin's
  direct delete to exercise an FK now delete as the platform; two that asserted
  "a rep's delete is a silent no-op" now expect the permission error.
- **Preview, then apply.** `apply = false` (the default) runs every rule and
  returns what would be removed, counted by the database; the confirm dialog
  lists it. Counting in the browser would understate it: a rep cannot see a note
  an admin wrote on their record. Only `apply = true` deletes.
- **What goes.** Draft pre-app: the row, its owners / terminal / business profile,
  all four encrypted secrets tables (by FK cascade), and its notes and tasks.
  Lost lead: the row, its notes and tasks, its proposals (quotes and their lines,
  by cascade — a quote belongs to at most one record) and its marketing-material
  send history. A ghost sheet the lead came from is **kept** and reads as
  unconverted again (its FK is `on delete set null`).
- **Refused, with what to do:** any status but draft / lost (admins too); a
  merchant pointing at the pre-app; a lead with any pre-app ("delete the draft
  pre-app first"; a submitted or approved one is the lead's record of the win and
  keeps it — this also covers "a lead with a merchant", which comes from a
  pre-app); legacy `documents` rows on either record.
- **Audit.** One `audit_log` row written before the delete (no exception handler:
  fails closed), action `pre_app_deleted` / `lead_deleted`, `row_id` the id,
  `detail` = kind, id, name, owner name and id, status at deletion, counts. Who
  and when are `actor_id` / `created_at`. Nothing from the secrets, the owners,
  the banking profile, contact details or the Lost reason is copied. An admin's
  delete of a rep's record also gets `log_cross_agent_change()`'s id-only rows.
- **Storage: nothing to remove, so no Edge Function.** Pre-apps and leads have no
  upload path today; the only files ever attached to them are in the legacy
  `documents` table/bucket, closed since `20261013121000` (CLAUDE.md: do not
  reopen). Removing those objects would need a service-role Edge Function and
  would reopen a write path to a closed table, so a record that still has legacy
  files is **refused** instead, with a message. *Question:* do any exist on prod?
  (`select owner_type, count(*) from documents where owner_type in ('lead','pre_app') group by 1`.)
  If so, decide whether to build that function or clear them by hand.
- No bulk delete. The Delete button appears on the lead page (lost, owner or
  admin) and the pre-app page (draft, owner or admin); the function is the rule.

### Questions (Part B)

1. Deleting a lost lead **removes its proposals** — confirmed by Owen (follow-up).
   The confirm dialog lists the count ("1 proposal"), and the e2e spec checks it on
   a lead that has one and that the proposal is gone afterwards.
2. The spec named "pending" pre-apps; the schema has no such status. `submitted`
   is treated as pending (refused, like every non-draft).

## Part C — KPI dashboard and the restyled pipeline

- **The reference screenshots were missing** (`C:\Users\owen\iso-hub-export\ui-reference\`
  does not exist), so the layout follows the written description only.
- **Order on the page (follow-up, Owen's choice): header, My-accounts note, the
  KPI section** (filter row, "Data as of" line, eight cards), **then the Sales
  pipeline**, then the record strip, tasks, missing-location callout and city
  search — ISO Hub's order. The board's one mouse-drag spec now scrolls the drag
  handle into view first (as its iPad touch test already did); every assertion is
  unchanged. No horizontal scroll at desktop or phone width (ui-cleanup and
  dashboard-kpis specs).
- **One Agent filter.** The KPI row's Agent select writes `?rep=`, the same
  parameter as the board's Rep filter (kept, inventory #6), so cards, strip and
  board always describe the same person. Hidden for reps and in My accounts.
- **Default period: Last 3 months** — residuals arrive after the month, so "This
  month" would usually open with empty residual cards.
- **"Closed month" = a month with committed ledger lines**, paid or not.
- **New live merchants skip the baseline** (follow-up): the earliest committed
  month on the system counts nobody as new. It is the SYSTEM's month, read by a
  guarded definer returning one date, so a rep who joined later is not told their
  whole first book is new. *Question:* should the baseline be per processor (a
  processor first imported later would otherwise show its whole book as "new" in
  its first month)? Built system-wide, as asked.
- **Revenue at risk averages the prior months that exist** (follow-up): one or two
  prior months average those; none means never flagged.
- **Approval rate is by submission month**: no decision date is stored.
- **Open tickets = `status = 'open'`**, matching the strip; `pending` is not open.
- **Revenue at risk**: the rule in `docs/design/dashboard-kpis.md` (more than 30%
  below the prior three-month average, at a processor with data that month).
  *Question:* is 30% / three months the threshold you want?
- **Pipeline (cosmetic only).** One rounded card titled "Sales pipeline" (the
  section that was headed "Leads"), a "…" menu of links (Leads list, overdue
  follow-ups, new lead), "N open deals" (every stage but Lost), footer "Current as
  of <today>". Columns: a 4px top border in brand red at a deeper tint as the stage
  progresses (New 25% → Application sent 100%), neutral for Nurturing and Lost; the
  name left and a count pill right; the region keeps its "Stage (n)" name. Cards:
  DBA bold, an owner-initials chip (admins seeing everyone only; the full name is
  in the chip for hover and screen readers), the industry (or "Lead #id") on line
  two, the contact name, and a calendar status line ("Follow up · Overdue · date"
  in the destructive colour, "Follow up · date", or the stage). Empty columns show
  a dash (the words "No leads here." stay for screen readers).
- **"+N more" and "Show N more" both stay**: the link opens the Leads list at that
  stage (the requested behaviour); the button still loads the next 20 in place
  (the existing feature and its test).
- **Not built (no data):** estimated monthly volume anywhere in the pipeline; the
  column subtitle's volume (empty columns show the dash); past-SLA tickets. See
  `docs/design/dashboard-kpis.md`.
- Before/after screenshots: `C:\Users\owen\tapswipe-screenshots\2026-12-04\`
  (outside the repo).
