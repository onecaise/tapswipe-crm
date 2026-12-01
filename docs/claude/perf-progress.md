# Performance audit — progress (resume file)

Branch `perf-audit`, from master at `1aa97d6`. The findings and figures are in
`docs/claude/perf-audit.md`; this file only says what is done and what is next.

Rules for this work (from the brief, 1 Dec 2026, and Owen's follow-up the same
day): no hosted commands, no push, no migration applied anywhere (proposed SQL
lives in perf-audit.md only), no change to any figure, permission or data; auth
stays fully checked wherever data changes or admin pages load; measure first.
Owen's priority order: (1) loading.tsx skeletons, (2) parallel reads and no
repeated auth/profile reads, (3) payouts month, merchant tabs, dashboard first,
(4) fewer sidebar prefetches, (5) the five biggest client bundles.

## How to measure

1. `node scripts/perf-seed-local.mjs` — realistic local data (450 merchants, 3
   committed months, ...). `--teardown` removes it; **tear down before e2e**.
2. Build against the LOCAL stack (process env beats `.env.local`): export
   `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from
   `.env.development.local`, then `npx next build`.
3. `PERF_TRACE=1 npx next start -p 3100 > server.log 2>&1` (same env).
4. `node scripts/perf-measure.mjs server.log http://localhost:3100 7 out.json`.
5. A master baseline for browser checks: a detached worktree with a
   **robocopied** `node_modules` (Turbopack refuses a junction), same env, port
   3200.

## Done

- [x] Tooling: `instrumentation.ts` tracer (off unless `PERF_TRACE=1`),
      `scripts/perf-seed-local.mjs`, `scripts/perf-measure.mjs`.
- [x] Baseline and after measured (perf-audit.md §3).
- [x] 2a parallel reads: payouts month, dashboard, notes/tasks indexes, support
      tickets, merchant Residuals and Activity tabs.
- [x] Priority 1: `loading.tsx` for (app), dashboard, payouts month, merchant
      tabs; measured against master (no first-paint change on prefetched links).
- [x] Priority 4: sidebar view-prefetch limited to four links (27 → 14 requests).
- [x] 2b auth review (no `getUser()` anywhere; HS256 question for Owen).
- [x] 2e bundles, images, fonts.
- [x] Step 3: EXPLAIN ANALYZE, proposed SQL (not applied).
- [x] `tests/unit/perf-audit.test.ts`.

- [x] `npm test` 3,282/3,282 (141 files); `test:live` 396/396 (29 files, with
      `functions serve` up; a first run lost the serve to a Docker name clash
      mid-run); production build, tsc, lint clean; targeted e2e 201/201 over 16
      specs; full e2e 486/487, the one failure the merchant-tabs phone race,
      fixed (`components/merchant-tabs.tsx`) and 12/12 on repeat. Final full
      e2e after that fix: 486/487; the one failure was `merchants-list.spec.ts`
      "keeps sort, size and page across a reload", which fails 4 in 8 on
      master too (a non-waiting `allInnerTexts()` after reload); the spec now
      waits for the MID header: 10/10, whole spec green.
- [x] Perf seed torn down (local DB back to 243 merchants, 334 ledger lines).

## Next

- [ ] Decisions for Owen: the 1,000-row cap on `/payouts` (perf-audit.md §5.1),
      the RLS migration (§6), paging heavy lists (§5.2), pinning `pdx1` in
      `vercel.json`, the hosted JWT signing algorithm (§4.4).
