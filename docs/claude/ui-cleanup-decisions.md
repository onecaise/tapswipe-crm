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
