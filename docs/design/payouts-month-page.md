# The monthly payout page (`/payouts/[period]`) — redesign

Part B of the 30 Nov 2026 UI cleanup (`docs/claude/ui-cleanup-progress.md`). Presentation only: the same reads, the same figures, the same export and statements. Nothing about a ledger line, a total or who may see what changed. Judgement calls are in `docs/claude/ui-cleanup-decisions.md`.

## The problem

Before, the page was one long scroll. Each rep was a section with a full 8-column merchant table, then an "Overrides" table with every override line, each carrying a grey sentence ("Override received · 5% of residual · from the company's share"), then adjustments. A rep who receives 80+ overrides pushed every other rep a screen or more down, and the actions were split: Export and per-processor Delete sat at the top, while Mark paid / Reopen and the replace warning lived only on `/payouts`.

## The layout

1. **Header.** The back link, the month as the title, and Export on the right. Under it, for an admin only, **one strip of processor-months**: each processor in the month with its status (open / paid on date / needs replace, with the override count) and its actions (Mark paid or Reopen, and Delete). These are the same components as on `/payouts` (`PayoutMonthPaid`, `PayoutPeriodDelete`), reading the same three admin-only tables (`rep_payout_batches`, `payout_period_closures`, `override_funding_pending()`), so this is one place for every action, without a second implementation. A rep sees no strip, because those tables are admin-SELECT and the rep never had those actions.
2. **Summary strip.** The four stat cards the page always showed: Merchants, Volume, Residual income, Payout. Same reducer (`payoutTotals`) and the same figures.
3. **Toolbar.** A search box (`type="search"`, client-side) that filters by rep name, MID or merchant name, and Expand all / Collapse all.
4. **Body: one compact row per rep**, sorted by rep name as before. The row shows the name and agent number (the h2), the merchant count, the override and adjustment counts, any "with no figure" warning, the rep's payout total, and a link to the rep's statement (Payout summary). The row is a disclosure button (`aria-expanded`).
5. **Inside an expanded rep:**
   - **Merchant lines**: the same 8-column table, with the shared-account marker row under a shared line (unchanged text).
   - **Overrides paid** (debits, out of this rep's side) and **Overrides received** (credits): each is its own collapsed group whose header reads the count and subtotal, e.g. "Overrides received · 86 · $1,234.56". Expanded, it is a compact table: the merchant, small tags instead of a sentence on every line (the percent; for a debit, who receives it; for an admin reading a credit, `company` or `owner` for who funds it), and the amount. A negative amount keeps its destructive colour.
   - **Adjustments**: the existing block, unchanged.

## Defaults

- A page with **one rep** (a rep reading their own month) opens that rep expanded. With several (an admin), every rep starts collapsed, so 80 lines under one rep no longer push the others down.
- Override groups always start collapsed, because they are the noise this redesign is about. The count and subtotal are on the group's header, one click from the lines.
- **Filtering** hides reps with no match. When the match is on a line (MID or merchant name) rather than the rep's name, that rep opens and only the matching lines show, override groups included. A filter never changes a total: the rep's row and the stat cards always show the rep's and the month's full figures.

## What did not change

- Every figure is computed exactly as before: `payoutTotals` for the month and for each rep, and `splitPayoutLines` for the line kinds. The override subtotals are sums of `rep_payout` over a group's lines, which is a new view of the same numbers. Every figure the page showed is one click away at most (a rep row, then an override group).
- Collapsed content is **in the DOM, `hidden`**, not left unrendered. So the privacy specs' `toHaveCount(0)` checks still mean "the page never had it", not "the page had it collapsed".
- The rep heading is still an `h2` holding only the name and agent number (the ordering spec reads them).
- The share markers, the merchant links (and the partner's plain-text name), the truncation of long names, the Money colouring, the 404 for an empty or foreign month, Export and the statements: unchanged.

## Phone

The rep rows use the app's lg-breakpoint pattern in a single DOM: a grid row from `lg`, a stacked card below it. The merchant table keeps its existing behaviour (it scrolls inside its own card; the page never scrolls sideways, measured at 360 and 390 by the existing specs). The override table has two narrow columns and fits a 360px phone. Line tables are **not** on `ListTable`: it renders every row twice (table and cards), which would double the share markers and override lines that the privacy specs count.

## Acceptance

`e2e/payouts-month-page.spec.ts` on `createHeavyFixture()` (86 overrides to one rep, company- and owner-funded, a clawback line, a shared line, a paid processor-month and one needing a replace). Its rep totals and page totals were captured from master's page (`e2e/fixtures/payouts-month-baseline.json`) and are asserted identical on the new one, alongside expand/collapse, the filter, and a phone width.

## Details settled while building

- **Width.** The page moved from `PageShell width="detail"` to `list` (6xl). The rep cards take padding, and the merchant table must keep all eight columns on screen at 1280 (`payouts-rendering.spec.ts`).
- **Tags.** `overrideLineTags()` in `lib/overrides.ts` is unit-tested next to `overrideLineLabel`.
  - A debit: `5%` · `to Dana Cole`.
  - An admin's credit: `5%` · `company-funded` or `owner-funded`.
  - A rep's credit: no tags.

  The old label named only company funding; the tags name both, because each is now one word.
- **A rep's total** uses the same `Money` cell as the lines, so a negative total is marked like a negative line.
- **The rep heading's accessible name** still runs the name and number together ("E2E Agent9002"), as before. They are one inline run, not two flex items, which Chrome would join with a space.
- **`hidden` and `flex`.** A collapsed rep's body toggles the `hidden` utility as well as the attribute, because Tailwind's `flex` beats the `[hidden]` rule. The first build left collapsed reps on screen. The acceptance spec now asserts that a collapsed rep's merchant line is hidden, which would have caught it.
- **The existing specs.** Those that read lines on an admin's page (several reps, so collapsed) now open them first through `e2e/helpers/payout-month.ts` (`expandMonth`); their claims are unchanged. Specs that read the override sentence now read the group and the tags. Counting checks (share markers, leaks) are untouched, and they count hidden content too.

## Screenshots

Before (master, `815e57b`) and after, at desktop (1280) and phone (390) widths, for the admin and for the recipient of the 86 overrides. They are in `C:\Users\owen\tapswipe-ui-cleanup-screenshots\`, outside the repo. Master's admin page was 13,747px tall; the redesigned one fits on one screen until a rep is opened.
