# Partner login: progress and resume file

The partner login (`docs/design/partner-login.md`, the memo) is built in four
prompts, each shipping on its own and dark (`docs/design/partner-login-build-prompts.md`,
the build plan). One branch per prompt, cut from `master` after the previous one
merged. Nothing here is pushed, linked or deployed by the build; migrations are
applied to the local stack only. Dev and prod are the owner's, per the build
plan's §6.

| Step | Branch | Cut from | State |
| --- | --- | --- | --- |
| 1 — delegation table, helper, admin add/remove | `partner-login-1-delegates` | `master` at `645a488` | built, not merged |
| 2 — core policies, functions, authorship, audit | — | — | not started |
| 3 — payouts, residuals, dashboards, search, exports | — | — | not started |
| 4 — the app, e2e, teardown audit, docs | — | — | not started |

## Migrations, in push order

1. `20261217163453_partner_login_delegates.sql` (step 1): `agent_delegates`,
   `acting_agent_id()`, `my_acting_context()`, `add_agent_delegate(uuid, uuid, text)`,
   `revoke_agent_delegate(bigint, text)`, and the partner guard in five admin
   RPCs (`set_user_role`, `set_agent_number`, `move_merchants`,
   `set_merchant_override`, `set_merchant_rep_share`). Rollback:
   `scripts/partner-login-rollback-1.sql` (refuses while a live row exists).

No Edge Function changes in step 1.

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

## Next

- Owner: the dev deploy and Preview checks in the build plan's "Owner checks
  after Prompt 1", then merge and ship to prod per §6 (prod `agent_delegates`
  count must stay 0).
- Step 2 (`partner-login-2-policies`), from `master` after step 1 merges: the
  40 owner policies through `acting_agent_id()`, `created_by` on notes and
  tasks (FKs 28 -> 30, the four teardown lists again), the `delegate_*` audit
  labels, the pre-app secrets live tests, and the CLAUDE.md security-rule line.
