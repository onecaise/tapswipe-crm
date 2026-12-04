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
   does not apply. Hiding it elsewhere would make the mode invisible exactly where
   someone might wonder. *Question:* should Pre-apps, Ghost sheets and Support
   tickets also narrow? Not done — the request named five surfaces.
2. **A rep opening `/payouts/agents/<own id>` gets not-found.** Conservative; their
   months are on `/payouts`.
3. **The Users group lists inactive people too**, marked "inactive", so an admin
   can still open a departed rep's history.
4. **agent_number is read in its own query** rather than added to `PROFILE_SELECT`:
   that select gates every sign-in, and a column missing on a deployed schema there
   locks everyone out (2026-09-02). A failure here only hides the switch.
5. The e2e admin persona has an agent number (9001), so it now has the switch in
   every spec; its default is Everyone, so no other spec's view changed.
