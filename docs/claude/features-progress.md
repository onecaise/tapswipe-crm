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

Next: Part B.
