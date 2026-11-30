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
| Targeted e2e at desktop and phone, `npm test`, build, tsc, lint | next | |

The areas were applied by parallel agents, one per area, and committed one by one. Each commit is one area's files and the specs that asserted its copy.

## Part B — status

Not started.

## End of session

One full e2e run, `npm test`, `npm run test:live` (after `db reset`), build, tsc and lint; then the test counts in CLAUDE.md.
