# Performance audit — progress (resume file)

Branch `perf-audit`, from master at `1aa97d6`. The findings and figures are in
`docs/claude/perf-audit.md`; this file only says what is done and what is next.

Rules for this work (from the brief, 1 Dec 2026): no hosted commands, no push, no
migration applied anywhere (proposed SQL lives in perf-audit.md only), no change
to any figure, permission or data; measure first.

## How to measure

1. `node scripts/perf-seed-local.mjs` — realistic local data (450 merchants, 3
   committed months, ...). `--teardown` removes it; **tear down before e2e**.
2. Build against the LOCAL stack (process env beats `.env.local`): export
   `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` from
   `.env.development.local`, then `npx next build`.
3. `PERF_TRACE=1 npx next start -p 3100 > server.log 2>&1` (same env).
4. `node scripts/perf-measure.mjs server.log http://localhost:3100 5 out.json`.

## Done

- [x] Tooling: `instrumentation.ts` tracer (off unless `PERF_TRACE=1`),
      `scripts/perf-seed-local.mjs`, `scripts/perf-measure.mjs`.
- [x] Baseline measured (before any fix).

## Next

- [ ] Fixes 2a (parallel reads), 2b (auth review), 2c, 2d, 2e.
- [ ] EXPLAIN ANALYZE + proposed SQL (step 3).
- [ ] After-measurement, test suites, full e2e, final report.
