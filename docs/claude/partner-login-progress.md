# Partner login: progress and resume file

The partner login (`docs/design/partner-login.md`, the memo) is built in four
prompts, each shipping on its own and dark (`docs/design/partner-login-build-prompts.md`,
the build plan). One branch per prompt, cut from `master` after the previous one
merged. Nothing here is pushed, linked or deployed by the build; migrations are
applied to the local stack only. Dev and prod are the owner's, per the build
plan's §6.

| Step | Branch | Cut from | State |
| --- | --- | --- | --- |
| 1 — delegation table, helper, admin add/remove | `partner-login-1-delegates` | `master` at `645a488` | merged |
| 2 — core policies, functions, authorship, audit | `partner-login-2-core` | `master` at `47ab35d` | built, not merged |
| 3 — payouts, residuals, dashboards, search, exports | — | — | not started |
| 4 — the app, e2e, teardown audit, docs | — | — | not started |

## Migrations, in push order

1. `20261217163453_partner_login_delegates.sql` (step 1): `agent_delegates`,
   `acting_agent_id()`, `my_acting_context()`, `add_agent_delegate(uuid, uuid, text)`,
   `revoke_agent_delegate(bigint, text)`, and the partner guard in five admin
   RPCs (`set_user_role`, `set_agent_number`, `move_merchants`,
   `set_merchant_override`, `set_merchant_rep_share`). Rollback:
   `scripts/partner-login-rollback-1.sql` (refuses while a live row exists).

2. `20261218150714_partner_login_core.sql` (step 2): `acting_agent_id()` replaced
   (fast path), the 40 owner policies, `notes`/`tasks.created_by` + backfill +
   `set_created_by()`, the seven owner-comparing definers, `move_lead_to_lost`,
   the `delegate_*` audit labels. Rollback: `scripts/partner-login-rollback-2.sql`
   (revoke every partner first; restores the step-1 helper too).

No Edge Function changes in step 1 or step 2.

## Step 1 — done

- Schema doc, migration and rollback; no policy reads `agent_delegates` or
  `acting_agent_id()` yet, so with no rows behaviour equals today and with a row
  the partner sees an empty CRM.
- `agent_delegates`: RLS on, one admin-only SELECT policy; `authenticated`
  SELECT only, `service_role` SELECT + DELETE (teardown), nothing to `anon`;
  rows are written only by the two definer RPCs, both `is_admin()` first and
  audited (`add_agent_delegate`, `revoke_agent_delegate`) with no exception
  handler. One live row per partner (partial unique index); history kept.
- `profiles` FKs 26 -> 28 (`agent_delegates.delegate_id`, `.principal_id`, both
  NO ACTION). The four teardown lists delete `agent_delegates` rows by either
  column first: `scripts/seed-local-users.mjs`, `seed-dev-local.mjs`,
  `tests/live/helpers/stack.ts` (`clearAgentDelegates()`, in `teardownFixtures`
  and `deleteUserCompletely`), `e2e/fixtures/seed.ts` (`clearImportedUsers`).
- `scripts/reset-business-data.sql` keeps `agent_delegates` (and skips a kept
  table that does not exist yet, so it still runs on a project behind the repo).
- Manage Users behind the server-only `PARTNER_LOGIN_UI=1`
  (`app/(app)/admin/users/page.tsx` reads it and the live rows;
  `lib/partner-logins.ts`, `components/partner-login-dialogs.tsx`; the details
  panel and ⋯ menu). Playwright turns it on for its server; `.env.example`
  documents it.
- Tests: `tests/rls/partner-login-delegates.test.ts`,
  `tests/rls/partner-login-rollback.test.ts`, a refusal test per guard in its
  own file, grants / grants-inventory / FK counts / reset script,
  `tests/unit/partner-logins.test.ts`, `tests/live/partner-login-teardown.test.ts`,
  `e2e/partner-login-admin.spec.ts` (flag on: add, tag, remove; flag off with
  `PARTNER_LOGIN_UI=0`: nothing rendered).

Verified 17 Dec 2026 (local only): `npm test` 3483 / 155 files (was 3377 / 150);
`tsc`, lint, build clean; after `db reset` + stop/start + `functions serve`,
`npm run test:live` 429 (was 416); e2e `partner-login-admin` + `manage-users` +
`manage-users-layout` 28 passed, 1 skipped (the flag-off half), and with
`PARTNER_LOGIN_UI=0` the flag-off test passes. Reverting the `add_agent_delegate`
call makes the spec fail (no partner listed), so it is not vacuous.

Choices made against the memo (step 1):

- `my_acting_context()` omits `principal` for an inactive caller too, not only
  for a caller with no live delegation.
- The audit `detail` names both people and carries the reason.
- `move_merchants` refuses a partner login as the target with one PT409 for the
  whole call (preview and apply), not a per-row refusal: no row could ever pass.
- `scripts/reset-business-data.sql` gained the "absent kept table is skipped"
  rule (all but `profiles`), because prod runs it before this migration lands.

## Step 2 — done

- Every owner comparison in a policy is `agent_id = (select acting_agent_id())`:
  40 policies on 15 tables, same names (the owner check's
  `select count(*) from pg_policies … like '%acting_agent_id%'` gives 40).
  `auth.uid()` is left in exactly four policies: `profiles` "read own profile
  or admin reads all", `bug_reports` "select own or admin" and "insert own",
  `support_ticket_replies` "insert via parent ticket" (`author_id`).
- Definers switched: `check_duplicates`, `submit_pre_app`, `reopen_pre_app`,
  `pre_app_missing_fields`, `pre_app_secrets_presence`, `delete_draft_pre_app`,
  `delete_lost_lead` (null acting refuses; actor stays `auth.uid()`).
  `move_lead_to_lost` (invoker) writes its note into the lead's book with
  `created_by = auth.uid()`: the only `auth.uid()`-as-owner write found; no
  column default used `auth.uid()`.
- `notes.created_by`, `tasks.created_by`: not null, FK NO ACTION (profiles FKs
  28 -> 30), forced by `set_created_by()` (client: `auth.uid()`; no JWT user:
  `coalesce(auth.uid(), new.agent_id)`), no client UPDATE (tasks' UPDATE is now
  column-level, eight columns). Backfill: the `cross_agent_insert` actor, else
  `agent_id`; on the perf-seeded local stack that was notes 0 / 6001, tasks
  0 / 306 (no admin-written rows existed there); dev and prod will print their
  own counts as a NOTICE.
- Audit: partner work is `delegate_insert|update|delete` with the partner as
  actor, in both trigger functions; still no exception handler.
- The four teardown lists delete notes and tasks by `created_by` (and
  `agent_id`) before the profile; `stack.ts` through `clearNotesAndTasks()`.
- Tests: `partner-login-matrix` (7 personas × 16 tables × 8 ops; run against the
  schema before this migration it failed 28 cells), `-functions`, `-audit`,
  `-guard` (three scratch migrations, each of which turned it red: one policy
  back to `auth.uid()`, a `coalesce(acting_agent_id(), auth.uid())` function, a
  policy reading `agent_delegates`), `-equivalence` (restoring step 1's helper
  turned it red), `-rollback-2`; live `partner-login-secrets` and
  `partner-login-teardown` (partner-authored note, service-role insert).

Verified 18 Dec 2026 (local only): `npm test` 3641 / 161 files (was 3483 / 155);
`tsc`, lint, build clean; after `db reset` + stop/start + `functions serve`,
`npm run test:live` 438 / 35 files (was 429); e2e `lead-timeline`,
`pre-app-wizard`, `delete-drafts-lost`, `lead-board`, `followups` 54 passed.

Performance (addition A), local stack, 3,000 merchants / 3,000 leads / 6,000
notes / 9,208 ledger rows, `EXPLAIN (ANALYZE, TIMING OFF)` as `authenticated`,
median of 21, ms before -> after:

| persona | query | before | after | change |
| --- | --- | ---: | ---: | ---: |
| rep | merchant list page (25) | 47.4 | 48.3 | +2.0% |
| rep | merchant list count | 45.1 | 46.0 | +1.9% |
| rep | `dashboard_counts()` | 96.6 | 89.0 | -7.9% |
| rep | `search_crm` | 109.4 | 100.2 | -8.5% |
| rep | payout rows, one month | 46.4 | 42.5 | -8.5% |
| rep | notes index | 101.2 | 80.0 | -20.9% |
| admin | merchant list page (25) | 46.2 | 44.3 | -4.1% |
| admin | merchant list count | 40.9 | 40.9 | 0.0% |
| admin | `dashboard_counts()` | 90.4 | 84.0 | -7.1% |
| admin | `search_crm` | 127.3 | 134.8 | +5.9% |
| admin | payout rows, one month | 48.0 | 48.1 | +0.1% |
| admin | notes index | 84.6 | 81.8 | -3.2% |

The plans show `InitPlan 1 … loops=1`: the helper runs once per statement.

Choices made against the memo / prompt (step 2):

- `acting_agent_id()` returns `auth.uid()` for any caller with no live
  delegation, active or not (step 1 returned null for an inactive one). Every
  policy still ANDs `is_active_agent()`, so access is unchanged; it keeps a
  deactivated rep's "account is deactivated" answer from the pre-app functions
  (the equivalence test). `tests/rls/partner-login-delegates.test.ts` changed.
- A REVOKED partner is an ordinary rep with an empty book: it may create rows
  in its own (empty) book, as step 1 designed, rather than every write refused.
- The admin's Lost note is now in the rep's book (visible to the rep), with the
  admin as `created_by`.
- The backfill disables the two notes/tasks audit triggers for its own UPDATE.
- The schema doc's step-1 block had a single `$` for `$$` in four places; fixed.

## Next

- Owner: the dev deploy and Preview checks in the build plan's "Owner checks
  after Prompt 1", then merge and ship to prod per §6 (prod `agent_delegates`
  count must stay 0).
- Owner: "Owner checks after Prompt 2" in the build plan (dev deploy, the
  40-policy count, Preview as a rep and as Partner Test, deactivate the rep,
  then prod with `agent_delegates` at 0), then merge.
- Step 3, from `master` after step 2 merges: payouts, residuals, dashboards,
  search and exports (`my_share_partners`, `my_override_recipients`, the
  `export-*` functions).
