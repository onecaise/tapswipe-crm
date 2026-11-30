# UI cleanup — resume file

Two parts, built in one session on 30 Nov 2026. This is presentation only: no migrations, no new dependencies, and no change to any query result, calculation, ledger line, export file, RLS or grant. Nothing is pushed. The brief's hard rules: work in this local folder only, never touch dev or prod, no PR.

- **Part A** (branch `ui-text-cleanup`, from master at `815e57b`): remove low-value grey text across the app. The inventory with every verdict is `docs/claude/ui-text-audit.md`; the judgement calls are in `docs/claude/ui-cleanup-decisions.md`.
- **Part B** (branch `payouts-month-redesign`, cut from A's tip): redesign `app/(app)/payouts/[period]`. The design is `docs/design/payouts-month-page.md`.

## How to resume

Read this file, then the decisions file, then `git log --oneline master..HEAD`. Each area of Part A is one commit that applies the audit's rows for that area and updates any test that asserted on removed copy, keeping what the test proves.

## Part A — status

| Step | State | Commit |
| --- | --- | --- |
| Audit written (`ui-text-audit.md`) | done | `071493c` |
| Shared components and visual weight | done | `9fb4643` |
| Operations: pre-apps, tickets, notes, tasks, documents | done | `889fa52` |
| Payouts (not the month page) | done | `edea250` |
| Admin: users, bug reports, products, reports | done | `d75032c` |
| Sales: dashboard, leads, ghost sheets, merchants, marketing, proposals | done | (this commit) |
| Auth pages (audit: nothing to change) | nothing to commit | — |
| Desktop and phone sweep spec (`e2e/ui-cleanup.spec.ts`) | done | `4e00bd9` |
| Verification | done | — |

Verification on `4e00bd9`:

- `npx tsc --noEmit` and `npm run lint`: clean.
- `npm test`: 140 files, 3270 passed.
- Every e2e spec (474 tests, the new sweep included): 473 passed, 1 failed. The failure was `manage-users-layout.spec.ts:104` at 1024. The table was exactly as wide as its card (958 = 958), so nothing scrolled; that is the known data-width flake, which fails on master too. Run alone it passed, 10/10.
- The sweep spec was proved by restoring the marketing subtitle, which fails it.

The areas were applied by parallel agents, one per area, and committed one by one. Each commit is one area's files and the specs that asserted its copy.

## Part B — status

Branch `payouts-month-redesign`, cut from `ui-text-cleanup` at `8290b54`.

| Step | State |
| --- | --- |
| Heavy fixture (`createHeavyFixture` in `e2e/fixtures/seed.ts`) and master's baseline (`e2e/fixtures/payouts-month-baseline.json`, captured on `815e57b`) | done |
| Redesign: `components/payout-month-ledger.tsx` (client shell), `payout-overrides.tsx` (two groups, tags), the page, `overrideLineTags()` | done |
| Acceptance spec `e2e/payouts-month-page.spec.ts` (19 tests, proved by a one-cent mutation) and the existing payout specs updated | done |
| Screenshots in `C:\Users\owen\tapswipe-ui-cleanup-screenshots\` | done |
| End-of-session verification | done |

## End-of-session verification (on `ace1d92`)

- `npm test`: 140 files, 3274 passed (3270 plus the four `overrideLineTags` tests).
- `npx supabase db reset`, then `npm run test:live`: 29 files, 396 passed.
- One full `npm run test:e2e`: 487 tests, 485 passed, 2 failed.
  - `manage-users-layout.spec.ts:104` at 1024: the table was exactly as wide as its card (958). This is the known flake; it passes alone.
  - `qa/auth-confirm-redirect.spec.ts:124`: the reset email linked to `/auth/v1/verify`. After the `db reset`, local Auth had restarted on its default template. Neither branch touches `supabase/` or the auth pages. After `supabase stop` / `supabase start` it passed alone, 16/16.
- `npm run build`, `npx tsc --noEmit`, `npm run lint`: clean.
- CLAUDE.md test counts updated. Nothing pushed.

## End of session

Done: see "End-of-session verification" above.
