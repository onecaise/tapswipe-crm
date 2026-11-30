# UI cleanup — judgement calls

Every call made in the 30 Nov 2026 UI cleanup (Part A: text and visual weight; Part B: the monthly payout page) that the brief did not settle, with the reason. Where it was unclear whether text has value, it was **kept** and listed as a question in the final report. Progress is tracked in `docs/claude/ui-cleanup-progress.md`; the verdict on every piece of text is in `docs/claude/ui-text-audit.md`.

## Part A — the audit

1. **The audit was drafted per area, then reviewed.** One verdict changed on review: the approved pre-app's "editing this application does not change it" stays (an admin can still edit an approved pre-app, and nothing else warns that the merchant will not follow).
2. **Visual weight not taken:**
   - The merchant Overview tab's MID / Processor / Agent fields stay. They repeat the header line, but on a phone the Overview is the record.
   - The dashboard's role pill stays: it repeats nothing next to it (question for Owen).
   - The lead page's Pipeline "Next follow-up" and "Stage" fields stay. The follow-up reconcile panel under them refers to "the follow-up above", and the stage field is the plain-text value the badge capitalises.
   - The proposal page's "Lead: {name}" link stays. It names the linked record, not the page.
   - `PageHeader`'s h1 and `StatCard`'s figure stay bold. Hierarchy for titles and key figures, and the brief says not to change fonts.
   - The reports filter bar, the notifications panel radius, and the subtotal paid badges stay. They are low value, or the badge is money-related.
3. **Visual weight taken (shared):** `Card` loses `shadow`, so forms match the border-only table and stat cards. `TableHead` and the list card's `<dt>` go `font-bold` → `font-semibold`; the two must match (comment in `list-table.tsx`). `Input` / `Textarea` / `FilterSelect` lose `shadow-sm` together (`FilterSelect` copies Input's classes). `Badge` loses its `shadow`. Size, colour and contrast are unchanged in every case.
4. **Out of scope, noticed:** global search shows the raw database error ("Search failed: {error}"). That is behaviour, not copy, so it is left; listed in the report.

## Part B — the monthly payout page

Full design: `docs/design/payouts-month-page.md`.

1. **The baseline was captured on master itself.** `master` (`815e57b`) was checked out in this folder, with the heavy fixture and a one-off capture spec added uncommitted, then discarded. The result is `e2e/fixtures/payouts-month-baseline.json`. The fixture claims the oldest empty month in the import window, so its figures do not depend on other specs' batches.
2. **Mark paid, Reopen and Delete moved into the header strip, and stayed on `/payouts` too.** The strip reuses `PayoutMonthPaid` and `PayoutPeriodDelete` and the same three admin-only reads. Removing them from `/payouts` would have changed a page the brief did not ask to change, and `payouts-paid.spec.ts` drives them there.
3. **Reps collapsed by default only when there are several.** A rep reading their own month sees it open, because a collapsed single row is one click for nothing.
4. **Override groups always start collapsed**, including for a rep. They are the clutter the brief names, and the count and subtotal are on the group's header.
5. **The filter never changes a figure.** Totals are always the rep's and the month's full totals; only rows hide.
6. **No `ListTable` for line tables.** It renders every row twice, which doubles the share markers and override lines that the privacy specs count. The merchant table keeps its existing sideways scroll inside the card, as on master. The rep rows use the lg breakpoint in one DOM.
7. **Collapsed content is in the DOM, `hidden`.** Unrendered content would let a "never on this page" check pass because the content was collapsed, not because it was absent.
8. **`type="search"`** for the filter, so the "no textbox on this page" checks (no editable figure) still mean that.
9. **Tags say "owner-funded" as well as "company-funded"** on an admin's credit. The old sentence named only company funding.
10. **Adjustments are unchanged.** They are rare, a few lines, and already their own block.
