# Performance audit (1 Dec 2026)

Branch `perf-audit`. Measured first, then fixed only what the numbers support.
Nothing here touched a hosted project, and no migration was applied anywhere:
the SQL in §6 is a **proposal** for Owen to review. Progress and how to rerun
the measurements: `docs/claude/perf-progress.md`.

## 1. Headlines

1. **A figure is wrong today (not caused by this work, not fixed by it).** The
   admin `/payouts` index reads every ledger line through PostgREST, which stops
   at `max_rows = 1000` (the local and hosted default). With 1,864 local lines it
   showed **July 2026 at $27,491.93 instead of $36,678.73** and **left June 2026
   and November 2024 out of the list entirely**. Production has the same cap, so
   this happens there as soon as its ledger passes 1,000 lines. §5.1 has the
   evidence and a proposed fix; I did not change it, because the brief says no
   figure may change without review.
2. **Every RLS policy calls `is_admin()` / `is_active_agent()` once per row.**
   Both helpers are `VOLATILE`, and the policies call them bare, so Postgres runs
   a `profiles` lookup for every row it scans. Wrapping each call in
   `(select …)` made the measured reads **3–25× faster in the database**
   (notes index 40 → 1.6 ms, payouts ledger 29–33 → 1.1–1.4 ms,
   `dashboard_counts()` 18–21 → 2.0–2.6 ms), and the gap grows with row count.
   87 policies on 35 tables have the pattern. Proposed SQL in §6.
3. **Sequential round trips:** pages waited for reads that did not depend on each
   other. Fixed on the payouts month page (6 → 4 waves for an admin), the
   dashboard (rep 5 → 3, admin 3 → 2), support tickets, the notes and tasks
   indexes, and the merchant Residuals and Activity tabs.
4. **Navigation was not blank before.** Under `cacheComponents` (PPR) a `<Link>`
   prefetch already fetches each page's static shell, so a click on a prefetched
   link painted the shell in ~20–30 ms on master too (measured, §4.2). The
   320–730 ms Owen saw in production is the time until the *data* arrives, which
   is items 2 and 3 plus render time on heavy pages (§5.2).
5. **Sidebar prefetching cut by more than half:** a rep's `/merchants` load fired
   27 RSC prefetch requests on master and 14 now (11 sidebar routes → 3).

## 2. Method

- **Data** (`node scripts/perf-seed-local.mjs`): 1 admin + 8 reps, 450 merchants
  (693 with the e2e fixtures), 300 leads, 2,000 notes, 300 tasks, 250 tickets,
  40 overrides, and three months × three processors committed through the real
  `commit_residual_import_v3()` as the admin, 1,350 import lines plus their
  override lines (1,864 ledger lines in all).
- **Server:** a production build (`next build && next start`) against the local
  stack, never `next dev`, whose compile time would swamp everything.
- **Tracer:** `instrumentation.ts` wraps `fetch` when `PERF_TRACE=1` and logs
  every PostgREST/GoTrue call with its start and end time. It is a no-op
  otherwise (unit-tested), so it costs production nothing.
- **Driver:** `scripts/perf-measure.mjs` signs in as the perf admin and a perf
  rep and requests each page one at a time, a warm-up and then 7 timed runs; the
  figure is the median. "Waves" is the longest chain of round trips where each
  starts only after the previous one ended: the number of network waits the
  request pays in sequence, which is what distance to the database multiplies.
- **Browser:** Chrome DevTools against the same build, Fast 3G throttling, for
  prefetch counts and click-to-paint times; master was built in a separate
  worktree and measured the same way.

Locally a round trip costs ~1–10 ms, so removing a wave saves little *here*;
on Vercel each wave is a real network round trip (§7). Read the waves column
as the number that carries over to production.

## 3. Per-page results (local, worst first)

"Before" is master's code, "after" this branch; same data, same build mode.
Round trips include the shell's own reads: the profile (`requireUser`, once per
request thanks to `cache()`), and the sidebar and bell counts (three `HEAD`
counts in their own Suspense boundaries, so they stream beside the page rather
than block it).

| Page | Role | Server ms before → after | Round trips | Sequential waves before → after | DB rows | DB payload | HTML |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| payouts month | admin | 454 → 374 | 11 | 6 → 4 | 571 | 313 KB | 1.5 MB |
| leads | admin | 263 → 276 | 6 | 3 → 3 | 317 | 69 KB | 2.2 MB |
| dashboard | admin | 254 → 155 | 16 | 3 → 2 | 168 | 31 KB | 0.40 MB |
| notes | rep | 248 → 249 | 8 | 4 → 3 | 298 | 49 KB | 0.73 MB |
| support tickets | admin | 207 → 184 | 7 | 4 → 3 | 281 | 40 KB | 1.3 MB |
| notes | admin | 207 → 185 | 8 | 4 → 3 | 410 | 54 KB | 0.87 MB |
| payouts index | rep | 183 → 148 | 5 | 2 → 2 | 202 | 26 KB | 0.07 MB |
| dashboard | rep | 172 → 132 | 17 | 5 → 3 | 58 | 10 KB | 0.16 MB |
| merchants list | rep | 172 → 135 | 6 | 3 → 3 | 32 | 7 KB | 0.23 MB |
| payouts month | rep | 168 → 125 | 7 | 4 → 3 | 74 | 36 KB | 0.25 MB |
| merchants list | admin | 167 → 148 | 7 | 3 → 3 | 56 | 9 KB | 0.31 MB |
| payouts index | admin | 145 → 134 | 9 | 2 → 2 | 1050 | 134 KB | 0.16 MB |
| merchant: overview | rep | 139 → 77 | 6 | 3 → 3 | 2 | 1 KB | 0.07 MB |
| merchant: residuals | admin | 122 → 97 | 12 | 6 → 5 | 45 | 8 KB | 0.15 MB |
| leads | rep | 121 → 121 | 5 | 2 → 2 | 39 | 9 KB | 0.31 MB |
| support tickets | rep | 111 → 93 | 6 | 3 → 3 | 33 | 5 KB | 0.20 MB |
| merchant: tickets | rep | 108 → 84 | 6 | 3 → 3 | 4 | 1 KB | 0.08 MB |
| merchant: overview | admin | 94 → 72 | 8 | 3 → 3 | 33 | 3 KB | 0.08 MB |
| merchant: residuals | rep | 94 → 83 | 7 | 4 → 4 | 13 | 4 KB | 0.10 MB |
| merchant: overrides | rep | 92 → 67 | 5 | 2 → 2 | 2 | 1 KB | 0.07 MB |
| merchant: pricing | rep | 92 → 86 | 6 | 3 → 3 | 2 | 1 KB | 0.07 MB |
| merchant: activity | admin | 91 → 85 | 12 | 5 → 4 | 36 | 4 KB | 0.08 MB |
| merchant: tickets | admin | 89 → 96 | 8 | 3 → 3 | 34 | 4 KB | 0.09 MB |
| merchant: pricing | admin | 89 → 89 | 13 | 4 → 4 | 70 | 8 KB | 0.09 MB |
| merchant: activity | rep | 89 → 90 | 5 → 7 | 2 → 2 | 2 | 1 KB | 0.07 MB |
| merchant: overrides | admin | 83 → 87 | 13 | 4 → 4 | 70 | 8 KB | 0.08 MB |
| merchant: proposals | admin | 81 → 83 | 8 | 3 → 3 | 32 | 3 KB | 0.08 MB |
| merchant: notes | rep | 76 → 92 | 8 | 4 → 4 | 7 | 2 KB | 0.07 MB |
| merchant: proposals | rep | 75 → 85 | 6 | 3 → 3 | 2 | 1 KB | 0.07 MB |
| merchant: notes | admin | 73 → 82 | 10 | 4 → 4 | 37 | 4 KB | 0.08 MB |

Run-to-run noise on this machine is about ±15 ms on the small pages (the
untouched pages moved both ways by that much); read the changes on the pages
this branch did not touch as noise. The merchant Activity tab makes two more
round trips for a rep because its id reads now start before the admin check;
those tables are admin-only, so they return nothing, and the tab still 404s
(it is not in a rep's tab strip).

## 4. What changed

### 4.1 Independent reads run together (2a)

Each change keeps every query, filter and column as it was; only the order of
waiting changed.

| Where | Before | After |
| --- | --- | --- |
| `payouts/[period]/page.tsx` | ledger → rep names → shares → override names → processor statuses, one after another | statuses start beside the ledger; names, shares and override names run together after it |
| `dashboard/page.tsx` | the lead board's 8 reads waited for `dashboard_counts()` (the slowest call) | the strip and the board are sibling components, so both sets of reads run at once; still one Suspense boundary, so they appear together as before |
| `lib/annotations-data.ts` (`/notes`, `/tasks`, the dashboard's task digest) | author names, then owner labels | both at once |
| `support-tickets/page.tsx` | agent names, then merchant names | both at once |
| `merchants/[id]/(tabs)/residuals` | override names, then (admin) rep names and paid months | all three at once |
| `merchants/[id]/(tabs)/activity` | merchant, then its share/override ids | both at once (the id is in the URL) |

**Layout/page duplication:** none left to remove. `requireUser()` and
`loadMerchantPage()` were already wrapped in React `cache()`, and the trace
confirms one profile read and one merchant read per request.

### 4.2 Loading skeletons (priority 1)

Added `app/(app)/loading.tsx` (every CRM route), plus shaped ones for the
dashboard, the payouts month page and the merchant tabs (below the tabs layout,
so switching tabs keeps the header). They are plain muted blocks with
`role="status"`, with no text that could pass for data (unit-tested).

What they measurably do, honestly (Fast 3G, production build, rep):

| Click | master: first paint / content | this branch: first paint / content |
| --- | --- | --- |
| Dashboard → Leads (prefetched) | 28 ms / 910 ms | 21 ms / 889 ms |
| Merchants → a merchant row (prefetched) | 21 ms / 621 ms | 48 ms / 629 ms |

Master was already instant on these because PPR prefetches each page's static
shell. The skeletons matter only when a link was not prefetched (no hover, or
before the prefetch landed): then the first paint waits one round trip either
way, and what paints is now a skeleton instead of a bare "Loading…" line.
Status codes do not change: every not-found route already answered 200 with the
not-found UI before this branch (PPR streams it inside a Suspense boundary), and
still does.

**A side effect caught by e2e, and fixed.** `MerchantTabs` scrolled the
active tab into view when it mounted. On a phone the strip is swipeable before
it hydrates, so a quick swipe was undone when hydration landed (measured on the
dev server: the effect fired ~570 ms after `load`, after the swipe).
`e2e/merchant-tabs.spec.ts`'s phone test caught it: 1 failure in 14 on master,
2–5 in 8 on this branch, whose skeletons shift hydration a little later. The
first run now leaves an already-swiped strip alone, keyed on the pathname so
React's dev-only double effect does not count as a tab change; 12/12 after.

### 4.3 Sidebar prefetching (priority 4)

`lib/nav.ts` marks four items `prefetchOnView` (Dashboard, Leads, Merchants,
Payouts); every other sidebar link is `prefetch={false}`, which in the App Router
still prefetches on hover and touch-start. Measured on a rep's `/merchants`
load: **27 RSC requests on master → 14** (11 sidebar routes → 3; the 4 visible
merchant rows are unchanged). Each avoided request was one function invocation
and one proxy session check. The cost: a keyboard user tabbing to a hover-only
link and pressing Enter waits one round trip for the first paint (now a
skeleton). Change the list in `lib/nav.ts` if reps' habits differ.

### 4.4 Auth round trips (2b)

Counted per request, from the trace and the code:

- **There is no `getUser()` anywhere in the app.** The proxy, `requireUser()` and
  the three auth pages already use `getClaims()`.
- `getClaims()` verifies the JWT **locally** when the project signs with an
  asymmetric key (the local stack signs ES256: measured 0 auth round trips per
  request; the JWKS is fetched once and cached for 10 minutes per process). If a
  hosted project still signs with the **legacy HS256 secret**, `getClaims()`
  silently falls back to a GoTrue `getUser()` call, i.e. **two extra sequential
  round trips per request** (the proxy, then `requireUser()`), and one per
  prefetch. I could not check the hosted projects (no hosted commands). **Owen:
  Dashboard → Project Settings → JWT Keys on dev and prod; if it says "Legacy JWT
  secret", migrating to an ECC signing key removes those round trips.** (Or decode
  your own access token's header: `alg` ES256 is fine, HS256 is the slow path.)
- **Nothing was weakened.** Every page, admin page, server action and bulk action
  keeps exactly the check it had: `getClaims()` (a verified JWT) plus the live
  `profiles` row (`is_active`, `role`) through `requireUser()`/`requireAdmin()`,
  with RLS and the definer RPCs' own `is_admin()` guards behind them. No call was
  swapped in either direction.

### 4.5 Client side (2d) and polling

- **No polling anywhere.** The bell fetches its list only when opened
  (`mark_notifications_viewed()` then two selects); its count is server-rendered
  in its own Suspense boundary. Layouts are not re-rendered on client
  navigation, so the sidebar and bell counts run on a full load or a
  `router.refresh()`, not on every click.
- **Other prefetches:** list rows (merchants, leads, tickets) prefetch the rows
  on screen (4 on a rep's `/merchants` at 1280 px). Left as they are: they are
  what makes a row click paint its shell in ~20 ms.

## 5. Findings not fixed (need a decision)

### 5.1 The 1,000-row cap (wrong figures today)

**Fixed on branch `row-cap-fix` (1 Dec 2026)**: option (b) for the index (`payout_period_summary()`,
migration `20261201120000`, not applied to any hosted project), paging everywhere else, and a guard
test. The full sweep, the before/after figures and what to check on prod:
`docs/claude/row-cap-sweep.md`. The text below is the finding as it was written.

PostgREST returns at most `max_rows` (1000, `supabase/config.toml`; the hosted
default is the same) rows per request and says nothing when it truncates.

| Read | Rows it needs | Effect when over 1,000 |
| --- | --- | --- |
| `/payouts` index (admin): every ledger line, `order by period desc` | all ledger lines | **oldest months dropped, the month at the cut-off under-counted.** Reproduced locally: July 2026 shows $27,491.93 (true $36,678.73), June 2026 and Nov 2024 missing |
| `/payouts/[period]` | one month's lines | the same, once one month passes 1,000 lines |
| `/leads` (unpaged) | every lead | the list silently stops at 1,000 |

Proposed fix for the index, two options:
(a) read in 1,000-row pages with `.range()` until a short page, no figure logic
changes (more rows, so slower); or (b) an invoker aggregate RPC
(`payout_period_summary()`, one row per month, same RLS), which is faster but a
migration. I recommend (b) for the index and (a) as a guard on the month page.
Either changes figures on screen (to the correct ones), so it waits for Owen.

### 5.2 Heavy HTML (render time)

| Page | HTML | of which RSC payload | gzip on the wire |
| --- | ---: | ---: | ---: |
| `/leads` (admin, 305 leads) | 2.2 MB | 1.15 MB | 55 KB |
| `/payouts/2026-08` (admin, 510 lines) | 1.5 MB | 0.59 MB | 80 KB |
| `/support-tickets` (admin, 169 open) | 1.3 MB | | |
| `/notes` (admin, 200 notes) | 0.87 MB | | |

The wire size is small, so this is not a bandwidth problem; it is server render
time (payouts month finishes its reads at ~60 ms and its response at ~370 ms)
plus the browser parsing and hydrating it. `ListTable` renders each row twice
(table and phone cards) and the RSC payload repeats it. The fix is to page the
lists (leads, tickets) and to load a payouts rep group's lines when it is
expanded. Both change how the pages behave (the month page's filter searches
inside collapsed groups, and `e2e/payouts-month-page.spec.ts` holds it to
master's figures), so I have proposed them rather than built them.

### 5.3 The region

- **Repo:** no `vercel.json`; `next.config.ts` sets no region. Production's
  region is a Vercel dashboard setting, which Owen moved to **pdx1 (Oregon)** on
  30 Nov.
- **Database:** both hosted projects use the `aws-0-us-west-2` pooler, i.e.
  Oregon, so pdx1 is the right region. Suggest pinning it in the repo
  (`vercel.json`: `{ "regions": ["pdx1"] }`) so a project re-import cannot
  silently put it back on the default (iad1, Washington DC, ~70 ms from the
  database per round trip). Not added: it is a deployment setting.

## 6. RLS: EXPLAIN ANALYZE and proposed SQL (NOT applied)

Measured on the local stack as the real roles (`set local role authenticated`
plus the JWT claims), execution time from `EXPLAIN (ANALYZE, TIMING OFF)`, best
of five. "Wrapped" is the same query inside a transaction that alters the
policies as below and then **rolls back**; nothing was left changed.

| Query | Role | Now (ms) | Wrapped (ms) |
| --- | --- | ---: | ---: |
| notes index (limit 201) | admin | 40.2 | 1.6 |
| notes index (limit 201) | rep | 36.0 | 1.5 |
| payouts index ledger | admin | 29.0 | 1.4 |
| payouts index ledger | rep | 33.1 | 1.1 |
| payouts month ledger | admin | 9.3 | 1.3 |
| payouts month ledger | rep | 12.4 | 1.0 |
| open tickets count | admin | 3.6 | 1.0 |
| open tickets count | rep | 4.6 | 0.8 |
| tickets list (open) | admin | 3.0 | 0.8 |
| tickets list (open) | rep | 3.7 | 1.0 |
| leads list | admin | 6.1 | 1.0 |
| leads list | rep | 9.6 | 0.8 |
| merchant_list page 1 | admin | 1.5 | 0.6 |
| merchant_list page 1 | rep | 4.8 | 0.7 |
| merchant_list count | admin | 10.5 | 0.5 |
| merchant_list count | rep | 11.5 | 0.6 |
| dashboard_counts() | admin | 18.1 | 2.0 |
| dashboard_counts() | rep | 21.1 | 2.6 |

The plan says why. Notes index as a rep, now:

```
Seq Scan on notes (actual time=0.781..37.659 rows=254 loops=1)
  Filter: (((agent_id = (COALESCE(... 'request.jwt.claims' ...))::uuid) AND is_active_agent()) OR is_admin())
  Rows Removed by Filter: 1747
  Buffers: shared hit=2182
Execution Time: 37.982 ms
```

Wrapped: the three calls become InitPlans run once per statement:

```
InitPlan 1 -> Result (auth.uid())   InitPlan 2 -> Result (is_active_agent())   InitPlan 3 -> Result (is_admin())
Seq Scan on notes (actual time=1.335..1.733 rows=254 loops=1)
  Filter: (((agent_id = (InitPlan 1).col1) AND (InitPlan 2).col1) OR (InitPlan 3).col1)
  Buffers: shared hit=162
Execution Time: 2.050 ms
```

Cause: `is_admin()` and `is_active_agent()` are `VOLATILE` `security definer`
functions, each an `exists (select … from profiles …)`, and the policy calls
them bare, so they run for every row the scan reads (here `is_admin()` once for
each of the 1,747 rows the rep may not see). No missing index was the cause at
this size: the seq scans read 2,000 rows in ~0.4 ms once the per-row calls go.

Proposed migration (the eleven tables whose select policy is exactly the
standard one, plus `profiles`; the same rewrite applies to the other 75
policies on 35 tables that call the helpers bare, which should be done in the
same pass):

```sql
-- PROPOSED, NOT APPLIED. Same predicate, evaluated once per statement instead of once per row.
-- Change docs/tapswipe_crm_schema.sql first (it is the spec), then this migration.
alter policy "select own or admin" on public.bug_reports               using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.ghost_sheets              using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.leads                     using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.marketing_material_events using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.merchants                 using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.notes                     using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.pre_apps                  using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.quotes                    using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.rep_payout_rows           using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.support_tickets           using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "select own or admin" on public.tasks                     using (((agent_id = (select auth.uid())) and (select is_active_agent())) or (select is_admin()));
alter policy "read own profile or admin reads all" on public.profiles  using ((id = (select auth.uid())) or (select is_admin()));
```

Review notes:

- The predicate is identical; only when it is evaluated changes. Within one
  statement `auth.uid()` and the caller's `profiles` row cannot change, so the
  once-per-statement value is the same value. Deactivation still takes effect on
  the next request (`is_active_agent()` is still read per statement).
- The helpers stay `security definer` and keep their names, so the CLAUDE.md
  rule "reuse the two helpers; never inline a role lookup" still holds.
- Not run against the test suites (doing so means placing it in
  `supabase/migrations`, which the brief rules out). Expect `tests/rls/` tests
  that pin policy text to need their expected strings updated; the behavioural
  RLS tests should pass unchanged.
- Optional follow-up: mark both helpers `STABLE` (they read only). That alone
  does not stop the per-row calls in a policy, so the wrap is the fix either way.

## 7. What could not be measured locally

- **Network distance to the hosted database.** Locally a round trip costs
  1–10 ms. On Vercel pdx1 → Supabase us-west-2 it should be a few ms; on the old
  default (iad1) it was ~70 ms, so each wave in §3 cost ~70 ms there. The waves
  column is the number that transfers.
- **Whether hosted projects sign JWTs with HS256** (§4.4), which would add two
  sequential GoTrue calls per request and one per prefetch.
- **Cold starts and Vercel CPU speed.** Render time on the heavy pages (§5.2)
  will be slower on a serverless CPU than on this machine.
- **Production row counts.** The RLS cost and the 1,000-row cap both scale with
  them; prod's ledger size decides whether §5.1 is already visible there.

## 8. Client bundles (2e)

The five largest chunks of the production build:

| Chunk | Raw | gzip | What it is | Loaded on |
| --- | ---: | ---: | --- | --- |
| `07we8b6g6mlib.js` | 379 KB | 91 KB | zod 4 + react-hook-form (the pre-app validators) | `/pre-apps/[id]/edit` only |
| `0pzaerqi06g74.js` | 246 KB | 64 KB | supabase-js browser client (auth, PostgREST, Storage, Realtime) | 61 routes: the topbar (bell, search, logout) and the bug-report bubble use it on every page |
| `23jzww8iluean.js` | 223 KB | 69 KB | react-dom | every page (framework) |
| `1pgl23wd3e5c8.js` | 151 KB | 41 KB | the Next.js router runtime | every page (framework) |
| `0cz1d0mv5g_q7.js` | 109 KB | 38 KB | legacy-browser polyfills (`polyfillFiles`) | only browsers without ES modules |

Nothing app-specific is heavy on every page; all are content-hashed and cached
after the first visit. Possible later trim: load supabase-js in the bell and the
bug-report bubble on first use (`import()` in the click handler), so a first
visit does not need it before anyone touches them. Not done: small gain, and it
touches every page's chrome.

**Images and fonts:** one 11 KB logo through `next/image`; Geist through
`next/font` (self-hosted, no layout shift). Nothing to change.
