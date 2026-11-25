# Merchants and dashboard build: progress

Resume file for the build of `docs/design/merchants-and-dashboard.md`'s last three pieces (started
25 Nov 2026). Updated after every commit. Decisions the design left open:
`docs/claude/merchants-build-decisions.md`.

Nothing here has been pushed, deployed or applied to dev or prod. Owen does every hosted step.

| Part | Branch | Cut from | Status |
| --- | --- | --- | --- |
| A — bulk actions + Excel export (phases 1b, 1c) | `merchants-1b` | `master` (`786e13b`) | in progress |
| B — merchant page tabs + Admin menu (2a–2d) | `merchant-page` | tip of `merchants-1b` | not started |
| C — dashboard lead board (3a, 3b) | `dashboard-board` | tip of `merchant-page` | not started |

## Migrations, in push order

| Part | File | Concern |
| --- | --- | --- |
| A | `20261125120000_merchant_list_export_columns.sql` | `merchant_list` gains street, ZIP, company rate, agent code (still `security_invoker`) |
| A | `20261125130000_set_merchants_status.sql` | `set_merchants_status()` |
| A | `20261125140000_move_merchants.sql` | `move_merchants()` |
| A | `20261125150000_set_merchants_processor.sql` | `set_merchants_processor()` |

## Part A

Last commit: see `git log merchants-1b`.

Done:
- Schema doc and the four migrations; `tests/rls/merchant-bulk.test.ts` (30 tests, green; mutation:
  removing `move_merchants`' admin guard turns the rep test red); grants test anon list; grants
  inventory.

Next:
- `export-merchants` Edge Function (+ `_shared/sheet-cells.ts`, `_shared/merchant-sheet.ts`), unit
  and live tests.
- UI: selection, bulk bar, status confirm, export, move/processor preview dialog.
- Live test for `move_merchants` through PostgREST; e2e `merchants-bulk.spec.ts` (desktop + phone).
