# Features build (Dec 2026): progress and resume file

The three-part request of 4 Dec 2026. Each part is its own branch, cut from the
previous part's tip. Nothing is pushed, linked or deployed; migrations are applied
to the local stack only. Decisions and open questions: `features-decisions.md`.

| Part | Branch | Cut from |
| --- | --- | --- |
| A — admins who also own accounts + user search | `admin-as-agent` | `master` at `53df4bc` |
| B — delete draft pre-apps and lost leads | `delete-drafts-lost` | `admin-as-agent` |
| C — KPI dashboard + restyled pipeline | `dashboard-kpis` | `delete-drafts-lost` |

## Part A — `admin-as-agent`

Migrations, in push order (all **local only**, not on dev or prod):

1. `20261204120000_search_crm_owner_filter.sql` — `search_crm(text, int, uuid)`, drop + create.
2. `20261204121000_search_users.sql` — `search_users(text, int)`.
3. `20261204122000_agent_payout_summary.sql` — `agent_payout_summary(uuid)`.

No Edge Function changes.

Done:
- Schema doc, three migrations, grants inventory and the anon list in `tests/rls/grants.test.ts`.
- `lib/account-scope.ts` (pure), `lib/account-scope-server.ts`, `lib/account-scope-actions.ts`
  (the cookie's Server Action), `components/account-scope-switch.tsx`,
  `components/account-scope-notice.tsx`; wired into the top bar, dashboard, lead board,
  merchants, leads and payouts pages; the Users group in `components/global-search.tsx`;
  the report at `app/(app)/payouts/agents/[agentId]/page.tsx`.
- Tests: `tests/rls/admin-as-agent.test.ts` (15), `tests/unit/account-scope.test.ts` (8),
  `tests/live/admin-as-agent.test.ts` (7), `e2e/admin-as-agent.spec.ts` (14, desktop + phone + rep).
  Hermetic suite 3323 / 146 files after Part A.

## Part B — `delete-drafts-lost`

Migrations, in push order (all **local only**):

4. `20261204130000_leads_pre_apps_no_client_delete.sql` — revoke DELETE on `leads`, `pre_apps` from authenticated; drop the two admin delete policies.
5. `20261204131000_delete_draft_pre_app.sql` — `delete_draft_pre_app(int, boolean)`.
6. `20261204132000_delete_lost_lead.sql` — `delete_lost_lead(int, boolean)`.

No Edge Function (no current pre-app/lead uploads; legacy files refuse the delete).

Done:
- Schema doc, migrations, grants inventory, anon list; `lib/record-delete.ts`,
  `components/record-delete-button.tsx`, Delete on `/leads/[id]` and `/pre-apps/[id]`.
- Tests: `tests/rls/delete-drafts-lost.test.ts` (18), `tests/unit/record-delete.test.ts` (4),
  `tests/live/delete-drafts-lost.test.ts` (4), `e2e/delete-drafts-lost.spec.ts` (9, desktop + phone);
  nine existing RLS tests moved off the admin's direct delete.

## Part C — `dashboard-kpis`

Migrations, in push order (all **local only**):

7. `20261204140000_kpi_residual_months.sql` — `kpi_residual_months(uuid, text)`.
8. `20261204141000_kpi_pre_app_months.sql` — `kpi_pre_app_months(uuid, text)`.
9. `20261204142000_kpi_ticket_months.sql` — `kpi_ticket_months(uuid)`.

No Edge Function.

Done:
- `docs/claude/dashboard-feature-inventory.md` + `e2e/dashboard-inventory.spec.ts` (written and run green
  against the old dashboard first); `docs/design/dashboard-kpis.md`.
- `lib/dashboard-kpis.ts`, `components/dashboard-kpis.tsx`, `kpi-card.tsx`, `sparkline.tsx`,
  `dashboard-kpi-filters.tsx`, `pipeline-menu.tsx`; the board restyled (`lead-board.tsx`,
  `lead-board-client.tsx`, `lib/lead-board.ts`).
- Tests: `tests/rls/dashboard-kpis.test.ts` (8), `tests/unit/dashboard-kpis.test.ts` (14),
  three new cases in `tests/unit/lead-board.test.ts`, `tests/live/dashboard-kpis.test.ts` (2),
  `e2e/dashboard-kpis.spec.ts` (12), `e2e/dashboard-inventory.spec.ts` (12).

Final runs (4 Dec 2026, on `dashboard-kpis`): hermetic 3370 / 150 files; live (after `db reset`) 416, 0 skipped;
full e2e 519: 516 passed, 3 failed and re-run alone green (Manage Users 1024px flake; a local-stack 502 on
`/payouts` in `payouts-row-cap`; a real 559px sideways scroll on the dashboard, fixed in `1f4a086`);
`npm run build`, `tsc`, `lint` pass. CLAUDE.md counts updated.

## Follow-up (4 Dec 2026, on `dashboard-kpis`)

10. `20261204150000_ledger_baseline_month.sql` — `ledger_baseline_month()`, a guarded definer returning one date.
11. `20261204151000_kpi_new_live_baseline_and_at_risk_average.sql` — `kpi_residual_months` re-created.

KPIs above the pipeline (the board's mouse-drag spec scrolls first); New live skips the baseline month;
Revenue at risk averages the prior months that exist; My accounts on Pre-apps, Ghost sheets and Support
tickets; the delete dialog's proposal count checked in e2e. Runs: hermetic 3377 / 150; live 416, 0 skipped;
full e2e 524: 523 passed, 1 failed (Manage Users 1024px flake, green alone); build, tsc, lint pass.

Not done: nothing pushed, linked or deployed. To ship: push the eleven migrations above in order (dev, then
prod per `docs/claude/hosted-projects-and-deployment.md`); no Edge Function changes in any part.
