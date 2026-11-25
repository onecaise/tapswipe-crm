# Merchants and dashboard build: progress

Resume file for the build of `docs/design/merchants-and-dashboard.md`'s last three pieces (started
25 Nov 2026). Updated after every commit. Decisions the design left open:
`docs/claude/merchants-build-decisions.md`.

Nothing here has been pushed, deployed or applied to dev or prod. Owen does every hosted step.

| Part | Branch | Cut from | Status |
| --- | --- | --- | --- |
| A — bulk actions + Excel export (phases 1b, 1c) | `merchants-1b` | `master` (`786e13b`) | **done** |
| B — merchant page tabs + Admin menu (2a–2d) | `merchant-page` | tip of `merchants-1b` | not started |
| C — dashboard lead board (3a, 3b) | `dashboard-board` | tip of `merchant-page` | not started |

## Migrations, in push order

| Part | File | Concern |
| --- | --- | --- |
| A | `20261125120000_merchant_list_export_columns.sql` | `merchant_list` gains street, ZIP, company rate, agent code (still `security_invoker`) |
| A | `20261125130000_set_merchants_status.sql` | `set_merchants_status()` |
| A | `20261125140000_move_merchants.sql` | `move_merchants()` |
| A | `20261125150000_set_merchants_processor.sql` | `set_merchants_processor()` |

## Part A — done

Commits on `merchants-1b` (oldest first): DB functions + view columns; `export-merchants`; selection,
bulk bar and dialog; the 1a spec's MID helper by header (its own commit); the bulk e2e spec; this file.

Edge Function to deploy: `export-merchants` (new; `[functions.export-merchants]`, `verify_jwt = false`).

Final runs on the branch tip (25 Nov 2026): `npm test` 3232 passed (136 files); `npm run test:live`
391 passed, 0 skipped (28 files); e2e `merchants-bulk.spec.ts` 9 + `merchants-list.spec.ts` 13 passed
(+6 setup each run); `npm run build`, `npx tsc --noEmit`, `npm run lint` clean.

Not run: the full e2e suite (targeted specs only, per e2e-run hygiene).

## Part B — next

Branch `merchant-page` from the tip of `merchants-1b`. Plan: tabs under a `(tabs)` route group in
`app/(app)/merchants/[id]/` so `edit/` and `print/` stay outside the tab layout; `loadShareCard()`
moved verbatim to `lib/merchant-detail-data.ts`; Admin menu using `MerchantBulkDialog` with one id;
Residuals and Activity tabs; 2d column grants on `merchants` (+ form stops sending owner/processor
on edit; owner moves to the Admin menu).
