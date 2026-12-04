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

Next: Part C.
