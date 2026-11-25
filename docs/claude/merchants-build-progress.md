# Merchants and dashboard build: progress

Resume file for the build of `docs/design/merchants-and-dashboard.md`'s last three pieces (started
25 Nov 2026). Updated after every commit. Decisions the design left open:
`docs/claude/merchants-build-decisions.md`.

Nothing here has been pushed, deployed or applied to dev or prod. Owen does every hosted step.

| Part | Branch | Cut from | Status |
| --- | --- | --- | --- |
| A — bulk actions + Excel export (phases 1b, 1c) | `merchants-1b` | `master` (`786e13b`) | **done** |
| B — merchant page tabs + Admin menu (2a–2d) | `merchant-page` | tip of `merchants-1b` (`400e446`) | **done** |
| C — dashboard lead board (3a, 3b) | `dashboard-board` | tip of `merchant-page` | not started |

## Migrations, in push order

| Part | File | Concern |
| --- | --- | --- |
| A | `20261125120000_merchant_list_export_columns.sql` | `merchant_list` gains street, ZIP, company rate, agent code (still `security_invoker`) |
| A | `20261125130000_set_merchants_status.sql` | `set_merchants_status()` |
| A | `20261125140000_move_merchants.sql` | `move_merchants()` |
| A | `20261125150000_set_merchants_processor.sql` | `set_merchants_processor()` |
| B | `20261125160000_merchants_column_update_grants.sql` | `merchants`: UPDATE on the form's columns only; owner and processor through the functions |

## Part A — done

Commits on `merchants-1b` (oldest first): DB functions + view columns; `export-merchants`; selection,
bulk bar and dialog; the 1a spec's MID helper by header (its own commit); the bulk e2e spec; this file.

Edge Function to deploy: `export-merchants` (new; `[functions.export-merchants]`, `verify_jwt = false`).

Final runs on the branch tip (25 Nov 2026): `npm test` 3232 passed (136 files); `npm run test:live`
391 passed, 0 skipped (28 files); e2e `merchants-bulk.spec.ts` 9 + `merchants-list.spec.ts` 13 passed
(+6 setup each run); `npm run build`, `npx tsc --noEmit`, `npm run lint` clean.

Not run: the full e2e suite (targeted specs only, per e2e-run hygiene).

## Part B — done

Commits on `merchant-page` (oldest first): tabs, layout, Admin menu, Residuals and Activity (2a-2c);
column grants + form + the tests that used the removed client path (2d); e2e moves + the new
`merchant-tabs.spec.ts`; the set-override-funding live test's audit count (its own commit, a
pre-existing fragility); this file.

No Edge Function. Migration: `20261125160000` (after Part A's four).

Final runs on the branch tip: `npm test` 3240 passed (137 files); `npm run test:live` 390 + 1 failed
before the fix, then the fixed file 4/4 (the failure was leftover e2e audit rows, see that commit);
e2e `merchant-tabs` 11, `merchant-override/shares/split/owner/location` 43 (with setup), plus
`payouts-shares` and `business-documents` green; build, tsc, lint clean.

## Part C — next

Branch `dashboard-board` from the tip of `merchant-page`. Migrations: `lead_board_counts()` (invoker)
then `move_lead_to_lost()` (invoker). Board with `@dnd-kit/core`, 20 cards per column, phone one
stage at a time with Move to..., the filter bar removed and the five figures as a compact strip.
