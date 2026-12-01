# The 1,000-row cap: sweep and fix (1 Dec 2026)

Branch `row-cap-fix`, from `perf-audit` at `87315f4`. Follows `docs/claude/perf-audit.md` §5.1.
**Nothing here touched a hosted project.** The one migration
(`20261201120000_payout_period_summary.sql`) was applied to the **local Docker stack only**, so
`test:live` and e2e could run; it is not on dev or prod.

## The problem

PostgREST answers at most `max_rows` rows per request: 1000 in `supabase/config.toml`, and the
hosted default is the same (Dashboard → Settings → API → Max rows). When it stops there it says
nothing: no error, no header unless a count was asked for. Every page that reads "all the rows" in
one request therefore shows the first thousand as if they were all of them. Nothing on screen looks
wrong.

## How it is fixed

- **Totals only → summed in the database.** `/payouts` needed one row per month and read every
  ledger line to get it. It now calls `payout_period_summary()`: **security invoker** (the caller's
  `rep_payout_rows` policy decides whose lines are summed, exactly as it decided whose lines were
  read), `stable`, `language sql`, no arguments, `search_path` pinned, `revoke … from public, anon`,
  `execute` for `authenticated, service_role`. It applies `payoutTotals()`'s rules in SQL
  (`tests/rls/payout-period-summary.test.ts` holds the two to each other). Listed in
  `docs/claude/grants-inventory.md` and `tests/rls/grants.test.ts`'s anon list.
- **Rows needed → read in pages.** `lib/fetch-all.ts`: `fetchAllPages(page)` calls
  `page(from, to)` with `.range()` in steps of `PAGE_SIZE` (1000) until a short page;
  `fetchAllByIds(ids, page)` does the same for `.in()` lookups, 200 ids per request so the URL stays
  small. Every paged query ends its order on a unique column (`id`) so no row repeats or drops
  between pages. A result under one page costs the one request it cost before.
- **The guard.** `tests/unit/row-cap-guard.test.ts` reads every `.ts`/`.tsx` file in `app/`, `lib/`
  and `components/` and fails on a read of a large table (or of a report function) that is not
  bounded (`.range`, `.limit`, `.single`, `.maybeSingle`, `head: true`), not inside
  `fetchAllPages(`/`fetchAllByIds(`, not a write, and not annotated `// row-cap: <reason>` on one of
  the four lines above it. The annotation is the review: it states why the read stays small. Proven
  by putting `lib/merchant-options.ts` back to its unpaged read: the guard named
  `lib/merchant-options.ts:20 from:merchants`.

## The sweep

Every `.from()` and set-returning `.rpc()` in `app/`, `lib/`, `components/` (234 call sites).
Writes, single-row reads, `head: true` counts and reads of small tables (`profiles`, `processors`,
`brands`, `products` (43 catalogue rows), `product_compatibility`, the `*_batches` tables,
`payout_period_closures`, `merchant_overrides`, `merchant_rep_shares`, `bug_reports`,
`marketing_materials`, `business_documents`) are left out below.

"Local" is the local stack before the perf seed (`npm test` fixtures and e2e leftovers). "Realistic"
is an estimate from what the docs record about production — **not verified against prod**; §"What
Owen must check" has the query that gives the real numbers. Prod facts the estimates rest on: 92
live overrides (`docs/claude/deploy-override-funding.md`), a merchant import of up to 2,000 rows
(`docs/claude/merchant-import.md`), one ledger line per merchant per processor-month plus one or
two per override.

### Wrong today, or wrong at realistic size — fixed

| # | Page / helper | Read | Table | Local | Realistic (prod) | Wrong when | Fix |
| --- | --- | --- | --- | ---: | --- | --- | --- |
| 1 | `/payouts` index | every ledger line, `order by period desc` | `rep_payout_rows` | 334 | merchants × months + ~100–180 override lines a month: **past 1,000 within a few months, likely already** | ledger > 1,000: oldest months dropped, the month at the cut under-counted | `payout_period_summary()` (new migration) |
| 2 | `/payouts/[period]` | one month's lines | `rep_payout_rows` | ≤ 510 | active merchants in the month + override lines | one month > 1,000 lines | `fetchAllPages`, order `mid, id` |
| 3 | `/payouts/[period]/summary/[agentId]` | one rep's month | `rep_payout_rows` | small | the largest book + its overrides | one rep's month > 1,000 | `fetchAllPages`, order `mid, id` |
| 4 | `/admin/reports`, Report 1 | `rep_payout_summary()` | (function) | 43 rows | reps × months in the range + subtotals | range > ~1,000 rep-months. **The grand total is the LAST row**, so it goes first | `fetchAllPages` over the RPC |
| 5 | `/admin/reports`, Report 2 | `merchant_processor_summary()` | (function) | 1,503 rows on the perf seed | merchants × months in the range: **one month of > ~1,000 merchants, or a few months of fewer** | as #4: total and later months dropped | `fetchAllPages` over the RPC |
| 6 | `/admin/reports`, override detail | override lines of the range | `rep_payout_rows` | 347 (perf) | ~100–180 a month | range of ~6–10 months | `fetchAllPages`, order `mid, id` |
| 7 | `/payouts/import/[batchId]` | one batch's staged rows; warned merchants `.in(ids)` | `rep_payout_import_rows`, `merchants` | 2 | one processor's file: its merchant count | a file > 1,000 rows: refusals past the cut hidden | `fetchAllPages`; `fetchAllByIds` |
| 8 | `/leads` | every lead the caller sees | `leads` | 5 | grows with every rep's pipeline | > 1,000 leads | `fetchAllPages` |
| 9 | `/support-tickets` | every ticket; merchant names `.in(ids)` | `support_tickets`, `merchants` | 3 | grows forever (closed tickets stay) | > 1,000 tickets | `fetchAllPages`; `fetchAllByIds` |
| 10 | `/pre-apps` | every pre-app | `pre_apps` | 4 | grows forever | > 1,000 | `fetchAllPages` |
| 11 | `/ghost-sheets` | every ghost sheet | `ghost_sheets` | 0 | grows forever | > 1,000 | `fetchAllPages` |
| 12 | `/proposals` (`loadProposalList`) | every quote version, then every current version's lines `.in(ids)` | `quotes`, `quote_line_items` | 5 / 8 | lines pass 1,000 at ~125 proposals of 8 lines | **totals silently low** once lines > 1,000; the `.in()` URL grows with every proposal | `fetchAllPages`; `fetchAllByIds` |
| 13 | ticket form's merchant dropdown (`lib/merchant-options.ts`) | every merchant | `merchants` | 243 | the whole book for an admin: up to the import's 2,000 and beyond | > 1,000 merchants: the rest are missing from the dropdown | `fetchAllPages` |
| 14 | `/admin/merchants/missing-location` | merchants with no city/state | `merchants` | small | imported merchants may lack a location (the import's exemption) | > 1,000 such merchants | `fetchAllPages` |

### Bounded — left as they are, each annotated `// row-cap:`

| Read | Why it stays small |
| --- | --- |
| `/merchants` list, "select all N" (`lib/merchants-data.ts`) | `merchant_list` view, `count: "exact"` and `.range()` to one page; select-all is `.range(0, limit - 1)` with limit ≤ 1,000 |
| lead board columns and Show more (`components/lead-board{,-client}.tsx`) | `.range()` to 20 cards |
| `/notes`, `/tasks` indexes (`lib/annotations-data.ts`) | `.limit(N + 1)` with "there is more" shown |
| notes/tasks panels, ticket replies, a proposal's versions and lines, a record's proposals | one record's rows |
| merchant Activity tab, lead timeline (`audit_log`) | one merchant's / lead's / pre-app's audit rows |
| merchant Residuals tab, share ledger (`lib/rep-shares.ts`) | one merchant's or one MID's lines: a few a month |
| `loadOverrideMonths` (`lib/overrides.ts`) | one merchant's overrides' credit lines: one per month and processor |
| `/admin/users/import/[batchId]` | a user import is at most 200 rows (`MAX_IMPORT_ROWS`) |
| `/admin/merchants/import/[batchId]` | already paged (up to 2,000 rows) |
| `payout_period_summary()` | one row per month |
| notifications, lead page marketing events | `.limit()` |
| `accounts_in_city`, `my_override_recipients`, `my_share_partners` | return one `jsonb` value, not rows (`accounts_in_city` caps itself at 100) |
| `search_crm` | `limit_input` |

### Outside the brief's directories — found, NOT fixed

- **`supabase/functions/export-report` reads `rep_payout_summary()` / `merchant_processor_summary()`
  in one request.** The Excel export of Report 2 therefore has the same fault as #5: past 1,000 rows
  it drops the later months and the grand total. The fix is the same three lines
  (`.range()` in a loop), but it is an Edge Function, outside `app/`/`lib/`/`components/`, and only
  takes effect when deployed (`functions deploy`, a hosted action). **Needs Owen's decision.**
- `export-residuals`, `parse-residual-import`, `stage-merchant-import` already page;
  `export-merchants` reads by id in chunks.
- `e2e/fixtures/seed.ts` reads ledger ids unpaged for its own cleanup; test-only, below the cap on
  its own data.

## Before and after, on a > 1,000-line fixture

The audit's own data (`node scripts/perf-seed-local.mjs`: 1,864 ledger lines, three months × three
processors committed through the real v3) plus one extra month of 1,100 import lines (2001-02),
2,964 lines in all. "Before" is the exact PostgREST request each page made before this branch,
signed in as the perf admin; "after" is the request it makes now; "truth" is `psql` as postgres.
Local stack, 1 Dec 2026. Script: kept out of the repo (scratch), same queries as the pages.

| Page | Figure | Truth | Before | After |
| --- | --- | ---: | ---: | ---: |
| `/payouts` (admin) | July 2026 total payout | $36,678.73 | **$26,960.87** | $36,678.73 |
| `/payouts` (admin) | June 2026 | $36,732.81 | **missing** | $36,732.81 |
| `/payouts` (admin) | December 2024 | $19,040.99 | **missing** | $19,040.99 |
| `/payouts` (admin) | February 2001 | $198,955.93 | **missing** | $198,955.93 |
| `/payouts` (admin) | months listed | 13 | **9** | 13 |
| `/payouts` (admin) | the other 9 months | — | right | right (all 13 equal to the cent) |
| `/payouts/2001-02` | lines / payout | 1,100 / $198,955.93 | **1,000 / $164,407.51** | 1,100 / $198,955.93 |
| `/payouts/{2026-06,07,08}` | lines | 510 each | 510 | 510 (under the cap: unchanged) |
| `/admin/reports` Report 2, Dec 2024–Dec 2026 | rows / grand total | 1,503 / residual $326,949.68 | **1,000 / no total row** | 1,503 / $326,949.68 |
| `/admin/reports` Report 1, same range | rows / total | 43 | 43 (under the cap) | 43 |
| `/admin/reports` override detail | lines | 347 | 347 (under) | 347 |
| `/leads`, `/support-tickets`, ticket dropdown | rows | 305 / 253 / 693 | same (under the cap) | same |

With the 1,864-line perf seed alone the index showed July at **$27,491.93** (the audit's figure); with
the extra month it showed $26,960.87 — the cut landed elsewhere inside July because the old read's
order inside a month was not total. A page past the cap is not even wrong the same way twice.

The pages under the cap here (leads, tickets, pre-apps, ghost sheets, proposals, the dropdown,
missing-location, the import review, the statement) show the same figures before and after; their
paging is proven by `tests/unit/fetch-all.test.ts` and, over real PostgREST, by
`tests/live/payout-period-summary.test.ts` ("fetchAllPages reads every line, each once").

## Tests

- `tests/rls/payout-period-summary.test.ts` (PGlite, 6): the catalog (invoker, `stable`,
  search_path, no anon/PUBLIC EXECUTE; anon refused); a 1,100+-line ledger with a month holding only
  an adjustment and a real v3 override month: every month listed, each `rep_payout` equal to
  `sum(rep_payout)` to the cent, for the admin and per rep; the figures equal `payoutTotals()` over
  the same lines. Revert experiment: summing only non-override lines failed the rep case.
- `tests/live/payout-period-summary.test.ts` (local stack, 7): a processor-month of 1,100 merchants
  committed through v3. The cap is real (an unpaged read answers exactly 1,000, no error); the
  function's months equal psql's sums for admin and reps; anon refused; Report 2 unpaged has 1,000
  rows and no total, paged it has all 1,100 merchants and a total equal to the month's residual;
  Report 1 paged ends on its total.
- `e2e/payouts-row-cap.spec.ts` (3): 1,100 lines in 2001-02 and two in 2001-01, rendered: every
  month on `/payouts` for the admin and for a rep equals psql's sum, 2001-01 included; the 2001-02
  page shows 1,100 merchants and the full payout.
- `tests/unit/fetch-all.test.ts`, `tests/unit/row-cap-guard.test.ts`, and the `toPeriodSummaries`
  cases in `tests/unit/payouts.test.ts` (which replace `summarizeByPeriod`'s, now removed).

## What Owen must check on prod

1. **The real row counts** (SQL Editor, read-only):
   ```sql
   select 'rep_payout_rows' t, count(*) from rep_payout_rows
   union all select 'max lines in one month', max(n) from (select count(*) n from rep_payout_rows group by period) m
   union all select 'merchants', count(*) from merchants
   union all select 'leads', count(*) from leads
   union all select 'support_tickets', count(*) from support_tickets
   union all select 'quote_line_items', count(*) from quote_line_items
   union all select 'merchants missing location', count(*) from merchants where city is null or state is null;
   ```
   If `rep_payout_rows` is over 1,000, **today's `/payouts` index on prod is already wrong**
   (months missing or low), and so is any Report 2 selection over 1,000 rows and its Excel export.
2. **Max rows** (Dashboard → Settings → API) is **1000 or more** on both projects. `PAGE_SIZE` is
   1000; a lower setting would make every page "short" and the loop stop after the first.
3. **Before the deploy:** the migration is new and not on dev or prod. It must reach a project
   **before** the code that calls it, or `/payouts` errors (`Could not load payouts`). Dry-run first
   (`scripts/push-prod-migration.ps1 -DryRun`); it creates one function and changes nothing else.
4. **After the deploy:** `/payouts` as admin lists every month that `select distinct period from
   rep_payout_rows` returns, and each total equals `select period, sum(rep_payout) … group by
   period`; a rep's `/payouts` still shows only their own months.
5. **Decide `export-report`** (above): same fix, needs a function deploy.
