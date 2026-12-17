# Partner login: the build in four prompts

Build plan, 17 Dec 2026, for the design in `docs/design/partner-login.md` (the memo). **Docs only**: nothing here is built, and nothing has been run against dev or prod. Branch `partner-login-design`.

The memo estimated 15 to 19 prompts. This plan does the same work in **four build prompts and a ship checklist**. Each prompt ships on its own, dark.

## 0. Final decisions (Owen, 17 Dec 2026)

These replace the memo's §7 open decisions. Build to them.

1. **Scope is what the memo assumed.** A partner login gets the principal's full view and work access for merchants (view only, as a rep), leads, ghost sheets, pre-apps (including submit and secrets entry), support tickets, proposals (quotes, line items, marketing events), notes, tasks and documents. It also gets read-only residual statements and payouts. It can never change the principal's profile, password, email, bank or payout details, rates or role. It can never be an admin, and the partner role can never be given to an admin.
2. **No read-only variant.** There is no `read_only` or `can_write` column.
3. **`created_by` on notes and tasks only.** Every other write is attributed through `audit_log`.
4. **The principal's display name comes from a small function**, `my_acting_context()`. The partner never reads the principal's `profiles` row, and the `profiles` SELECT policy does not change.
5. **Deactivating the principal removes the partner's access automatically**: the partner sees nothing. How this works is in §1.
6. **The partner may delete draft pre-apps and lost leads.** Each delete is audited with the real person as actor.
7. **One principal per partner. A principal may have several partners.**
8. **Payout logic and amounts do not change at all.** An equivalence test proves it (Prompt 3).
9. Partner writes are audited as `delegate_insert/update/delete`, not `cross_agent_*` (memo decision 9).
10. Secrets: the partner sees last four, like the rep, and can never reveal (memo decision 7).

**Why this matters:** many reps are partnerships (couples and teams) who share one rep profile and today share one login. A shared login means no audit row can tell the two people apart, and both lose access together on any reset or ban.

## 1. How "deactivate the principal, the partner sees nothing" works

There is no extra job to run. The rule lives in one place, `acting_agent_id()`, and is re-checked on every statement.

- `deactivate-user` sets the principal's `profiles.is_active = false` (and bans them in GoTrue).
- For the partner, `acting_agent_id()` joins to the principal's profile on each call. When `principal.is_active` is false it returns **`null`**. It never falls back to the partner's own id.
- Every owner policy reads `agent_id = (select acting_agent_id())`. Compared with `null`, that is never true, so every owner-scoped SELECT returns zero rows and every INSERT or UPDATE fails its `with check`. This happens in the same request as the deactivation; nothing is cached.
- Every changed definer function compares with `is distinct from` or checks for `null` explicitly, so a `null` acting id is a refusal, not a pass. (In plpgsql, `if x <> null then raise …` never raises. Prompt 2 and Prompt 3 forbid that form, and the guard test catches `coalesce(acting_agent_id…)`.)
- Edge Functions authorize through the caller-scoped client (RLS), so the partner gets 404 from them too.
- The partner's own login stays enabled (they still see reference data and the Document Center library). The app shows "<principal> account is inactive" (Prompt 4). Reactivating the principal brings access back, because the delegation row is still live.
- The same `null` result applies when the delegation is revoked, or the principal stops being an `agent` (for example promoted to admin).

Tests: the "principal deactivated" column of the RLS matrix (Prompt 2), the live Edge Function tests (Prompts 2 and 3) and an e2e spec (Prompt 4).

## 2. Changes from the suggested boundaries, and why

The suggested four boundaries hold. Seven pieces move because the code ties them to an earlier prompt:

1. **The five admin-RPC guards move to Prompt 1** (`set_user_role`, `set_agent_number`, `move_merchants`, `set_merchant_override`, `set_merchant_rep_share`). Prompt 1 lets an admin create a delegation row. From that moment a partner must not be promotable to admin or given an agent number, a merchant, an override or a share. Leaving that gap open until a later prompt would break "independently shippable".
2. **All 40 owner policies move to Prompt 2, including `rep_payout_rows` SELECT.** The guard test "no policy compares an owner column with the login directly" can then be complete in Prompt 2, with no allow-list that later prompts have to shrink. That policy is read-only by construction (no client write path), so moving it adds no write risk. Prompt 3 keeps the payout *functions*, the payout equivalence test and the residual export.
3. **The audit triggers move to Prompt 2.** Partner writes to core tables become possible in Prompt 2, so their audit label (`delegate_*`) and the "actor is the real person" tests must ship with them.
4. **The pre-app secrets live tests move to Prompt 2.** `submit-pre-app-secrets` and `read-pre-app-secrets` find the pre-app through RLS on `pre_apps`, so swapping the `pre_apps` policies (Prompt 2) is what opens them to a partner. The refusal tests (reveal gives 403, another rep's pre-app gives 404, deactivated principal gives 404) must land in the same prompt. Prompt 3 runs the live matrix for the other 14 functions.
5. **The four teardown lists are updated in Prompt 1 and Prompt 2, not only Prompt 4.** Prompt 1 adds two `profiles` FKs (`agent_delegates`) and Prompt 2 adds two more (`notes.created_by`, `tasks.created_by`). A live or e2e test that deletes a user with one of those rows still pointing at it fails. The FK-count test in `tests/rls/user-imports.test.ts` also goes 26 → 28 → 30. Prompt 4 audits all four lists again.
6. **The Manage Users UI in Prompt 1 sits behind a server-only flag, `PARTNER_LOGIN_UI=1`.** That flag is set in the local dev env and the Vercel **Preview** scope only, so on prod nobody can add a partner through the UI until Prompt 4 removes the flag. Without it, an admin could create a real partner on prod between Prompts 1 and 4, before the app knows how to write as one.
7. **`docs/claude/partner-login-progress.md` (a resume file) starts in Prompt 1**, and so does its CLAUDE.md index line, because `tests/unit/claude-md.test.ts` fails on an unindexed `docs/claude` file. The CLAUDE.md security-rule line on `acting_agent_id()` lands in Prompt 2, when the helper first decides access. Prompt 4 does the final docs pass.

**What "switched off" means in every prompt:** no `agent_delegates` row exists on prod until the ship checklist's last step. With no row, `acting_agent_id()` returns `auth.uid()` for every active user, so behaviour equals today. The equivalence tests prove that in each prompt.

**Between Prompt 2 and Prompt 4,** a partner on dev can *read* the principal's book, but the app still sends `agent_id = <own id>` on inserts. Those inserts fail loudly on the new `with check`. They never land in the wrong book. That is expected, and it is why the real partner is created only after Prompt 4.

## 3. Rules shared by every prompt

Each prompt below repeats these in full, so it can be pasted alone.

- Never run anything against dev or prod. That includes read-only commands: no `npm run db:push`, `db:dump`, `migration:list`, `functions:deploy`, `test:deployed`, no `supabase link`, no `--project-ref` or `--db-url`, and no prod scripts. The local stack (`npx supabase start`, `db reset`, `functions serve`) is fine.
- One branch per prompt, cut from `master` after the previous prompt merged. Commit after each working increment. Never merge. Never push to `master`.
- The schema doc `docs/tapswipe_crm_schema.sql` changes first, then the migration matches it.
- Every new function gets `revoke all … from public; grant execute … to authenticated, service_role;` in the same migration. Nothing is granted to `anon`.
- `acting_agent_id()` is used **only** where an owner column is compared with the caller, or where the caller's book is written as an owner. `auth.uid()` stays for the audit actor, reply author, rate-limit keys, `created_by` and the caller's own profile.
- e2e hygiene: no `next build` while e2e runs, targeted specs only (a full run only in Prompt 4), and check that no stale server holds :3000. After `npx supabase db reset`, run `npx supabase stop` then `npx supabase start` before e2e, because the reset-email spec needs the auth template back.

---

## Prompt 1: the delegation table, the helper, admin add/remove (dark)

Branch: `partner-login-1-delegates`, cut from `master`.

```text
Build step 1 of 4 of the partner login. The design is docs/design/partner-login.md (the memo), and the build plan, with Owen's final decisions, is docs/design/partner-login-build-prompts.md: read both in full first. Where the memo and the build plan differ, the build plan wins.

Goal of this step: the database objects and the admin tooling for a partner login, with NO effect on any existing access. After this step a delegation row can exist, but no policy reads it yet, so a partner sees an empty CRM. With no rows (prod), behaviour equals today.

HARD RULES
- Never run anything against dev or prod, not even read-only. No npm run db:push / db:dump / migration:list / functions:deploy / test:deployed, no supabase link, no --project-ref or --db-url, no scripts/push-prod-migration.ps1 or other prod scripts. The local stack is fine (npx supabase start, db reset, functions serve).
- Cut branch partner-login-1-delegates from master (git checkout master && git pull --ff-only && git checkout -b partner-login-1-delegates). Commit after each working increment. Do not merge. Do not push to master.
- docs/tapswipe_crm_schema.sql first, then the migration matches it.
- Follow CLAUDE.md's security rules exactly: four-step checklist for the new table (here steps 2-4, there is no agent_id), revoke/grant lines for every new function, nothing to anon, no exception handler around an audit insert.

READ FIRST
- CLAUDE.md (all of it), docs/claude/rpcs-profiles-audit.md, docs/claude/testing.md, docs/claude/payouts-and-teardown.md (the four teardown lists and the 26 profiles FKs), docs/claude/grants-inventory.md, docs/claude/reset-business-data.md, docs/claude/user-accounts.md, docs/claude/design-system.md.
- tests/helpers/db.ts (seed(), asPlatform, migrationsBefore, personas), tests/rls/set-user-role.test.ts, tests/rls/set-agent-number.test.ts, tests/rls/merchant-bulk.test.ts, tests/rls/merchant-overrides.test.ts, tests/rls/merchant-rep-shares.test.ts, tests/rls/grants.test.ts, tests/rls/grants-inventory.test.ts, tests/rls/processors.test.ts (RLS-enabled text pin), tests/rls/user-imports.test.ts (FK count), tests/rls/manage-users.test.ts, tests/rls/reset-business-data.test.ts.
- The current definitions (latest migration that creates each) of set_user_role, set_agent_number, move_merchants, set_merchant_override, set_merchant_rep_share.
- app/(app)/admin/users/page.tsx, components/manage-users-list.tsx, components/user-details-panel.tsx, e2e/manage-users.spec.ts, playwright.config.ts.
- The four teardown lists: scripts/seed-local-users.mjs (PROFILE_REFERENCES), tests/live/helpers/stack.ts, e2e/fixtures/seed.ts, seed-dev-local.mjs.

BUILD (one migration, made with npx supabase migration new partner_login_delegates)
1. Table agent_delegates exactly as memo §3.1: id identity, delegate_id and principal_id uuid not null references profiles(id) (NO ACTION), created_at, revoked_at, check delegate_id <> principal_id, unique partial index one live row per delegate_id, index on principal_id where live. NO read_only column. Several partners per principal is allowed. RLS enabled explicitly; one policy "admin only select" using (is_admin()); grant select to authenticated; grant select, delete to service_role; no insert or update grant to anyone; nothing to anon.
2. acting_agent_id(): security definer, stable, set search_path = public, the body from memo §3.1. It returns null for an inactive caller, auth.uid() when the caller has no live delegation, the principal's id when caller and principal are both active role 'agent', and null otherwise (principal inactive, principal not an agent, caller not an agent). It must never fall back to auth.uid() for a caller with a live delegation.
3. my_acting_context(): security definer, stable, set search_path = public, built with jsonb_build_object so hidden keys are ABSENT: { acting_agent_id, is_delegate, principal: { id, full_name, agent_number, is_active } }, with the principal key present only for a delegate. Nothing else from the principal's profile (no territory, manager, legal names, split, email). This is the "small function" that gives the partner the principal's display name; the profiles SELECT policy does NOT change.
4. add_agent_delegate(delegate_id_input uuid, principal_id_input uuid, reason_input text) and revoke_agent_delegate(delegation_id_input bigint, reason_input text): security definer, is_admin() first, set search_path, reason 10-500 characters, no exception handler, one audit_log row each with auth.uid() as actor. add refuses (each with its own clear message): the delegate is an admin, inactive, already a live delegate, a principal of anyone, holds an agent_number, owns any row in merchants, leads, ghost_sheets, pre_apps, support_tickets, notes, tasks, quotes, marketing_material_events or rep_payout_rows, or is a live override recipient or share party; the principal is not an active agent, or is itself a live delegate; delegate = principal. Lock both profiles rows (for update) before deciding. revoke sets revoked_at and refuses an already revoked row.
5. The five guards, each one line after is_admin(), re-creating each function with its privilege lines restated and nothing else changed: set_user_role refuses to make a live delegate admin AND refuses to make a principal with a live delegate admin (revoke first); set_agent_number refuses a live delegate; move_merchants refuses a live delegate as the target owner (in preview and apply); set_merchant_override refuses a live delegate as recipient; set_merchant_rep_share refuses a live delegate as a party.
6. scripts/reset-business-data.sql: agent_delegates joins keep_tables (it is user configuration, like profiles).
7. Rollback file scripts/partner-login-rollback-1.sql: refuses (raise) if any live delegation exists, then restores the five guarded functions to their previous text with their privilege lines, and drops my_acting_context, acting_agent_id, add/revoke and the table. Not a migration; if ever needed it is copied into a new forward migration.

APP (minimal, behind a flag)
8. Manage Users, shown only when process.env.PARTNER_LOGIN_UI === "1" (server-only, read in the page and passed down; never NEXT_PUBLIC). In the principal's details panel: "Partner logins" listing live partners by name, and "Add partner login…" (choose an existing active agent user with no agent number, type a reason) calling add_agent_delegate. In a partner's row: a "Partner of <principal>" tag and a "Remove partner access" action (reason, calls revoke_agent_delegate; the confirm dialog offers "and deactivate the login", on by default, via the existing deactivate-user path). For a partner row hide role change, agent number, split and rep identity actions. Use the existing dialog patterns from the recent Manage Users redesign (dialogs open after the menu closes), design-system tokens only, and lib/edge-functions.ts for any function error. Show RPC refusals by their message, never a raw error object.
9. Set PARTNER_LOGIN_UI=1 for the e2e server (read playwright.config.ts; it runs npm run dev, so .env.development.local or the webServer env) and document the variable in .env.example.

TESTS
10. tests/rls/partner-login-delegates.test.ts: grants and RLS (authenticated can select nothing unless admin; direct insert/update/delete as agent, partner and admin each give permission denied; anon nothing; RLS enabled pinned in the migration text like processors.test.ts); every refusal of add/revoke, each as rep (PT403-style refusal) and as admin with bad input; audit rows written with the admin as actor; the unique live index; history kept after revoke; acting_agent_id() for: admin, rep, other rep, deactivated rep (null), partner (principal id), partner with deactivated principal (null), partner with principal promoted to admin through a raw platform update (null), revoked partner (own id); my_acting_context() shape with keys absent, not null, for a non-delegate. The equivalence test: for every seeded non-delegate persona, acting_agent_id() = auth.uid().
11. The five guards: one refusal test each in its existing test file, and the existing tests in those files unchanged and green.
12. grants.test.ts and grants-inventory.test.ts (and docs/claude/grants-inventory.md) for the table and the four functions; user-imports.test.ts FK count 26 -> 28 with a comment naming the two columns; reset-business-data.test.ts for keep_tables.
13. A hermetic rollback test: all migrations, then scripts/partner-login-rollback-1.sql, gives the same pg_policies and pg_get_functiondef text for the five functions as migrationsBefore(<this migration>), and no agent_delegates objects.
14. The four teardown lists: delete agent_delegates rows (by delegate_id and principal_id) before any profile is deleted, in all four. Add a live test (tests/live/partner-login-teardown.test.ts or an existing teardown test) that creates a delegation and proves the stack.ts teardown removes the users cleanly.
15. e2e/partner-login-admin.spec.ts (targeted): admin adds a partner for a seeded agent from the details panel, sees the tag, removes access with a reason; with the flag off (a second project or a test that checks the env) the action is absent. Prove the spec by reverting the add call and seeing it fail.
16. Create docs/claude/partner-login-progress.md (branches, migrations in push order, done, next) and add its line to the CLAUDE.md docs index.

RUN, IN THIS ORDER, ALL GREEN
npm test (all files load; report the new count vs 3377), npx tsc --noEmit, npm run lint, npm run build; then npx supabase db reset, npx supabase stop, npx supabase start, npx supabase functions serve (background), npm run test:live (report count vs 416); then npx playwright test e2e/partner-login-admin.spec.ts e2e/manage-users.spec.ts e2e/manage-users-layout.spec.ts.

REPORT BACK (short)
- Branch, commits (hash + subject), migration file name.
- Test counts: hermetic, live, the e2e specs run, each before -> after, and any failure with its output.
- The refusal list of add_agent_delegate as built.
- Anything in the memo you found wrong or changed, and why.
- Confirm: no command touched dev or prod.
- The owner's dev deploy and preview checks for this step, copied from the build plan's "Owner checks after Prompt 1".
```

**Owner checks after Prompt 1** (you run these; Claude does not):

1. Vercel: add `PARTNER_LOGIN_UI=1` to the **Preview** environment only (never Production).
2. Dev deploy, per §6 below: `npm run guard:linked`, `npm run migration:list`, `npm run db:push -- --dry-run` (exactly the one new migration), `npm run db:push`, then `npm run migration:list` again.
3. Preview (requests must go to `vdjtosofrimipklbdjbi.supabase.co`), as admin: Manage Users → Add user "Partner Test" (agent, no agent number) → on a dev test rep's details panel, **Add partner login…** with a reason. Expect the "Partner of …" tag; trying to make Partner Test an admin is refused; giving them an agent number is refused.
4. Sign in as Partner Test: the CRM is empty (expected in this step), and there are no admin pages.
5. As admin: **Remove partner access** (leave "deactivate" on). In the dev SQL Editor: `select action, actor_id from audit_log where action like '%agent_delegate%' order by id desc limit 2;` gives two rows with your admin id. Leave Partner Test deactivated; re-add them when checking Prompt 2.
6. Ship to prod per §6, then confirm `select count(*) from agent_delegates;` is **0** on prod.

---

## Prompt 2: the core policies, functions, authorship and audit

Branch: `partner-login-2-core`, cut from `master` after Prompt 1 merged.

```text
Build step 2 of 4 of the partner login. Read docs/design/partner-login.md (the memo) and docs/design/partner-login-build-prompts.md (the build plan; it wins where they differ) in full, then docs/claude/partner-login-progress.md for what step 1 built.

Goal of this step: a partner login sees and works the principal's book in the core tables, at the database layer. Every owner-column comparison in a policy switches to the helper, the core definer functions switch, notes and tasks gain created_by, and partner writes are audited as the real person. With no delegation rows (prod), behaviour equals today, and the equivalence test proves it. The app is NOT changed in this step (step 4 does that).

HARD RULES
- Never run anything against dev or prod, not even read-only. No npm run db:push / db:dump / migration:list / functions:deploy / test:deployed, no supabase link, no --project-ref or --db-url, no prod scripts. The local stack is fine.
- Cut branch partner-login-2-core from master (git checkout master && git pull --ff-only && git checkout -b partner-login-2-core). Commit after each working increment. Do not merge. Do not push to master.
- docs/tapswipe_crm_schema.sql first, then the migration.
- Policy rewrites use drop policy / create policy with the SAME names; the only change in each expression is auth.uid() -> (select acting_agent_id()) on the owner column. Never wrap the helper in coalesce, never fall back to auth.uid(). In plpgsql, compare with "is distinct from" or test for null explicitly: "if owner <> acting then raise" never raises when acting is null.
- auth.uid() STAYS for: audit actor, support_ticket_replies.author_id, both bug_reports policies, the profiles own-row policy, rate-limit keys, created_by.
- The four invoker functions named in CLAUDE.md (search_crm, dashboard_counts, the report functions, lead_board_counts, move_lead_to_lost, payout_period_summary) stay invoker; tests assert prosecdef false.
- log_cross_agent_change() keeps failing closed: no exception handler.

READ FIRST
- CLAUDE.md, docs/claude/rpcs-profiles-audit.md, docs/claude/notes-tasks-documents.md, docs/claude/proposals-and-catalog.md, docs/claude/edge-functions-and-storage.md, docs/claude/testing.md, docs/claude/perf-audit.md (the per-row helper cost and why (select …) matters), docs/claude/payouts-and-teardown.md (teardown lists).
- Every policy named in memo §1.2, read from pg_policies after applying all migrations (a throwaway PGlite, as the memo did), not from the spec text.
- The current definitions of check_duplicates, submit_pre_app, reopen_pre_app, pre_app_missing_fields, pre_app_secrets_presence, delete_draft_pre_app, delete_lost_lead, move_lead_to_lost, convert_ghost_sheet_to_lead, log_cross_agent_change, log_cross_agent_reply.
- tests/helpers/db.ts, tests/rls/audit-trigger.test.ts, notes-tasks.test.ts, move-lead-to-lost.test.ts, delete-drafts-lost.test.ts, check-duplicates.test.ts, pre-apps.test.ts, deactivation.test.ts, tests/unit/row-cap-guard.test.ts (model for the guard test), tests/live/pre-app-secrets.test.ts, tests/live/helpers/stack.ts.
- supabase/functions/submit-pre-app-secrets and read-pre-app-secrets (to confirm they need no code change: they find the pre-app through the caller's client).

BUILD (one migration: npx supabase migration new partner_login_core)
1. All 40 owner policies of memo §1.2, on merchants, leads, ghost_sheets, pre_apps, pre_app_owners, pre_app_terminal, pre_app_business_profile, support_tickets, support_ticket_replies (ticket-owner test only), notes, tasks, quotes (both comparisons, including the lead subquery), quote_line_items, marketing_material_events (including the lead subquery), rep_payout_rows. Child tables keep is_active_agent() wrapping the exists. The profiles SELECT policy does not change.
2. Definer functions switched to the acting id, privilege lines restated: check_duplicates (own vs redacted against the acting id; it still only warns), submit_pre_app, reopen_pre_app, pre_app_missing_fields, pre_app_secrets_presence, delete_draft_pre_app, delete_lost_lead (both audited with auth.uid() as actor).
3. move_lead_to_lost (stays invoker): the Lost note gets agent_id = the lead's agent_id, created_by = auth.uid().
4. Search every function body and every column default for auth.uid() WRITTEN into an owner column (insert values, defaults, triggers), not only comparisons. convert_ghost_sheet_to_lead already uses sheet.agent_id; confirm, and list every other one you find in the report with what you did.
5. notes.created_by and tasks.created_by: uuid not null default auth.uid() references profiles(id) (NO ACTION), backfilled = agent_id before the not null; a before insert trigger forces created_by := auth.uid() for client roles (authenticated), so a client cannot spoof it; no client UPDATE grant on either column (check the existing column grants; tasks may have UPDATE, and created_by must not be in it).
6. log_cross_agent_change() and log_cross_agent_reply(): when the actor is a live, active delegate of the row's owner (read through acting_agent_id() for the actor, not agent_delegates directly), the action is delegate_insert / delegate_update / delegate_delete; otherwise unchanged. actor_id stays auth.uid(). No exception handler.
7. Rollback file scripts/partner-login-rollback-2.sql: restores every policy, function and trigger function above to its previous text with privilege lines, drops the created_by triggers and columns. Not a migration.

TESTS
8. tests/rls/partner-login-matrix.test.ts, table-driven so gaps show: personas {partner, principal, other rep, admin, deactivated partner, partner with deactivated principal, revoked partner} x the 15 tables x {select principal's rows, select other rep's rows, insert with agent_id = principal, insert with agent_id = self, insert with agent_id = other rep, update principal's row, update other's row, delete}. Expected: the partner equals the principal on the principal's rows and sees/does nothing on the other rep's; the three disabled partner personas see nothing and every write is refused; admin unchanged; deletes as before (mostly admin-only). Writes that are admin-only or have no client path (merchants writes, rep_payout_rows, notes UPDATE) stay refused for the partner.
9. Per function, as partner, principal, other rep, admin, and partner with deactivated principal: the seven definers above and move_lead_to_lost. Partner deletes of a draft pre-app and a lost lead succeed and the audit row's actor is the partner. prosecdef stays false for the invoker set.
10. Audit: a partner insert, update and delete on a core table each write one audit row, action delegate_*, actor = partner; an unrelated cross-book write still logs cross_agent_*; the trigger still fails closed (the existing audit-trigger test pattern). created_by: a partner's note shows created_by = partner and agent_id = principal; a client-supplied created_by is overwritten; created_by cannot be updated.
11. THE GUARD TEST, tests/rls/partner-login-guard.test.ts: after all migrations, every policy's qual and with_check in public is scanned. It fails if any policy compares an owner column (agent_id, or any column that references profiles(id) and means the owner) with auth.uid() directly, if any policy other than agent_delegates' own reads agent_delegates, or if any policy or function body contains coalesce( around acting_agent_id. The allow-list is exactly: support_ticket_replies author_id, the two bug_reports policies, the profiles own-row policy. Prove it by temporarily reverting one policy in a scratch migration and seeing it fail.
12. EQUIVALENCE for reps and admins, tests/rls/partner-login-equivalence.test.ts: build one DB from migrationsBefore(<this migration>) and one from all migrations, seed both the same, and for each persona {admin, rep, other rep, deactivated rep} record, as authenticated, the sorted ids of every row visible in the 15 tables plus the results of dashboard_counts, lead_board_counts, search_crm (a fixed query), kpi_pre_app_months, kpi_ticket_months, check_duplicates (fixed inputs) and pre_app_missing_fields. The two snapshots must be identical. The whole existing hermetic suite also stays green unchanged.
13. The pre-app secrets refusal, live, in tests/live/pre-app-secrets.test.ts or a new tests/live/partner-login-secrets.test.ts (use skipWhenFunctionsDown() and warmFunctions([...])): as partner, submit-pre-app-secrets on the principal's draft succeeds and the audit actor_id is the partner; read-pre-app-secrets gives last four on the principal's pre-app (200), 404 on another rep's, and reveal gives 403 before any lookup; with the principal deactivated, both give 404; the four *_secrets tables still have zero policies and zero grants (hermetic, existing tests stay).
14. FK count in user-imports.test.ts 28 -> 30; grants tests for any changed column grants; the four teardown lists: notes and tasks rows with created_by pointing at a user being deleted are removed (or the user's own notes deleted) before the profile, in all four; a live teardown test proves it with a partner-authored note.
15. Hermetic rollback test: all migrations + scripts/partner-login-rollback-2.sql gives the same pg_policies and function text as migrationsBefore(<this migration>).
16. CLAUDE.md, in the security rules: one line saying that owner columns are compared with (select acting_agent_id()), never auth.uid(), and auth.uid() stays for actor, author and rate limits, with the guard test named. docs/claude/rpcs-profiles-audit.md: a short section on the helper and the delegate_* audit actions. Update docs/claude/partner-login-progress.md.

RUN, IN THIS ORDER, ALL GREEN
npm test (report new count vs step 1's), npx tsc --noEmit, npm run lint, npm run build; then npx supabase db reset, npx supabase stop, npx supabase start, npx supabase functions serve (background), npm run test:live; then the targeted e2e specs that touch notes, leads and pre-apps, to prove reps are unaffected: npx playwright test e2e/lead-timeline.spec.ts e2e/pre-app-wizard.spec.ts e2e/delete-drafts-lost.spec.ts e2e/lead-board.spec.ts e2e/followups.spec.ts.

REPORT BACK (short)
- Branch, commits, migration file name.
- Test counts before -> after for each suite run; any failure with output.
- The number of policies rewritten (expect 40) and functions changed, and any extra auth.uid()-as-owner write you found in step 4.
- The guard test's allow-list as built, and the revert experiment's result.
- Anything in the memo you found wrong or changed, and why.
- Confirm: no command touched dev or prod.
- The owner's checks for this step, copied from the build plan's "Owner checks after Prompt 2".
```

**Owner checks after Prompt 2:**

1. Dev deploy, per §6 (exactly one new migration in the dry run).
2. Dev SQL Editor: `select count(*) from pg_policies where schemaname = 'public' and (qual like '%acting_agent_id%' or with_check like '%acting_agent_id%');` gives **40**.
3. Preview, as a dev test rep (no partner): dashboard, leads, a lead's notes, a pre-app, tickets and payouts look exactly as before.
4. As admin: reactivate Partner Test and add them as partner of that rep again. As Partner Test: the rep's merchants, leads, pre-apps, tickets, proposals and payouts are visible. Creating a lead from the UI **fails** (expected until Prompt 4: the app still sends the partner's own id).
5. As admin, deactivate the rep. As Partner Test, reload: every list is empty. Reactivate the rep: the lists come back.
6. Remove partner access (deactivate on). Ship to prod per §6, then confirm `select count(*) from agent_delegates;` is **0** on prod.

---

## Prompt 3: payouts, residuals, dashboards, search, exports

Branch: `partner-login-3-payouts`, cut from `master` after Prompt 2 merged.

```text
Build step 3 of 4 of the partner login. Read docs/design/partner-login.md (the memo) and docs/design/partner-login-build-prompts.md (the build plan; it wins where they differ) in full, then docs/claude/partner-login-progress.md for steps 1 and 2.

Goal of this step: the partner's read-only residual and payout access is complete and proven, the remaining owner-scoped definer functions switch to the helper, export-residuals names work without widening profiles, the dashboard, KPI, lead board and global search are proven to follow the principal's book, every Edge Function is tested as a partner, and an equivalence test proves payout logic and amounts did not change at all. With no delegation rows (prod), behaviour equals today.

HARD RULES
- Never run anything against dev or prod, not even read-only. No npm run db:push / db:dump / migration:list / functions:deploy / test:deployed, no supabase link, no --project-ref or --db-url, no prod scripts. The local stack is fine.
- Cut branch partner-login-3-payouts from master (git checkout master && git pull --ff-only && git checkout -b partner-login-3-payouts). Commit after each working increment. Do not merge. Do not push to master.
- docs/tapswipe_crm_schema.sql first, then the migration.
- Payout logic and amounts must not change. Do NOT edit commit_residual_import_v3, any payout-period function, rep_payout_summary, merchant_processor_summary, payout_period_summary, agent_payout_summary, export-report, or the residual parser. If you believe one needs a change, stop and say so in the report instead.
- export-residuals must never use supabaseAdmin (CLAUDE.md): it stays caller-scoped.
- my_share_partners() stays party-only and my_override_recipients() returns the caller's own debits only; jsonb_build_object shapes with hidden keys absent, not null.
- Same helper rules as step 2: no coalesce around acting_agent_id, null is a refusal, auth.uid() stays for actor and rate limits.

READ FIRST
- CLAUDE.md, docs/claude/payouts-and-teardown.md, docs/claude/rpcs-profiles-audit.md, docs/design/dashboard-kpis.md, docs/claude/row-cap-sweep.md, docs/claude/edge-functions-and-storage.md, docs/claude/testing.md.
- The current definitions of my_share_partners, my_override_recipients, and of every remaining definer function that mentions both agent_id and auth.uid() (list them from pg_proc after applying all migrations).
- supabase/functions/export-residuals/index.ts (how names are read today, around the profiles read), supabase/functions/_shared.
- tests/rls/my-share-partners.test.ts, merchant-overrides.test.ts, rep-payouts.test.ts, reports.test.ts, payout-period-summary.test.ts, dashboard-kpis.test.ts, dashboard-and-search.test.ts, lead-board.test.ts, commit-residual-import-v3.test.ts and the payout fixtures they use; tests/live/*.test.ts for each Edge Function; e2e/fixtures/payouts-month-baseline.json and e2e/payouts-month-page.spec.ts.

BUILD (one migration: npx supabase migration new partner_login_payout_reads)
1. my_share_partners() and my_override_recipients(): the caller test uses the acting id (null refuses), shapes unchanged, privilege lines restated.
2. Any other definer that decides ownership by comparing with auth.uid() and was not switched in step 2: switch it, or list it in the report as deliberately unchanged with the reason (actor, rate limit, own profile, admin-only).
3. export-residuals: read the rep's name and agent number for the principal's ledger rows through my_acting_context() when is_delegate is true, through the existing caller-scoped profiles read otherwise. No supabaseAdmin. No other change to its output columns or order.
4. Rollback file scripts/partner-login-rollback-3.sql for the migration (functions restored with privilege lines). The export-residuals rollback is redeploying the master version of the function.

TESTS
5. THE PAYOUT EQUIVALENCE TEST, tests/rls/partner-login-payout-equivalence.test.ts: two DBs, one from migrationsBefore(<the step 1 migration>) and one from all migrations, the same seed and the same payout fixture (at least: a plain merchant, a shared account, an owner-funded and a company-funded override, an adjustment line on a paid month, a replace). Commit the same months with commit_residual_import_v3 in both. Compare, to the cent and column by column (ignoring generated ids and timestamps): every rep_payout_rows row, rep_payout_summary(), merchant_processor_summary(), payout_period_summary(), agent_payout_summary(), as admin and as each rep. Then, in the all-migrations DB only, add a live delegation for the principal and re-run every query: admin and every rep get the same figures again, and the partner's results equal the principal's exactly. The commit run with the delegation present also produces identical ledger rows.
6. Functions as partner, principal, other rep, admin and partner with deactivated principal: my_share_partners, my_override_recipients (party-only, hidden keys absent), dashboard_counts, lead_board_counts, search_crm, kpi_pre_app_months, kpi_residual_months, kpi_ticket_months, payout_period_summary, agent_payout_summary, the merchant_list view: the partner equals the principal, the disabled partner gets zero/empty, other rep and admin unchanged.
7. THE FUNCTION GUARD, added to tests/rls/partner-login-guard.test.ts: every prosecdef function in public whose body mentions agent_id together with auth.uid() is pinned to a reviewed list, each entry tagged "acting id" or "actor/self only: <reason>". A new such function fails the test until classified. Also: no function other than acting_agent_id, my_acting_context, add_/revoke_agent_delegate and the step 1 guards reads agent_delegates.
8. Live, tests/live/partner-login-functions.test.ts (skipWhenFunctionsDown(), warmFunctions([...])): every one of the 16 Edge Functions as partner, principal, other rep and partner with deactivated principal. The 11 admin-only functions give the partner the same status a rep gets. export-residuals: the partner gets exactly the principal's rows with the principal's name filled in; other rep's data never appears; deactivated principal gives an empty export (or the rep's 404, whichever a rep with no rows gets today). The two file-URL functions behave as for a rep. (The pre-app secrets pair was covered in step 2; re-run it, do not duplicate it.)
9. The existing e2e payout specs stay green against payouts-month-baseline.json.
10. Update docs/claude/payouts-and-teardown.md (one paragraph: a partner reads the principal's ledger, read-only, and nothing in a payout reads agent_delegates), docs/claude/edge-functions-and-storage.md (export-residuals names), grants inventory if any grant changed, and docs/claude/partner-login-progress.md.

RUN, IN THIS ORDER, ALL GREEN
npm test, npx tsc --noEmit, npm run lint, npm run build; then npx supabase db reset, npx supabase stop, npx supabase start, npx supabase functions serve (background), npm run test:live; then npx playwright test e2e/payouts-month-page.spec.ts e2e/payouts-roles.spec.ts e2e/payouts-shares.spec.ts e2e/admin-reports.spec.ts e2e/dashboard-kpis.spec.ts e2e/dashboard-inventory.spec.ts.

REPORT BACK (short)
- Branch, commits, migration file name, and whether export-residuals changed (it must be deployed if so).
- Test counts before -> after; any failure with output.
- The payout equivalence result: number of rows and figures compared, and that they matched to the cent with and without a delegation.
- The function guard's reviewed list.
- Anything in the memo you found wrong or changed, and why.
- Confirm: no command touched dev or prod.
- The owner's checks for this step, copied from the build plan's "Owner checks after Prompt 3".
```

**Owner checks after Prompt 3:**

1. Dev deploy, per §6, **plus** `npm run functions:deploy -- export-residuals` and `npx supabase functions list --project-ref vdjtosofrimipklbdjbi` (`export-residuals` ACTIVE, updated today).
2. Preview, as admin: `/admin/reports`, Reports 1 and 2 for the latest committed dev month: the totals equal a screenshot taken **before** the deploy, to the cent.
3. As a dev test rep: their payouts page and statement are unchanged; Export residuals downloads with their name.
4. Re-add Partner Test as that rep's partner. As Partner Test: payouts and the statement show the rep's figures and no edit buttons; Export residuals gives the same file as the rep's (same rows, the rep's name); the dashboard KPI cards equal the rep's.
5. Remove partner access. Ship to prod per §6 (with the function), then confirm `agent_delegates` is **0** on prod and Reports 1 and 2 on prod match the pre-deploy screenshot.

---

## Prompt 4: the app, e2e, teardown audit and docs

Branch: `partner-login-4-app`, cut from `master` after Prompt 3 merged.

```text
Build step 4 of 4 of the partner login. Read docs/design/partner-login.md (the memo), docs/design/partner-login-build-prompts.md (the build plan; it wins where they differ) and docs/claude/partner-login-progress.md in full.

Goal of this step: the app works as a partner. Everything the partner adds belongs to the principal's book, a clear "Working for <principal>" indicator shows on every page, notes and tasks show the real author, the inactive-principal case has its own screen, the Manage Users flag is removed, all four teardown lists are audited, the docs are final, and a full end-to-end pass is green. No migration is expected in this step; if you find you need one, stop and explain why in the report.

HARD RULES
- Never run anything against dev or prod, not even read-only. No npm run db:push / db:dump / migration:list / functions:deploy / test:deployed, no supabase link, no --project-ref or --db-url, no prod scripts. The local stack is fine.
- Cut branch partner-login-4-app from master (git checkout master && git pull --ff-only && git checkout -b partner-login-4-app). Commit after each working increment. Do not merge. Do not push to master.
- Next 16 is not the Next you know: read the relevant guide in node_modules/next/dist/docs/ before writing code. Dynamic data inside <Suspense> (cacheComponents). Design-system tokens only (docs/claude/design-system.md): the indicator uses Callout / neutral tokens, never a status colour, never primary or destructive red.
- A partner can never change the principal's profile, password, email, bank or payout details, rates or role. The partner's account page edits only their own name and password.
- e2e: no next build while e2e runs; check nothing stale holds :3000; targeted specs while building, one full run at the end; prove each new spec by reverting its fix.

READ FIRST
- CLAUDE.md, docs/claude/design-system.md, docs/claude/project-state.md, docs/claude/testing.md, docs/claude/payouts-and-teardown.md (teardown lists), docs/claude/features-decisions.md (the admin "Everyone / My accounts" switch, which a partner must never see).
- lib/auth.ts (getCurrentProfile, requireUser), app/(app)/layout.tsx, lib/nav.ts, lib/timeline.ts, every insert form and data loader: grep for agentId={profile.id}, profile.id, loadMyTaskDigest, loadOwnShareViews, viewerId, and /summary/${profile.id}.
- e2e/auth.setup.ts, e2e/helpers, e2e/fixtures/seed.ts, e2e/partner-login-admin.spec.ts (from step 1).

BUILD
1. getCurrentProfile(): also call my_acting_context() and expose profile.actingAgentId, profile.isDelegate and profile.principal ({ id, fullName, agentNumber, isActive }). Keep the existing failure states. A non-delegate's actingAgentId equals profile.id.
2. Every site where the caller's id means THE BOOK (about 25: the lead, ghost-sheet, pre-app, support-ticket, notes, tasks, marketing-event and quote forms; loadMyTaskDigest; the residual summary link; loadOwnShareViews; the proposal builder's viewerId) uses profile.actingAgentId. Every site where it means THE PERSON (ticket reply authorId, bug-report launcher, bell watermark, password change, own name) keeps profile.id. Give the report a two-column list of every site you changed and every one you left, with the reason.
3. "Working for <principal full name> (agent <number>). Everything you add belongs to their book." as a persistent bar under the topbar on every (app) page, for a delegate only. The sidebar keeps the partner's own name.
4. Principal inactive (principal.isActive false, or acting id null): every (app) page shows "<principal> account is inactive. Ask an admin." instead of empty lists; the Document Center and the partner's own account page still work.
5. Notes and tasks panels and the lead timeline show the created_by name as the author (lib/timeline.ts no longer treats agent_id as the author). The name lookup must work for a rep reading a partner-authored note: use a definer helper only if RLS on profiles prevents it, and if so it returns full_name only for authors of rows the caller can already see; report what you chose.
6. Remove the PARTNER_LOGIN_UI flag from the code, .env.example, .env.development.local and the e2e config: the Manage Users partner actions are now always on. The Everyone / My accounts switch stays admin-only.
7. The four teardown lists, audited again: scripts/seed-local-users.mjs PROFILE_REFERENCES, tests/live/helpers/stack.ts, e2e/fixtures/seed.ts, seed-dev-local.mjs. Each deletes agent_delegates (both columns) and the created_by rows before profiles. Add a partner persona to e2e/fixtures/seed.ts and e2e/auth.setup.ts (storage state) and to seed-dev-local.mjs.

TESTS
8. e2e/partner-login.spec.ts, only what a person finds by looking: the partner signs in and sees the Working-for bar with the principal's name; creates a lead, adds a note, converts it to a pre-app, fills it (including the secrets step) and submits; the principal signs in and sees the lead, the pre-app and the note with the partner as author; the partner deletes a draft pre-app and a lost lead; the partner's payouts page shows the principal's figures with no edit actions; the partner has no admin pages and no Everyone / My accounts switch; the partner's account page offers only own name and password. e2e/partner-login-deactivation.spec.ts: admin deactivates the principal, the partner sees the inactive screen; admin reactivates, access returns; admin removes partner access, the partner's lists are empty. Extend e2e/partner-login-admin.spec.ts for the flag removal. Prove each spec by reverting its fix.
9. Unit or hermetic tests where they fit (a test that getCurrentProfile maps my_acting_context, a test that no insert form passes profile.id as agentId: a grep-style guard in tests/unit like row-cap-guard, with an annotated allow-list).
10. Docs: CLAUDE.md (security rules: the partner login in one or two lines, the deactivation rule, "acting_agent_id() for the book, auth.uid() for the person"; What this project is; the test baselines in the Commands block, from this run), docs/tapswipe_crm_schema.sql notes, docs/claude/project-state.md (routes and helpers), docs/claude/user-accounts.md (how to add and remove a partner, and that the partner's own login is deactivated separately), docs/claude/partner-login-progress.md marked done.

RUN, IN THIS ORDER, ALL GREEN
npm test, npx tsc --noEmit, npm run lint, npm run build; then npx supabase db reset, npx supabase stop, npx supabase start, npx supabase functions serve (background), npm run test:live; then the new specs targeted; then the FULL npm run test:e2e once (nothing else running; record the duration; any flake re-run alone and named).

REPORT BACK (short)
- Branch, commits.
- Test counts before -> after for all four suites, the full e2e duration, any failure with output.
- The changed/unchanged call-site list (book vs person).
- How author names are read (item 5).
- Anything in the memo you found wrong or changed, and why.
- Confirm: no command touched dev or prod.
- The owner's checks for this step, copied from the build plan's "Owner checks after Prompt 4", then the ship checklist (§5).
```

**Owner checks after Prompt 4:**

1. No migration and no function deploy are expected. If the report lists one, deploy it to dev per §6 first.
2. Vercel: remove `PARTNER_LOGIN_UI` from the Preview environment.
3. Preview, with Partner Test as partner of a dev test rep: the Working-for bar; create a lead, a note and a pre-app, and submit it; sign in as the rep and see them, with Partner Test as the note's author; payouts read-only; no admin pages; the account page edits only Partner Test's own name and password.
4. Deactivate the rep: Partner Test sees the inactive screen. Reactivate: access returns. Remove partner access (deactivate on): empty.
5. Dev SQL Editor: `select action, actor_id from audit_log order by id desc limit 10;` shows `delegate_*` rows with Partner Test's id, the deletes and the secrets entry with Partner Test as actor.
6. Then the ship checklist (§5).

---

## 5. Ship and verify (after Prompt 4)

1. Prompt 4 merged to `master` per §6; Vercel `master` deploy **Ready**.
2. Prod checks: `npm run test:deployed` green. Prod SQL Editor: `select count(*) from agent_delegates;` gives 0; the 40-policy count query from Prompt 2's checks gives 40; Reports 1 and 2 for the latest month equal the pre-Prompt-2 screenshot.
3. Run the **Security pass** (§8) on the local stack at `master`, and fix anything it finds before step 4.
4. On prod, as admin: Add user (the partner's own email, role agent, no agent number), then on the principal's details panel **Add partner login…** with the reason ("Partner of <rep>, approved by Owen <date>").
5. The partner signs in, sets their own password, and confirms the Working-for bar shows the right principal and the right book.
6. **Rotate the shared login's password** the same day. The principal keeps their own login.
7. Kill switch if anything is wrong: **Remove partner access** on that row (instant, audited, no deploy).

## 6. Ship order: the commands for each prompt

The same pattern for every prompt, following `docs/claude/hosted-projects-and-deployment.md` and `docs/claude/deploy-override-funding.md`. Replace `<branch>` and `<migration>`. Every step reads before it writes.

**Dev**

```powershell
npm run guard:linked                                  # linked = vdjtosofrimipklbdjbi (dev); dev not paused
npm run db:dump -- -f C:\Users\owen\tapswipe-backups\dev-schema-<date>.sql
npm run db:dump -- --data-only -f C:\Users\owen\tapswipe-backups\dev-data-<date>.sql
npm run migration:list                                # Remote ends at the previous prompt's migration
npm run db:push -- --dry-run                          # lists EXACTLY <migration>
npm run db:push
npm run migration:list                                # both columns end at <migration>
npm run functions:deploy -- export-residuals          # Prompt 3 only (and any function a report names)
git push -u origin <branch>                           # Vercel preview; Network tab must show vdjtosofrimipklbdjbi
```

Then that prompt's **Owner checks** on the preview. Anything unticked: stop.

**Prod** (one sitting; the linked project stays dev)

```powershell
$sec = Read-Host -AsSecureString "prod database password"
$env:PGPASSWORD = [Net.NetworkCredential]::new('', $sec).Password
$env:SUPABASE_DB_PASSWORD = $env:PGPASSWORD
Remove-Variable sec
$prod = "postgresql://postgres.zuvsdkjnfstrjahstsmg@aws-0-us-west-2.pooler.supabase.com:5432/postgres"
npx supabase db dump --db-url $prod -f C:\Users\owen\tapswipe-backups\prod-schema-<date>.sql
npx supabase db dump --db-url $prod --data-only -f C:\Users\owen\tapswipe-backups\prod-data-<date>.sql
powershell -File scripts\push-prod-migration.ps1 -DryRun   # TARGET aws-0, EXACTLY <migration>
powershell -File scripts\push-prod-migration.ps1           # RESULT: PASS
# Prompt 3 only:
npx supabase functions deploy export-residuals --project-ref zuvsdkjnfstrjahstsmg
npx supabase functions list --project-ref zuvsdkjnfstrjahstsmg
"export-residuals " + (curl.exe -s -o NUL -w "%{http_code}" -X POST "https://zuvsdkjnfstrjahstsmg.supabase.co/functions/v1/export-residuals")   # 401
```

The schema goes to prod **before** the app merges, because the old app works against the new schema (for non-delegates the helper equals `auth.uid()`, and `created_by` defaults itself), but the new app does not work against the old one.

**Merge and live checks**

```powershell
git checkout master
git pull --ff-only
git merge --ff-only <branch>
git push origin master
npm run test:deployed
```

Wait for Vercel **Ready**. Then, in the prod SQL Editor (top-left must read `tapwipe-crm-prod`): `select max(version) from supabase_migrations.schema_migrations;` gives `<migration>`, and `select count(*) from agent_delegates;` gives 0. Sign in on prod as admin and as a rep; their pages look as before. Then cut the next prompt's branch from `master`.

**Rollback, per prompt**

| Prompt | First move | If the schema itself is wrong |
| --- | --- | --- |
| 1 | Nothing to switch off on prod (no rows). App: `git revert` the merge, push `master`. | Copy `scripts/partner-login-rollback-1.sql` into a new forward migration (`npx supabase migration new partner_login_rollback_1`) and ship it through this same path. It refuses while a live delegation exists. |
| 2 | **Remove partner access** on any live row (instant). App: revert the merge. | Forward migration from `scripts/partner-login-rollback-2.sql`: restores the 40 policies, 7 definers, `move_lead_to_lost`, both audit triggers, and drops `created_by`. The old app needs no `created_by`. |
| 3 | Remove partner access. Redeploy `export-residuals` from the previous `master` (`git checkout <prev> -- supabase/functions/export-residuals`, deploy, restore). | Forward migration from `scripts/partner-login-rollback-3.sql`. Payouts are untouched either way: no payout function changed. |
| 4 | Remove partner access on every live row. Revert the merge: the old app is safe against the new schema; a partner would only see failing inserts. | None: Prompt 4 has no migration. |

Every rollback file is tested hermetically in its own prompt (it restores the exact text of `migrationsBefore`). Roll back in reverse order (4, 3, 2, 1) if more than one is needed.

## 7. Biggest remaining risk

A definer function or an app path that treats a `null` acting id as "no restriction", or falls back to `auth.uid()`. For example, a `coalesce(acting_agent_id(), auth.uid())`, or an `if owner <> acting then raise` that silently passes when `acting` is null. Either one gives a partner whose principal was deactivated their own book, or makes a refusal into a pass. The plan contains it in four ways: the policy and function guard tests (Prompts 2 and 3), the explicit "null is a refusal" rule in every prompt, the deactivated-principal column in every matrix, and the deactivation e2e spec. The second risk is a missed insert site in the app, which fails loudly (the new `with check`) and never writes to the wrong book.

## 8. Security pass (read-only, local stack, before the first real partner)

Run against the local stack at `master` after Prompt 4 (`npx supabase db reset`, `stop`/`start`, `functions serve`, `npm run dev`), for example with Strix pointed at `http://127.0.0.1:3000` and `http://127.0.0.1:54321`. **Never against dev or prod.** Everything here only reads, or attempts a write that must be refused; anything that succeeds where this says "refused" is a finding.

**Personas** (seed them with `scripts/seed-local-users.mjs` or the e2e seed): **P** = partner of **R**; **R** = rep (principal); **A** = admin; **U** = unrelated rep with their own merchants, leads, pre-apps, tickets, quotes and ledger rows. Get each one's JWT by signing in with the publishable key.

**As P, through PostgREST (`/rest/v1/…`) and RPC (`/rest/v1/rpc/…`):**

- [ ] SELECT on each of the 15 owner tables returns exactly R's rows, never U's (compare ids with R's own query).
- [ ] Filters that try to reach U (`?agent_id=eq.<U>`, `?id=eq.<U's row>`) return `[]`.
- [ ] INSERT a lead with `agent_id` = U, and with `agent_id` = P: both refused. INSERT with `agent_id` = R: allowed.
- [ ] UPDATE or DELETE any of U's rows: 0 rows affected. PATCH a row of R's setting `agent_id` = U: refused.
- [ ] `profiles`: P reads only P's own row. Reading R's row (`?id=eq.<R>`) returns `[]`. PATCH P's own `role`, `split_rate_pct`, `agent_number`, `is_active`: refused.
- [ ] `agent_delegates`: SELECT `[]`; INSERT/UPDATE/DELETE: permission denied.
- [ ] RPC `add_agent_delegate`, `revoke_agent_delegate`, `set_user_role` (on P or R), `set_agent_number`, `set_rep_split`, `set_merchant_split`, `move_merchants`, `set_merchant_override`, `commit_residual_import_v3`, `close_payout_period`, `post_payout_adjustment`: each refused.
- [ ] `my_acting_context()`: only `acting_agent_id`, `is_delegate` and `principal { id, full_name, agent_number, is_active }`. No territory, manager, legal name, split or email anywhere in the body.
- [ ] `check_duplicates` with U's DBA, phone and MID: a warning with U's fields redacted (absent), never U's name or owner.
- [ ] `accounts_in_city` for U's city: only the redacted shape; the 31st call in an hour is refused.
- [ ] `my_share_partners`, `my_override_recipients`: only R's side, nothing about U.
- [ ] `notes` INSERT with `created_by` = R or U: stored as P. UPDATE `created_by`: refused.
- [ ] `*_secrets` tables directly: permission denied for all four.
- [ ] `audit_log`: SELECT only what an agent sees today; INSERT refused.

**As P, Edge Functions (`/functions/v1/…`):**

- [ ] `read-pre-app-secrets` on R's pre-app: last four only. On U's: 404. With `reveal`: 403.
- [ ] `submit-pre-app-secrets` on U's draft: 404. On R's submitted pre-app: refused (children frozen once submitted).
- [ ] `export-residuals`: only R's rows, R's name; no U rows.
- [ ] The 11 admin-only functions (`create-user`, `deactivate-user`, `admin-reset-password`, `admin-change-email`, `stage-user-import`, `provision-user-batch`, `residual-import-file-url`, `parse-residual-import`, `export-report`, `export-merchants`, `stage-merchant-import`): the same status a rep gets. `deactivate-user` on R or U: refused.
- [ ] A forged or expired JWT: 401 everywhere. A JWT whose `sub` is R's id but signed with a wrong key: 401.

**State changes (A performs them; P re-runs the reads above):**

- [ ] A deactivates R: every P read of the 15 tables returns `[]`, every P write is refused, `export-residuals` is empty, `read-pre-app-secrets` gives 404. Reactivate R: back.
- [ ] A revokes the delegation: the same as deactivated. P does not get a book of their own.
- [ ] A tries `set_user_role` to make P admin, and to make R admin while P is live: both refused.
- [ ] A tries `add_agent_delegate` with P as principal of someone (a chain), or with A as either side: refused.

**As R, U and A (equivalence, by spot check):**

- [ ] R sees exactly what R saw before the build (row counts per table match a snapshot taken on `master` before Prompt 2).
- [ ] U sees nothing of R's or P's.
- [ ] A's Reports 1 and 2 match the pre-build figures to the cent.

**Headers and pages:**

- [ ] As P, every `/admin/*` route and the print routes for U's quotes: 404, never 403.
- [ ] The anti-framing and hygiene headers are present on the partner's pages, as on every route.

Any unticked box blocks step 4 of §5 until it is fixed and re-run.
