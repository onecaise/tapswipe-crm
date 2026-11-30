# UI text audit (Part A of the UI cleanup, 30 Nov 2026)

Owen's goal: the CRM should feel clean and light. This file inventories the muted, helper and description prose in `app/` and `components/` and gives each item a verdict: **KEEP**, **SHORTEN** (with the exact new text) or **REMOVE**, each with a one-line reason. It was written before any copy changed and is applied area by area (`docs/claude/ui-cleanup-progress.md`); the judgement calls are in `docs/claude/ui-cleanup-decisions.md`.

## The rules applied

- **REMOVE:** a subtitle that restates the page or section title; "how this page works" prose; helper text that restates a field's label; a long description under a section heading; an explanation repeated on one page.
- **KEEP, always:** validation and error messages; anything about money, pay, overrides, paid months, replace/reopen, or a destructive or irreversible action (confirmation consequences included); the preview / "what this changes" text in the bulk and funding dialogs; format hints that prevent a mistake (MID, dates, phone, split percentages); text that carries data (counts, dates, statuses, last-updated); legal and compliance text; the shared-account statement footnote; the sign-in and reset flows; screen-reader and aria text.
- **Empty states** keep one short line that says what to do next.
- **SHORTEN** rather than delete when the text is the only explanation of something non-obvious.
- **Unsure → KEEP**, marked `QUESTION:` and listed in the final report.
- **Out of scope:** the monthly payout page body (`app/(app)/payouts/[period]/page.tsx`, `payout-overrides`, `payout-adjustments`, `payout-adjustment-form`, `payout-period-delete`, `payout-export-button`). Part B redesigns it (`docs/design/payouts-month-page.md`).

Muted text that is only data (a date, a count, an email, an amount, a status) is not prose. It is summarised as one KEEP row per file rather than listed line by line. Line numbers are as of `815e57b`.

## Totals

| Area | REMOVE | SHORTEN | KEEP | QUESTION |
| --- | --- | --- | --- | --- |
| Sales | 12 | 13 | 97 | 4 |
| Operations | 19 | 11 | 92 | 4 |
| Payouts (non-month) | 1 | 2 | 61 | 1 |
| Admin | 6 | 17 | 69 | 2 |
| Auth pages | 0 | 0 | 27 | 0 |
| Shared components | 0 | 1 | 27 | 0 |
| **All** | **38** | **44** | **373** | **11** |

KEEP counts rows, and some rows group several data or error strings. The QUESTION rows are KEEP rows (one admin QUESTION is a visual-weight item).

## Reviewer overrides (applied on top of the area tables below)

The tables were drafted per area, then reviewed. Where the review changed a verdict, the row in the table already shows the final verdict and its reason starts with `REVIEW:`. The changed rows are:

1. `app/(app)/pre-apps/[id]/page.tsx:184-194` ("…editing this application does not change it"): **KEEP**, not SHORTEN. An admin can still edit an approved pre-app, and the sentence is the only warning that the merchant will not follow the edit.

Visual-weight proposals **not** taken (kept as they are, the reason in the decisions file):

- The merchant Overview tab's MID / Processor / Agent fields (a phone shows that tab alone), the dashboard's role pill, the lead page's Pipeline fields (the follow-up reconcile panel points at that field), and the proposal page's "Lead: {name}" link text (it is the record's identity and `e2e/proposals.spec.ts:169` names it).
- `PageHeader`'s h1 weight and `StatCard`'s figure weight stay bold: page titles and key figures keep their hierarchy, and Owen said not to change fonts.
- The filter bar card on the reports page (`report-filters.tsx`), the notification panel's corner radius, and the processor subtotal's paid badge in the merchant/processor report.

Visual-weight proposals taken: `Card` loses its drop shadow; table and list-card column headers go from `font-bold` to `font-semibold` (same size, colour and contrast); `Input` / `Textarea` / `FilterSelect` and `Badge` lose `shadow-sm` / `shadow`; plus the per-area items listed under each table that are not excluded above.

## Sales (dashboard, leads, ghost sheets, merchants, marketing, proposals)

Bulk KEEP (not prose, not listed row by row): every `text-destructive` "Could not load …: {error}" line, every Suspense `Loading…` fallback, `TabFallback`, dt/label captions (`Field`, `Row`), status badges, dates/counts/MIDs/emails in muted spans, column count spans, sr-only text and aria-labels, and the placeholders (`Customer or title`, `Corner Street Bakery`, `Countertop package`, `Retail rate card 2026`, `TN`, `Search name, model or brand`, `Business name, contact or phone`). Files with no prose at all: `components/merchant-admin-menu.tsx`, `components/merchant-tabs.tsx`, `components/merchant-field.tsx`, `components/merchant-filters.tsx`, `components/processor-select.tsx`, `components/convert-ghost-sheet-button.tsx` (error only), `components/print-button.tsx`, `components/print-document.tsx`, `app/(app)/leads/new`, `leads/[id]/edit`, `ghost-sheets/new`, `ghost-sheets/[id]/edit`, `merchants/new`, `merchants/[id]/edit`, `merchants/[id]/(tabs)/notes|overrides|proposals` (hosts only), `proposals/new`, `proposals/[quoteGroupId]/print`.

| File:line | Text | Verdict | Reason |
| --- | --- | --- | --- |
| app/(app)/dashboard/page.tsx:152 | "Your own work. Not affected by the rep filter above." | SHORTEN | Only meaningful to an admin (a rep has no rep filter); show it to admins only → "Only your own tasks." |
| app/(app)/dashboard/page.tsx:168 | "Nothing overdue, and nothing due in the next 7 days." | KEEP | Empty state, one line, carries the window. |
| app/(app)/dashboard/page.tsx:187 | "Showing your {N} soonest. The rest are on Tasks." | KEEP | Carries data (truncation count) and the next step. |
| app/(app)/dashboard/page.tsx:305 | "{n} merchants have no city or state. Review merchants missing a location" | KEEP | Carries a count; admin action link. |
| app/(app)/leads/page.tsx:218 | "Filter by pipeline stage, follow-up date, or both. Agents see their own; admins see all." | REMOVE | Subtitle explains how the page works; the filters are labelled. |
| app/(app)/leads/page.tsx:111 | "No leads at {stage}…" / "No leads yet." / "Every lead has a follow-up date." / "No leads match that follow-up window." | KEEP | Short empty states that name the empty filter. |
| app/(app)/leads/[id]/page.tsx:249 | "Follow up {date}" | KEEP | Data (date). See visual weight. |
| app/(app)/ghost-sheets/page.tsx:161 | "Lightweight pre-lead capture. Convert one to promote it to a full lead." | REMOVE | Subtitle restating what the page is. |
| app/(app)/ghost-sheets/page.tsx:75 | "No ghost sheets yet." / "No {filter} ghost sheets." | KEEP | Short empty state. |
| app/(app)/ghost-sheets/[id]/page.tsx:105 | "Marked {status}" | KEEP | Data (the hand-set status). |
| app/(app)/ghost-sheets/[id]/page.tsx:143 | "Creates a lead in your / this sheet's agent's book and copies these notes onto it." | SHORTEN | Notes copy is obvious; whose book it lands in is not (for an admin) → "Creates a lead in {your / this sheet's agent's} book." |
| app/(app)/merchants/page.tsx:323 | "Agents see their own book; admins see the whole company." | REMOVE | Subtitle explaining access rules; no value to a rep. |
| app/(app)/merchants/page.tsx:175 | "No merchants match these filters." / "No merchants yet." | KEEP | Short empty state. |
| app/(app)/merchants/[id]/(tabs)/layout.tsx:80 | "To change this merchant, contact an admin." | REMOVE | "How this works" prose shown on every tab of every merchant for reps. |
| app/(app)/merchants/[id]/(tabs)/page.tsx:37 | "Not recorded — edit to add" / "Not recorded" | KEEP | Data (missing location value). |
| app/(app)/merchants/[id]/(tabs)/pricing/page.tsx:54 | rate-effect list (`rateEffectText`) | KEEP | Money: what the rate does to pay. |
| app/(app)/merchants/[id]/(tabs)/residuals/page.tsx:124 | "Every committed line for this merchant, newest month first." / "Your committed lines for this merchant, as your statement shows them." | KEEP | QUESTION: residuals (money rule) but it mostly restates the tab; rep variant's "as your statement shows them" is the only useful part. |
| app/(app)/merchants/[id]/(tabs)/residuals/page.tsx:132 | "No committed residuals for this merchant yet." | KEEP | Empty state, money. |
| app/(app)/merchants/[id]/(tabs)/tickets/page.tsx:73 | "No support tickets for this merchant." | KEEP | Short empty state (button above is the next step). |
| app/(app)/merchants/[id]/(tabs)/activity/page.tsx:53 | "No recorded activity for this merchant." | KEEP | Short empty state. |
| app/(app)/merchants/[id]/print/page.tsx:107 | "The full record, laid out for printing." | REMOVE | Screen-only chrome (`print:hidden`) restating the page. |
| app/(app)/merchants/[id]/print/page.tsx:126 | "Merchant record · MID {mid}" | KEEP | Printed document output. |
| app/(app)/merchants/[id]/print/page.tsx:235 | "No tasks." / "No notes." | KEEP | Printed document output. |
| app/(app)/admin/merchants/import/page.tsx:80 | "Create many merchants from the ISO Hub export. Nothing is created until every problem in the file is fixed and you press Commit — and then a… | SHORTEN | All-or-nothing is said again at the Commit callout on the batch page, where it matters → "Create merchants in bulk from the ISO Hub export." |
| app/(app)/admin/merchants/import/page.tsx:41 | "No merchant files have been imported yet." | KEEP | Short empty state (upload is directly above). |
| app/(app)/admin/merchants/import/page.tsx:53 | "{n} rows · uploaded {date} · {n} merchants created" | KEEP | Data. |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:95 | "Uploaded {date} · {KIND}" | KEEP | Data subtitle. |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:108 | "Committed {date}. The file has no addresses, so each new merchant is listed under Merchants missing a location… Overrides were not imported… | KEEP | Overrides + consequence of an irreversible commit. |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:128 | "This import was abandoned. Nothing was created from it." | KEEP | Status. |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:141 | "Problems — nothing can be created until every one is gone" | KEEP | Validation heading. |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:143 | "Fix the file and upload it again, or fix the CRM (a rep's LLC legal name on Manage Users, for example) and press "Read again"." | KEEP | How to clear validation errors. |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:197 | "For your information" notes ("{count} — {noteLabel}") | KEEP | Data/warnings on the file. |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:207 | "Ready to create N merchants." / "Not ready: fix every problem above first." + "All of them are created at once, or none…" | KEEP | Consequence of an irreversible commit. |
| app/(app)/admin/merchants/missing-location/page.tsx:60 | "Every merchant has a city and state." | KEEP | Empty state (asserted in e2e). |
| app/(app)/admin/merchants/missing-location/page.tsx:80 | "{n} merchants have no city or state. Open one and edit it to add the location." | SHORTEN | Count is data; instruction is obvious → "{n} merchants have no city or state." |
| app/(app)/marketing/page.tsx:71 | "Sell sheets, rate cards and one-pagers, published by the office. Open one from a lead to record it against that deal." | REMOVE | The owner's own example; restates the title. |
| app/(app)/marketing/page.tsx:61 | "No marketing materials have been published yet." | KEEP | Short empty state. |
| app/(app)/marketing/manage/page.tsx:106 | "Publish, rename, recategorise and archive. Everything here is visible to every active rep." | REMOVE | Lists the page's buttons; the visibility warning is repeated in the upload hint (marketing-material-upload.tsx:177). |
| app/(app)/marketing/manage/page.tsx:67 | "One material has no file behind it — its upload did not finish. Publish the file again to replace it." | KEEP | Warning with a count and a fix. |
| app/(app)/marketing/manage/page.tsx:77 | "Nothing published yet. The form above puts the first one in front of every rep." | SHORTEN | → "Nothing published yet. Use the form above." |
| app/(app)/marketing/manage/page.tsx:92 | "Materials are archived, never deleted: every view, download, print and email is recorded against the material, and removing one would take th… | SHORTEN | Only explanation of what Archive does → "Archiving hides a material from reps and keeps its history." |
| app/(app)/proposals/page.tsx:181 | "Hardware proposals, each with its full version history." | REMOVE | Subtitle restating the title. |
| app/(app)/proposals/page.tsx:110 | "No proposals yet." / "No proposal matches that search." | KEEP | Short empty state. |
| app/(app)/proposals/[quoteGroupId]/page.tsx:76 | "Lead: {name}" link / "Not linked to a lead or merchant" / "Linked record not visible to you" / "Rep: {name}" | KEEP | Data. See visual weight for the link text. |
| components/lead-board.tsx:87 | "{n} leads need a stage — review" | KEEP | Count + action. |
| components/lead-board-client.tsx:337 | "To move a lead, press Space to pick it up, the left and right arrow keys…" | KEEP | Screen-reader instructions. |
| components/lead-board-client.tsx:377 | board status messages ("Moved X to Y.", "This lead was changed elsewhere. The board has been refreshed.", "Move cancelled; …") | KEEP | aria-live status / errors. |
| components/lead-board-client.tsx:442 | "No leads here." | KEEP | One-line empty column. |
| components/lead-board-client.tsx:632 | "Saved on the lead and as a note, with your name." | KEEP | QUESTION: notes are append-only, so the rep should know the reason becomes a permanent note; otherwise removable. |
| components/lead-form.tsx:339 | "You can only edit leads in your own book." / "This lead will be added to your own book." | REMOVE | CardDescription explaining access rules. |
| components/lead-form.tsx:412 | "Price, timing, went with a competitor — whatever the next person reading this lead would want to know." | SHORTEN | → "For example: price, timing, went with a competitor." |
| components/lead-form.tsx:426 | "This may already be in the system" + duplicate match lines | KEEP | Warning carrying data (duplicate check). |
| components/lead-timeline.tsx:89 | "Showing the {n} most recent events." | KEEP | Data (truncation). |
| components/lead-timeline.tsx:96 | "Nothing has been recorded on this lead yet." | KEEP | Short empty state. |
| components/followup-reconcile.tsx:97 | "Follow-up matches the earliest open task, due {date}." | KEEP | QUESTION: an "all good" line; could render nothing when they match. e2e asserts it (followups.spec.ts:216). |
| components/followup-reconcile.tsx:117 | "Follow-up is set to {date}, but the earliest open task is due {date}. … files this lead under Unscheduled." | KEEP | Warning carrying dates, with its fix button. |
| components/ghost-sheet-form.tsx:130 | "You can only edit ghost sheets in your own book." / "Quick capture — you can convert this to a full lead later." | REMOVE | CardDescription with no value to a rep. |
| components/ghost-sheet-form.tsx:189 | "On conversion these notes are copied onto the new lead as a note." | REMOVE | Helper text; the Convert step says what conversion does. |
| components/city-accounts-search.tsx:102 | "Check whether the company already has accounts in a city, across every rep's book. Type the full city name." | SHORTEN | Exact-match is non-obvious (prevents a missed search) → "Searches every rep's book. Type the full city name." |
| components/city-accounts-search.tsx:177 | "No accounts found in that city." | KEEP | Short empty state. |
| components/city-accounts-search.tsx:185 | "Showing the first {N} accounts in {where}." / "{n} accounts in {where}." | KEEP | Data. |
| components/city-accounts-search.tsx:234 | "More accounts exist than are shown here. Pick a state to narrow the list." | KEEP | Data + next step. |
| components/device-multi-select.tsx:145 | "This brand has no live devices yet" (placeholder) | KEEP | State, one line. |
| components/device-multi-select.tsx:170 | "Every device in this brand is already chosen." / "No matching device." | KEEP | Empty state. |
| components/state-combobox.tsx:173 | "No state matches "{query}"." | KEEP | Empty state. |
| components/merchant-bulk.tsx:185 | "{total} match. Narrow the filters to {N} or fewer to select them all." | KEEP | Data + limit. |
| components/merchant-bulk.tsx:190 | "{count} selected. Narrow the filters to {N} or fewer to change them together; up to {N} can be exported." | KEEP | Limit explaining disabled buttons. |
| components/merchant-bulk.tsx:209 | "The selection clears when you change the filters, sort or page." | REMOVE | "How it works" footnote under every bulk bar. |
| components/merchant-bulk-dialog.tsx:323 | "Set N merchants to {status}? Status does not change who is paid. Each change is recorded in the audit log." | KEEP | Bulk confirmation + pay. |
| components/merchant-bulk-dialog.tsx:331 | "An Excel file of the N merchants, with MIDs kept as text. The export is recorded in the audit log." | KEEP | Bulk dialog / audit. |
| components/merchant-bulk-dialog.tsx:365 | "You will see which merchants change, and which cannot and why, before anything is saved." | KEEP | Bulk preview text (binding keep). |
| components/merchant-bulk-dialog.tsx:374 | bulk summary, per-row "Refused: …", awaiting warning, "What this changes" list | KEEP | Preview / what this changes. |
| components/merchant-bulk-dialog.tsx:414 | "Reason (required, 10–500 characters)" | KEEP | Format hint (label). |
| components/merchant-form.tsx:204 | "Only admins can change merchant information. To move the merchant to another rep … use the Admin menu…" / "Choose the rep whose book… | SHORTEN | First sentences restate access/the Owner label (and the Admin-menu note at :283 repeats it); keep the pay sentence → "The owner is who is paid: each month's residual for this MID goes to the merchant's owner. The split rate and any shared account are set on the merchant page." |
| components/merchant-form.tsx:221 | "This merchant has no location on record. Add its city and state if you can — every new merchant needs them. You can still save…" | KEEP | Validation guidance (testid asserted). |
| components/merchant-form.tsx:283 | "The owner ({name}) and the processor ({code}) change through the merchant page's Admin menu, which shows what the change does to pay…" | KEEP | Pay; data (current owner/processor). |
| components/merchant-import-upload.tsx:83 | "The ISO Hub merchants export, as CSV (best) or XLSX, with the columns Type, Merchant ID, … Up to 2,000 rows and 2 MB." | KEEP | File-format hint that prevents a bad upload; overrides note. |
| components/merchant-import-actions.tsx:63 | "Abandon this import?" / "Create {n} merchants?" | KEEP | Destructive / irreversible confirms. |
| components/merchant-split-cell.tsx:139 | "0 to 50. Applies to residuals committed from now on." | KEEP | Split format hint + pay. |
| components/merchant-share-notice.tsx:29 | "Shared account with {partner} {months} · your share {pct}" | KEEP | Shared-account statement. |
| components/merchant-override-card.tsx:119 | override months; "Paid from the company's share" / "Paid from the owner's side" | KEEP | Overrides / money data. |
| components/merchant-override-card.tsx:126 | "Who pays it changed after {months} … Replace that month on Payouts to apply it." | KEEP | Replace / paid months. |
| components/merchant-override-card.tsx:171 | "No month is committed with this override yet, so the change applies from its first month." + per-month "marked paid. Reopen it…" | KEEP | Funding change preview. |
| components/merchant-override-card.tsx:203 | "Kept in the audit log with the change." | KEEP | Reason field hint (audit). |
| components/merchant-override-card.tsx:264 | "The last month it applies to is {month}." | KEEP | Date hint preventing a mistake. |
| components/merchant-override-card.tsx:288 | "Cancelling deletes an override that never applied to a committed month. One that has must be ended instead." | KEEP | Destructive action. |
| components/merchant-override-card.tsx:446 | "The owner's side: the owner keeps their rate less the override. The company's share: the owner keeps their full rate…" | KEEP | Override funding. |
| components/merchant-override-card.tsx:454 | `overrideExample(...)` / problem | KEEP | Money example / validation. |
| components/merchant-override-card.tsx:471 | "{month} is the latest month committed for this MID, so an override can start from {month}. An earlier month is fixed with an adjustment." | KEEP | Committed months. |
| components/merchant-override-card.tsx:527 | "A percent of the full residual paid to a named person, the owner's manager by default. It can be at most this merchant's rate… | KEEP | QUESTION: overrides (keep rule), but its funding sentence repeats the "Paid from" hint at :446 verbatim in substance; could drop that sentence from the intro. |
| components/merchant-override-card.tsx:537 | "In force: …" / "No override in force this month." | KEEP | Data. |
| components/merchant-override-card.tsx:544 | "This merchant has no MID, so no residual can carry an override. Add the MID first." | KEEP | Blocking state. |
| components/merchant-share-card.tsx:137 | share split problem / hint | KEEP | Split validation. |
| components/merchant-share-card.tsx:194 | share months | KEEP | Data. |
| components/merchant-share-card.tsx:233 | "The last month it pays is {month}." | KEEP | Date hint. |
| components/merchant-share-card.tsx:257 | "Cancelling deletes a share that never applied to a committed month…" | KEEP | Destructive action. |
| components/merchant-share-card.tsx:380 | "{month} is the latest month committed… An earlier month is corrected below instead." | KEEP | Committed months. |
| components/merchant-share-card.tsx:501 | "For a share agreed after its month was paid. The committed month is not edited: two adjustment lines are posted…" | KEEP | Paid months / adjustments. |
| components/merchant-share-card.tsx:572 | "This will post to {month}: an adjustment paying {partner}…" | KEEP | Irreversible confirm. |
| components/merchant-share-card.tsx:631 | "Two reps can divide this account's rep side, the merchant's rate ({n}%), and the signer is the merchant's owner…" | KEEP | Splits. |
| components/merchant-share-card.tsx:640 | "This merchant has no MID, so no residual can match a share on it. Add the MID first." | KEEP | Blocking state. |
| components/merchant-share-card.tsx:645 | "Not shared." | KEEP | Data. |
| components/marketing-library.tsx:35 | default "No marketing materials yet." | KEEP | Short empty state. |
| components/marketing-panel.tsx:57 | "No marketing materials have been published yet. An admin adds them from the library." | SHORTEN | A rep can't act on it → "No marketing materials yet." |
| components/marketing-panel.tsx:67 | "Nothing sent to this lead yet." | KEEP | Short empty state. |
| components/marketing-material-actions.tsx:244 | "Logged as emailed. No email was sent — sending is not built yet." | KEEP | Required by CLAUDE.md ("Email" must say it sends nothing). |
| components/marketing-material-admin-row.tsx:181 | "No file — re-publish it" | KEEP | Status + fix. |
| components/marketing-material-upload.tsx:177 | "Any file type, up to 50 MB." / "Give it a category and a title first." + "Every rep can read anything published here, so nothing confidential belongs in the library." | KEEP | Size limit, validation, confidentiality warning (now the only copy once the manage subtitle goes). |
| components/new-proposal.tsx:78 | "Choose the lead or merchant this proposal is for, or type a customer name." / "Choose the rep this proposal is for." | KEEP | Validation. |
| components/new-proposal.tsx:260 | "No matching lead or merchant." | KEEP | Empty state. |
| components/proposal-builder.tsx:308 | `targetProblem` | KEEP | Validation. |
| components/proposal-lines.tsx:20 | "No line items recorded." | KEEP | Data/empty. |
| components/proposal-view.tsx:91 | "Version {n} of {m}" | KEEP | Data. |
| components/proposal-view.tsx:218 | "Proposals are never edited in place. Revising one saves a new version and leaves the old one exactly as it was, with the prices it was sent… | SHORTEN | → "Revising saves a new version; earlier versions keep the prices they were sent at." |
| components/quote-store.tsx:242 | "Nothing in the catalog can go on a proposal yet. An admin adds devices, with a list price, under Products." | SHORTEN | → "No devices in the catalog yet. An admin adds them under Products." |
| components/quote-store.tsx:247 | "No devices match that. Clear the search or the filters." | KEEP | One-line empty state with next step. |
| components/quote-store.tsx:308 | "Nothing added yet. Add a device above, and anything that fits it will appear underneath." | SHORTEN | → "Add a device above." |
| components/quote-store.tsx:438 | "Prices are taken from the catalog when the proposal is saved." | KEEP | Money (price lock). |
| components/record-proposals.tsx:48 | "No proposals for this lead/merchant yet." | KEEP | Short empty state (New proposal button beside it). |
| components/quote-proposal-document.tsx:106 | "Version {n} of {m} · {date} · {status}" | KEEP | Printed document. |
| components/quote-proposal-document.tsx:119 | "Superseded — version {n} is the current one. This sheet is a record of an earlier offer." | KEEP | Printed document. |
| components/quote-proposal-document.tsx:266 | "Tapswipe — hardware proposal, version {n}, dated {date}. Prices as quoted on that date." | KEEP | Printed document. |

### Visual weight (sales)

- app/(app)/leads/[id]/page.tsx:295-302 — the Pipeline section's "Next follow-up" and "Stage" fields repeat what the header already shows ("Follow up {date}" + stage badge, :238-252) — drop both fields from the section.
- app/(app)/ghost-sheets/[id]/page.tsx:141 — h2 "Convert" sits directly above a "Convert to lead" button (double heading) — drop the h2. Same at :134: h2 "Converted lead" above a "View lead" button — drop the h2 (or move "View lead" into the PageHeader action).
- app/(app)/merchants/[id]/(tabs)/page.tsx:32-43 — Overview's MID, Processor and Agent fields repeat the header line just above (MID, processor, "Owner:" in layout.tsx:67-78) — drop them from Overview. QUESTION: Overview is also what a phone shows; keep if the owner wants it complete.
- components/merchant-override-card.tsx:523 — h2 "Override" with icon on the Overrides tab repeats the tab label — drop the h2 on the tab (e2e merchant-override.spec.ts:297 only asserts its absence for a rep, so still passes).
- components/record-proposals.tsx:38 — h2 "Proposals" on the merchant Proposals tab repeats the tab label — add a prop to hide the heading on the tab, keeping the "New proposal" button (on the lead page it stays). e2e quote-store.spec.ts:475 is an absence check, still passes.
- components/merchant-form.tsx:217 — the Location fieldset is a bordered box (`rounded-lg border p-4`) inside the Card — drop the border and padding and use the plain legend, as lead-form's sections do.
- app/(app)/proposals/[quoteGroupId]/page.tsx:79 — the link text "Lead: {customer_name}" repeats the h1 just above — make it "View lead" / "View merchant". e2e proposals.spec.ts:169 asserts the link name `Lead: ${leadName}`.
- app/(app)/proposals/page.tsx:117 — an extra `overflow-x-auto` div around `<Table>`, which already scrolls inside its own bordered card (components/ui/table.tsx:14) — remove the wrapper (markup only, no look change).
- app/(app)/merchants/[id]/print/page.tsx:104-127 — on screen, the DBA appears as the h1 and again as the document's h2 straight below. The document is output, so leave it. Removing the muted subtitle (:107) is enough.
- app/(app)/dashboard/page.tsx:325 — a role pill ("admin"/"agent") under "Welcome back". It's decorative and tells the user nothing new. QUESTION: remove.

### Tests referencing REMOVE/SHORTEN copy

- "To change this merchant, contact an admin." (layout.tsx:80, REMOVE) — e2e/merchant-location.spec.ts:121 (test title), :124 (`toBeVisible`, must change), :155 (`toHaveCount(0)` for admin, still passes but becomes meaningless).
- "Your own work. Not affected by the rep filter above." (dashboard/page.tsx:152, SHORTEN) — e2e/lead-board.spec.ts:188 (`getByTestId("tasks-own-work").toHaveText(...)`, exact text; keep the testid on the new line, and for a rep the element will no longer exist).
- Visual-weight item "Lead: {name}" link — e2e/proposals.spec.ts:169.
- followup-reconcile "Follow-up matches the earliest open task" (QUESTION KEEP) — e2e/followups.spec.ts:216, only if the owner chooses to remove it.
- No e2e/ or tests/ match for any other REMOVE/SHORTEN copy. I checked exact substrings and case-insensitive fragments: leads/ghost/merchants/marketing/manage/proposals/import subtitles, lead-form and ghost-sheet-form CardDescriptions, the lost-reason hint, the ghost notes hint, "Creates a lead in", the city search description, the merchant-form description, "selection clears", the missing-location paragraph, the manage empty state and footnote, the marketing-panel empty state, the proposal-view footnote, both quote-store empty states, and "laid out for printing". The `merchant-missing-location` and `owner-processor-note` testids (merchant-location.spec.ts:36/77/89, merchant-owner.spec.ts:72 `toContainText("Admin menu")`) sit on KEEP text.

### Counts

REMOVE 12, SHORTEN 13, KEEP 97 (4 of the KEEP rows are QUESTION rows).

## Operations (pre-apps, tickets, notes, tasks, documents)

| File:line | Text (quote; truncate >140 chars with …) | Verdict | Reason (one line; for SHORTEN include → "new text") |
| --- | --- | --- | --- |
| app/(app)/pre-apps/page.tsx:170 | "Merchant applications. Agents see their own; admins see the whole company and land on what needs review." | REMOVE | Restates the title and explains how the page works. |
| app/(app)/pre-apps/page.tsx:83-84 | "No pre-apps yet." / "No {filter} pre-apps." | KEEP | Already one short empty-state line. |
| app/(app)/pre-apps/page.tsx (bulk) | "Could not load pre-apps: …", "Loading pre-apps…" | KEEP | Error and loading status. |
| app/(app)/pre-apps/blank-form/page.tsx:51-54 | "Print this for a merchant to fill in by hand, then enter it as a pre-app afterwards." | REMOVE | Screen-only chrome (print:hidden) explaining the page; the title and Print button say it already. |
| app/(app)/pre-apps/blank-form/page.tsx:73-77 | "Please complete in ink. Leave blank anything that does not apply — the checklist on the last page shows what has to be filled in…" | KEEP | Printed customer-facing form body. |
| app/(app)/pre-apps/blank-form/page.tsx:91-94 | "Attach a further sheet for any additional owners. At least one owner must hold 51% or more." | KEEP | Printed form body; ownership rule. |
| app/(app)/pre-apps/blank-form/page.tsx:105-107 | "Everything below is checked again when the application is entered." | KEEP | Printed form body. |
| app/(app)/pre-apps/blank-form/page.tsx:205, 222-226 | Field hints, e.g. "(two-letter code)", "(MM/DD/YYYY)" and the hints from lib/pre-app-form-fields.ts | KEEP | Format hints on the printed form. |
| app/(app)/pre-apps/blank-form/page.tsx:323-327 | "These values are encrypted once entered and are stored separately from the rest of the application. Keep this sheet secure…" | KEEP | How sensitive data is handled; printed form. |
| app/(app)/pre-apps/blank-form/page.tsx:338-342 | "The business's EIN, or the SSN it files under if EIN type is ticked SSN. Write it here even if it is also an owner's SSN…" | KEEP | Tax ID format guidance; printed form. |
| app/(app)/pre-apps/blank-form/page.tsx:354-357 | "Enter both — the routing and account numbers are stored as a pair, and one without the other cannot be submitted." | KEEP | Banking format rule; printed form. |
| app/(app)/pre-apps/[id]/page.tsx:121 | subtitle = legal business name | KEEP | Data. |
| app/(app)/pre-apps/[id]/page.tsx:141-142 | "Submitted for review — only an admin can change it now." | KEEP | Says the submitted record is locked. |
| app/(app)/pre-apps/[id]/page.tsx:143-144 | "Declined — reopen it below to make changes and submit again." | KEEP | Status plus the one way back; short. |
| app/(app)/pre-apps/[id]/page.tsx:145-146 | "Approved, and no longer editable. Its merchant record carries on from here." | SHORTEN | Locked state stays; the merchant pointer is repeated in the Approved callout below → "Approved — no longer editable." |
| app/(app)/pre-apps/[id]/page.tsx:158-161 | "Declined" / "Previously declined" + decline reason | KEEP | Status and data (the reason). |
| app/(app)/pre-apps/[id]/page.tsx:163-165 | "This note clears when the pre-app is submitted again." | REMOVE | Explains how the banner works; the "Previously declined" heading already covers it. |
| app/(app)/pre-apps/[id]/page.tsx:179-182 | "The merchant created from this application is not linked to it. Approvals only started recording the link recently." | SHORTEN | The second sentence is build history → "The merchant created from this application is not linked to it." |
| app/(app)/pre-apps/[id]/page.tsx:184-194 | "Merchant {dba} was created from this. Its details were copied across at approval — editing this application does not change it." | KEEP | REVIEW: an admin can still edit an approved pre-app; this is the only warning that the merchant will not follow the edit. |
| app/(app)/pre-apps/[id]/page.tsx (bulk) | "Loading…" | KEEP | Loading status. |
| app/(app)/pre-apps/new/page.tsx, [id]/edit/page.tsx (bulk) | "Loading…" only | KEEP | No prose otherwise. |
| components/pre-app-create-form.tsx:113-116 | CardDescription "Just enough to create the application. Everything else is filled in afterwards and saved as you go." | REMOVE | Explains how the page works; two fields and "Create and continue" make it clear. |
| components/pre-app-create-form.tsx:176-181 | "You don't have access to create that pre-app." / "Both a DBA name and a legal business name are required." / "Something went wrong." | KEEP | Errors. |
| components/pre-app-decision.tsx:116-120 | "Reopening returns this pre-app to draft so it can be corrected and submitted again. The reason above stays on file until it is resubmitted." | REMOVE | Third telling on one page: the header sentence ("reopen it below…"), the panel title and the "Reopen as draft" button already say it. |
| components/pre-app-decision.tsx:144-147 | "This pre-app is waiting on you. Approving creates the merchant; declining sends it back to the rep with a reason." | REMOVE | The approve confirm (167-172) and the decline field (195-198) repeat these consequences where they matter. |
| components/pre-app-decision.tsx:167-172 | "Approving creates an active merchant in {rep}'s book, carrying this pre-app's split across, and records both in the audit log. It cannot be undone." | KEEP | Consequence of an irreversible action; split. |
| components/pre-app-decision.tsx:196-198 | "The rep sees this, and it is required." | SHORTEN | "Required" is enforced by the disabled button and its hint → "The rep sees this." |
| components/pre-app-decision.tsx:205 | placeholder "Bank statements are for a different legal entity — need three months for Dot's Diner LLC." | KEEP | An example of a reason the rep can act on (QUESTION: placeholder could go if placeholders are in scope). |
| components/pre-app-decision.tsx:232-234 | "Add a reason to enable this." | KEEP | Validation for a destructive action. |
| components/pre-app-decision.tsx (bulk) | RPC error messages shown verbatim | KEEP | Errors. |
| components/pre-app-sensitive-data.tsx:189-194 | "Encrypted, and shown as the last four only. [admin:] Show reveals one value, records that you did, and hides it again after N seconds…" | KEEP | Sensitive data handling; the reveal is audited. |
| components/pre-app-sensitive-data.tsx:250-252 | "The tax ID on file is an {type}, but EIN type says {einType}." | KEEP | Validation warning. |
| components/pre-app-sensitive-data.tsx (bulk) | "Not on file", "On file", masked last four, "Loading…", load/reveal errors | KEEP | Data, status and errors. |
| components/pre-app-summary.tsx:93 | "Set from the rep's rate at submit" | KEEP | Split. |
| components/pre-app-summary.tsx:132-134 | "No owners recorded yet. At least one owner holding 51% or more is required before this can be submitted." | SHORTEN | Empty state cut to one line → "No owners yet. One must hold 51% or more to submit." |
| components/pre-app-summary.tsx:216-217 | "No terminal details recorded yet." | KEEP | One short empty line. |
| components/pre-app-summary.tsx:260 | "None selected." | KEEP | Data. |
| components/pre-app-wizard-shell.tsx:200 | subtitle "Pre-app #{id} · changes save as you go." | SHORTEN | The autosave explanation duplicates the "Saving…/Saved just now" status line at the foot of the page → "Pre-app #{id}" |
| components/pre-app-wizard-shell.tsx:208-221 | "This pre-app is {status}. You're editing it as an admin and changes are saved immediately. [approved:] They will not reach the merchant…" | KEEP | Editing a submitted/approved record; the changes don't sync to the merchant (split). |
| components/pre-app-wizard-shell.tsx:253, 311, 358, 377, 366 | "· N missing", title "Fix the highlighted fields to continue", "Saving…", "Saved {time}", save error | KEEP | Data, validation and status. |
| components/masked-input.tsx | (no user-facing text) | — | Nothing to audit. |
| components/pre-app-steps/business-step.tsx:311-312 | "The rep's rate, set by an admin. It is copied onto the application when it is submitted." / "Copied from the rep's rate when this was submitted." | KEEP | Split / pay. |
| components/pre-app-steps/business-step.tsx:123,134,145,162,190 | placeholders "615-555-1234", "https://", "37201" | KEEP | Format hints. |
| components/pre-app-steps/business-step.tsx:84, 589-597 | "This pre-app is no longer editable…", "This pre-app is no longer a draft…", "That value is outside the range…", etc. | KEEP | Errors. |
| components/pre-app-steps/owners-step.tsx:186-189 | "Every field marked * is required for every owner before this application can be submitted." | REMOVE | Explains the * convention; each * has a "Required to submit" tooltip and the Review step lists what's missing. |
| components/pre-app-steps/owners-step.tsx:193-196 | "No owners yet. At least one owner holding 51% or more is required before this application can be submitted." | SHORTEN | Empty state, one line saying what to do → "No owners yet. Add one — at least one must hold 51% or more." |
| components/pre-app-steps/owners-step.tsx:369 | "Total ownership: N%" | KEEP | Data. |
| components/pre-app-steps/owners-step.tsx:375-377 | "One owner must hold at least 51% before this can be submitted." | KEEP | Validation. |
| components/pre-app-steps/owners-step.tsx (bulk) | placeholders "51", "615-555-1234", "37201"; row errors | KEEP | Format hints and errors. |
| components/pre-app-steps/terminal-step.tsx:160-161 | "The RP password is entered on the Sensitive data step — it is encrypted and never stored alongside these fields." | KEEP | Sensitive data handling; tells the rep where the field went (QUESTION: could shorten to "The RP password goes on the Sensitive data step."). |
| components/pre-app-steps/terminal-step.tsx (bulk) | save errors | KEEP | Errors. |
| components/pre-app-steps/profile-step.tsx:88-89, 111-112 | legends "How the card is read — must total 100", "Whether the card is present — must total 100" | KEEP | Format rule in the legend. |
| components/pre-app-steps/profile-step.tsx:156-159 | "Not checked against any total — these describe the card-not-present share rather than standing alongside it." | REMOVE | Repeats the legend "Breakdown — informational". |
| components/pre-app-steps/profile-step.tsx:175-177 | "Leave both blank if this split isn't known yet." | REMOVE | Shown twice on the step, and only says an optional field can be left blank (card mix, not pay split); render nothing when the pair is empty. |
| components/pre-app-steps/profile-step.tsx:182-184 | "Total: N% — must be 100 before this can be submitted." | KEEP | Data and validation. |
| components/pre-app-steps/secrets-step.tsx:177-182 | "These values are encrypted before they are stored and are held in separate tables that no browser can read or write directly. They are not saved as you type…" | KEEP | Encryption and handling; also the only step without autosave. |
| components/pre-app-steps/secrets-step.tsx:110 | "Could not read what is on file. The encryption key may not be configured." | KEEP | Error. |
| components/pre-app-steps/secrets-step.tsx:189-191 | "Choose the EIN type (EIN or SSN) on the Business step first — it decides which number goes here." | KEEP | Tax ID format precondition. |
| components/pre-app-steps/secrets-step.tsx:211-212, 255, 286 | "Nine digits, as 12-3456789, not starting 00." / "Nine digits, as 123-45-6789…" / "Nine digits." | KEEP | Validation and format. |
| components/pre-app-steps/secrets-step.tsx:224 | "Add an owner first — an SSN is stored against a specific owner." | KEEP | Short next-step empty state; SSN. |
| components/pre-app-steps/secrets-step.tsx:315 | "Routing and account number are stored together — enter both." | KEEP | Validation for the banking pair. |
| components/pre-app-steps/secrets-step.tsx:349 | "Nothing new to save." | KEEP | Status next to the disabled button. |
| components/pre-app-steps/secrets-step.tsx:364 | "Saved and cleared from this page." | KEEP | Sensitive data handling status. |
| components/pre-app-steps/secrets-step.tsx:398-400 | "The tax ID on file is an {type}, but EIN type says {einType}. Enter the {einType}." | KEEP | Validation. |
| components/pre-app-steps/secrets-step.tsx (bulk) | "On file." / "{label}: on file — ····1234." / placeholders "123-45-6789", "021000021", "000123456789"; save errors | KEEP | Data, format hints and errors. |
| components/pre-app-steps/review-step.tsx:113-115 | "Everything below is checked again on the server when you submit." | REMOVE | Explains how the page works. |
| components/pre-app-steps/review-step.tsx:133-144 | "Submitted by {name} · {LLC}" / "Rep split X% · Company Y%, copied from the rep's profile when this is submitted." | KEEP | Split. |
| components/pre-app-steps/review-step.tsx:152 | "This pre-app looks complete and is ready to submit." | KEEP | Status. |
| components/pre-app-steps/review-step.tsx:158-174 | "N things are missing before this can be submitted:" + blocker list | KEEP | Validation (asserted in e2e/pre-app-wizard.spec.ts:135). |
| components/pre-app-steps/review-step.tsx:183-184 | "Could not load the list of what is still missing. Submitting checks everything regardless." | KEEP | Error. |
| components/pre-app-steps/review-step.tsx:202-204 | "Clear the list above to enable this." | REMOVE | Repeats the missing list header right above it. |
| components/pre-app-steps/review-step.tsx:207-210 | "Submitting on a rep's behalf leaves the pre-app with them — it does not move into your book." | KEEP | Admin only; whose book it lands in (pay). |
| components/pre-app-steps/review-step.tsx:232-241 | "This pre-app is {status}, so there is nothing to submit here. [declined:] It was declined because: … Reopening it returns it to draft." | KEEP | Status and frozen state. |
| app/(app)/support-tickets/page.tsx:200 | "Open tickets first. Agents see their own; admins see all." | REMOVE | Explains sorting and visibility; how the page works. |
| app/(app)/support-tickets/page.tsx:104-107 | "No support tickets yet." / "No {filter} tickets." | KEEP | Short empty state. |
| app/(app)/support-tickets/page.tsx (bulk) | "Could not load tickets: …", "Loading tickets…" | KEEP | Error and status. |
| app/(app)/support-tickets/[id]/page.tsx:125-127 | "Opened {date}" | KEEP | Data. |
| app/(app)/support-tickets/[id]/page.tsx:134-136 | "No detail was recorded when this ticket was opened." | KEEP | One short empty line. |
| app/(app)/support-tickets/[id]/page.tsx:187 | "Could not load replies: …" | KEEP | Error. |
| app/(app)/support-tickets/new/page.tsx, [id]/edit/page.tsx | "Loading…" only | KEEP | No prose. |
| components/support-ticket-form.tsx:186 | CardDescription "You can only edit tickets you opened." | REMOVE | Access-rule prose that tells the rep nothing on a page they could already open (and it's wrong for admins). |
| components/support-ticket-form.tsx:187 | CardDescription "This ticket will be filed under your own name." | REMOVE | Low-value how-it-works prose. |
| components/support-ticket-form.tsx:216 | placeholder "What happens, when it started, and anything already tried." | KEEP | Prompts a useful report (QUESTION: placeholder could go if placeholders are in scope). |
| components/support-ticket-form.tsx:274-277 | "Closed, and closing cannot be undone. Other fields here can still be corrected." | KEEP | Irreversible state. |
| components/support-ticket-form.tsx:295-298 | "Closing is done from the ticket itself — it is permanent, so it asks first." | SHORTEN | Non-obvious that Closed isn't in the dropdown; "permanent" is stated in the close confirm → "Close a ticket from its own page." |
| components/support-ticket-form.tsx:323-325 | "No merchants in your book yet — leave this as it is." | REMOVE | The select's only option is already "Not about a specific merchant". |
| components/support-ticket-form.tsx (bulk) | "That ticket could not be updated. It may no longer be yours.", "Something went wrong saving." | KEEP | Errors. |
| components/support-ticket-close.tsx:90-94 | "This ticket is closed for good — closing cannot be undone. The conversation below stays readable. If it turns out more is needed, open…" | SHORTEN | Keeps the irreversible fact and the next step → "Closed for good. If more is needed, open a new ticket." |
| components/support-ticket-close.tsx:105-108 | "Closing takes the ticket out of the open queue. It stays readable, with its replies, under the Closed filter." | KEEP | QUESTION: describes an irreversible action before its confirm, which states the consequence again, so it could go. |
| components/support-ticket-close.tsx:121-125 | "This is permanent. A closed ticket cannot be reopened by anyone, including an admin — if the problem comes back, it needs a new ticket." | KEEP | Confirmation consequence. |
| components/support-ticket-close.tsx:70 | "That ticket could not be closed. It may no longer be yours." | KEEP | Error. |
| components/ticket-replies-panel.tsx:99-102 | "No replies yet. Anyone who can see this ticket will see what you write here." | SHORTEN | Empty state, one line → "No replies yet." |
| components/ticket-replies-panel.tsx:164 | placeholder "Write a reply. Replies cannot be edited afterwards." | KEEP | Says the reply can't be edited afterwards. |
| components/ticket-replies-panel.tsx (bulk) | "{author} · {date}", "Support", "Delete this reply?", errors | KEEP | Data, confirmation and errors. |
| app/(app)/notes/page.tsx:113 | "Notes across every lead, merchant, pre-app and ghost sheet, newest first. Agents see their own; admins see all. Notes cannot be edited…" | REMOVE | Restates the title and explains how the page works; this page has no composer, so the can't-edit note doesn't apply here. |
| app/(app)/notes/page.tsx:95 | "No notes yet. Add one from a lead, merchant, pre-app or ghost sheet." | KEEP | One empty line saying what to do next. |
| app/(app)/notes/page.tsx:99-102 | "Showing the N most recent notes. Older ones stay on their record." | KEEP | Count, and says the list is cut off. |
| app/(app)/notes/page.tsx (bulk) | "Could not load notes: …", "Loading notes…" | KEEP | Error and status. |
| components/notes-panel.tsx:109 | placeholder "What happened, in your own words. Notes cannot be edited afterwards." | SHORTEN | Keep the can't-edit fact → "Notes cannot be edited afterwards." |
| components/notes-panel.tsx:125 | "No notes yet." | KEEP | Short empty state. |
| components/notes-panel.tsx (bulk) | "{author} · {date}", "Unknown author", "Delete this note?", errors | KEEP | Data, confirmation and errors. |
| app/(app)/tasks/page.tsx:85 | "Tasks across every lead, merchant, pre-app and ghost sheet. Agents see their own; admins see all." | REMOVE | Restates the title and explains how the page works. |
| app/(app)/tasks/page.tsx:41-48 | "No tasks yet. Add one from a lead, merchant, pre-app or ghost sheet." / "Nothing completed yet." / "Nothing overdue." / "No open tasks." | KEEP | One short empty line each. |
| app/(app)/tasks/page.tsx:67-70 | "Showing N tasks. Narrow the filter, or work from the record itself." | KEEP | Count, and says the list is cut off. |
| app/(app)/tasks/page.tsx (bulk) | "Could not load tasks: …", "Loading tasks…" | KEEP | Error and status. |
| components/tasks-index-table.tsx (bulk) | "No due date", "Overdue — {date}", aria "Mark … complete", errors | KEEP | Data, aria text and errors. |
| components/tasks-panel.tsx:139 | placeholder "Call back about pricing" | KEEP | Short example. |
| components/tasks-panel.tsx:166 | "No tasks yet." | KEEP | Short empty state. |
| components/tasks-panel.tsx (bulk) | "Due {date} · {author}", "Overdue — due …", "No due date", "Delete this task?", errors | KEEP | Data, confirmation and errors. |
| app/(app)/documents/page.tsx:79 | "Company policies, agreements, forms and guides, published by the office. View, download or print any of them." | REMOVE | The same pattern as the Marketing example: describes the page and its buttons. |
| app/(app)/documents/page.tsx:68 | "No documents have been published yet." | KEEP | One short empty line. |
| app/(app)/documents/page.tsx:44 | "Could not load the library. Refresh the page to try again." | KEEP | Error. |
| app/(app)/documents/manage/page.tsx:95 | "Add, rename, recategorise and delete. Everything here is visible to every active rep." | REMOVE | The first half lists the page's buttons; the visibility half is repeated in the upload form's hint (business-document-upload.tsx:170). |
| app/(app)/documents/manage/page.tsx:58-60 | "One document has no file behind it — its upload did not finish. Delete it and publish the file again." (+ plural) | KEEP | Warning with a count. |
| app/(app)/documents/manage/page.tsx:67-70 | "Nothing published yet. The form above puts the first one in front of every rep." | SHORTEN | Empty state, one line → "Nothing published yet." |
| app/(app)/documents/manage/page.tsx:41 | "Could not load the library. Refresh the page to try again." | KEEP | Error. |
| components/business-document-upload.tsx:167-169 | "Any file type, up to {50 MiB limit}." / "Give it a category and a title first." | KEEP | Size limit, and why the file input is disabled. |
| components/business-document-upload.tsx:170-171 | "Every active rep can read anything published here. Merchant paperwork (voided checks, IDs, statements) does not belong in the CRM at all." | KEEP | Who can see it; a compliance rule on sensitive merchant documents. |
| components/business-document-upload.tsx:138 | placeholder "Chargeback policy" | KEEP | Short example. |
| components/business-document-upload.tsx (bulk) | "Publishing…", START/PUT fallback errors | KEEP | Status and errors. |
| components/business-document-admin-row.tsx (bulk) | "Delete for every rep?", "No file — publish it again" badge, file name · size · "Added {date}", errors | KEEP | Confirmation, status, data and errors. |
| components/business-document-library.tsx (bulk) | default "No documents yet.", file name · size · date, category headings | KEEP | Empty state and data. |
| components/business-document-actions.tsx (bulk) | "Could not open that document. Try again in a minute.", "Opening…", aria labels | KEEP | Error, status and aria text. |

### Visual weight (operations)

- app/(app)/pre-apps/[id]/page.tsx:177 — In the Approved callout, the bold "Approved" heading repeats the "approved" StatusBadge in the page title and the header's "Approved — no longer editable" → drop the `<p className="font-medium">Approved</p>` line and keep the merchant sentence.
- app/(app)/pre-apps/[id]/page.tsx:158-160 — On a declined pre-app, the bold "Declined" callout heading is the third "declined" on screen (badge, header sentence, callout) → show the heading only for "Previously declined" (draft), and let the declined state show just the reason.
- components/pre-app-decision.tsx:115-133 + 252-253 — Once the paragraph is removed, the Reopen panel is a bordered box with an h2 "Reopen" around one "Reopen as draft" button → drop the Panel box and h2 for the declined case and render the button alone.
- components/pre-app-steps/review-step.tsx:112 and 231 — The h2 "Review & submit" repeats the active step button "Review & submit" in the wizard nav → remove the h2 (and its wrapper div once the line under it goes).
- components/pre-app-steps/review-step.tsx:147 + 196 — An empty `<div className="border-t pt-6" />` divider, then another `border-t pt-4` above the submit button: two rules around one callout → remove the empty divider at 147.
- components/pre-app-steps/secrets-step.tsx:177 — The intro paragraph sits in a `rounded-md border border-dashed p-4` box → drop the dashed border and padding; keep the text as a plain muted paragraph.
- components/pre-app-steps/owners-step.tsx:193 — The empty state is a dashed bordered box → a plain muted line like the other empty states.
- components/pre-app-steps/profile-step.tsx:162-166 — The fieldset legend "Notes" sits directly over a field labelled "Notes" (a double heading) → drop the legend and fieldset wrapper, or the field label.
- components/support-ticket-close.tsx:100-101 — A bordered box with h2 "Close this ticket" around a single "Close ticket" button; the heading repeats the button → drop the h2 at rest (keep the box only once the confirm step shows, or drop it entirely).
- components/support-ticket-close.tsx:85-89 — The closed state's bordered box with a lock icon and h2 "Closed" repeats the "closed" StatusBadge in the page header → drop the h2 and keep the one shortened sentence.
- components/pre-app-wizard-shell.tsx:208 — Fine as is; `<strong>` on the status is data. No change.
- Card-wrapped forms (pre-app-create-form.tsx:110, support-ticket-form.tsx:181) are the page's only heading (these pages have no PageHeader), so this isn't nesting → no change.

### Tests referencing REMOVE/SHORTEN copy

I grepped `e2e/` and `tests/` case-sensitively and case-insensitively, with the full strings and with distinctive fragments: "Merchant applications", "fill in by hand", "no longer editable", "carries on from here", "This note clears", "recording the link", "not linked to it", "copied across", "was created from this", "Just enough", "Reopening returns", "on file until", "waiting on you", "The rep sees this", "No owners recorded", "No owners yet", "save as you go", "Every field marked", "any total", "Leave both blank", "checked again on the server", "Clear the list above", "Open tickets first", "tickets you opened", "your own name", "from the ticket itself", "in your book yet", "closed for good", "link back to this one", "No replies yet", "can see this ticket", "in your own words", "across every", "Company policies", "published by the office", "download or print", "recategorise", "Nothing published yet", "first one in front", "Review & submit", "Close this ticket", "takes the ticket out", plus `Pre-app #`. I also checked the unit tests that read component source (tests/unit/pre-app-secret-reveal.test.ts, pre-app-required.test.ts).

- **No spec or test asserts on any REMOVE or SHORTEN copy.** The only hits are unrelated: "recategorise" appears only in test titles and comments (e2e/business-documents.spec.ts:22,155; tests/live/business-documents.test.ts:153; tests/rls/business-documents.test.ts:184), not in the page subtitle.
- Assertions near these edits that must stay green (all KEEP copy):
  - e2e/pre-app-wizard.spec.ts:135 asserts "`${n} things are missing before this can be submitted:`" (review-step.tsx:158-160).
  - e2e/qa/pre-app-secret-reveal.spec.ts:47 and e2e/qa/pre-app-tax-id.spec.ts:117 find `getByRole("region", { name: "Sensitive data" })`, which depends on the h2 `#sensitive-data-heading` in pre-app-sensitive-data.tsx:186.
  - e2e/qa/pre-app-secret-reveal.spec.ts:202 finds the heading "Pre-Apps" (exact); removing the subtitle doesn't touch it.
  - e2e/qa/pre-app-tax-id.spec.ts:90,134 click the button "Encrypt & save".
- Visual-weight item to re-check: removing the h2 "Review & submit" (review-step.tsx:112). No test targets that heading by role, but the wizard nav button with the same name stays.

### Counts

- REMOVE: 19
- SHORTEN: 11 (12 drafted; one became KEEP on review)
- KEEP: 92 rows (includes the bulk data/error/status summary rows; about 60 are individual prose rows; the masked-input "nothing to audit" row is not counted)
- QUESTION rows: 4 (pre-app-decision.tsx:205 placeholder, terminal-step.tsx:160-161, support-ticket-form.tsx:216 placeholder, support-ticket-close.tsx:105-108)

## Payouts (non-month pages)

| File:line | Text (quote; truncate >140 chars with …) | Verdict | Reason |
| --- | --- | --- | --- |
| **app/(app)/payouts/page.tsx** | | | |
| app/(app)/payouts/page.tsx:351 | "Residual income by period, per merchant. Imported from the processor's monthly report." (PageHeader subtitle) | REMOVE | Restates the title and describes where the data comes from; no consequence for pay. |
| app/(app)/payouts/page.tsx:267-270 | "Until a month is marked paid it can be replaced (upload the corrected file) or deleted. Once paid, it is corrected with an adjustment." | KEEP | Paid months / replace / delete rules. (The Mark paid confirmation repeats the second half, but only after a click; money rule wins.) |
| app/(app)/payouts/page.tsx:73-75 | "No residuals have been imported yet." / "You have no residuals recorded yet." (empty state) | KEEP | Already one short line. |
| app/(app)/payouts/page.tsx:61-63, 239-241 | "Could not load payouts: …" / "Could not load the processor months: …" | KEEP | Error messages. |
| app/(app)/payouts/page.tsx:183 | aria-label "{period} — {n} with no figure" | KEEP | Screen-reader label. |
| app/(app)/payouts/page.tsx:363 | "Loading payouts…" | KEEP | Loading status. |
| app/(app)/payouts/page.tsx (bulk) | StatCards (Periods, Total payout, Lines with no figure), "{n} with no figure" / "complete" badges, money cells, file names | KEEP | Pure data/status. |
| **app/(app)/payouts/import/page.tsx** | | | |
| app/(app)/payouts/import/page.tsx:133 | "One file per processor and month. Nothing is added to the ledger until every row of a batch is accepted, so an import can wait here while its merchants are set up." | SHORTEN | Ledger rule and one-file-per-month rule prevent a mistake; the "can wait here while…" clause is how-the-page-works → "One file per processor and month. Nothing reaches the ledger until every row is accepted." |
| app/(app)/payouts/import/page.tsx:65-67 | "No residual reports have been uploaded yet." (empty state) | KEEP | Already one short line; the upload form sits directly above. |
| app/(app)/payouts/import/page.tsx:50-52 | "Could not load imports: …" | KEEP | Error message. |
| app/(app)/payouts/import/page.tsx:138 | "Loading imports…" | KEEP | Loading status. |
| app/(app)/payouts/import/page.tsx (bulk) | Status badges, row counts, uploaded/committed dates (muted), processor, month | KEEP | Pure data. |
| **app/(app)/payouts/import/[batchId]/page.tsx** | | | |
| app/(app)/payouts/import/[batchId]/page.tsx:244-246 | "{processor} · {month} · Uploaded {date}" (PageHeader subtitle) | KEEP | Carries data. |
| app/(app)/payouts/import/[batchId]/page.tsx:263-277 | "This file replaces import #N." + "Committing it removes every line that import wrote for {processor} {month} and writes these instead. It is refused if the month…" | KEEP | Replace consequence (destructive on commit), paid-month rule. |
| app/(app)/payouts/import/[batchId]/page.tsx:283-292 | "Replaced by import #N. Its lines were removed when that one was committed; the file is kept." | KEEP | Replace status/consequence. |
| app/(app)/payouts/import/[batchId]/page.tsx:298-301 | "This month's lines from this import were deleted. The file is kept." | KEEP | Destructive-action status. |
| app/(app)/payouts/import/[batchId]/page.tsx:307-314 | "This import was started before the processor and month were chosen at upload." + "It cannot be read again or committed. Abandon it and upload the file again." | KEEP | Residual-import refusal; says what to do. |
| app/(app)/payouts/import/[batchId]/page.tsx:320-324 | "This import has no rows." + "The upload or the read did not finish. Try "Read again" — if the file never arrived, abandon this import and upload it afresh." | KEEP | Residual-import failure state with next step. |
| app/(app)/payouts/import/[batchId]/page.tsx:368-371 | "This import is refused. Nothing can be committed until every problem below is fixed." | KEEP | Residual-import refusal. |
| app/(app)/payouts/import/[batchId]/page.tsx:374-387 | "{n} MIDs are not merchants in the CRM: …" + "Add them (or correct their MID), then choose "Read again". The file does not need uploading again." | KEEP | Refusal with data and the fix (MID). |
| app/(app)/payouts/import/[batchId]/page.tsx:393-397 | "{blocker label} {n} rows" | KEEP | Refusal label + count. |
| app/(app)/payouts/import/[batchId]/page.tsx:410-413 | "A problem in the file itself is not fixed by reading it again: abandon this import and upload a corrected file." | KEEP | Residual-import refusal guidance; prevents a futile Read again. |
| app/(app)/payouts/import/[batchId]/page.tsx:425-428 | "Notes {n} rows" (section heading) | KEEP | Heading with count. |
| app/(app)/payouts/import/[batchId]/page.tsx:430-434 | "None of these stops the import. They say that a MID now pays a different rep than last month, or that its shared-account split does not cover this month, as …" | SHORTEN | Second sentence restates the two flag labels shown on each item ("Pays a different rep than last month", "Share does not cover this month") → "None of these stops the import." |
| app/(app)/payouts/import/[batchId]/page.tsx:441-449 | flag label, "Row {n}", preview_note | KEEP | Data (pay-related flags). |
| app/(app)/payouts/import/[batchId]/page.tsx:459-468 | "{n} rows have a blank Volume or Residual, read as 0." + "Rows {list}. This does not stop the import." | KEEP | Residual-import warning with data. |
| app/(app)/payouts/import/[batchId]/page.tsx:475-491 | "{n} payees are deactivated." + "{names}. Their rows will import — residuals are still owed — but they will not be able to see them while their account is switched off." | KEEP | Pay consequence. |
| app/(app)/payouts/import/[batchId]/page.tsx:155-188 | warningText strings ("MID …: the file says …", "… is inactive. The line is still paid to its owner.", Income Type / volume / residual) and summaryOf | KEEP | Residual-import warnings text. |
| app/(app)/payouts/import/[batchId]/page.tsx:85-87, 104-106 | "Could not load this import: …" / "Could not load the staged rows: …" | KEEP | Error messages. |
| app/(app)/payouts/import/[batchId]/page.tsx:527 | "Loading import…" | KEEP | Loading status. |
| app/(app)/payouts/import/[batchId]/page.tsx (bulk) | StatCards (Rows in the file, Ready, Refused, Rows imported, Committed), status badge | KEEP | Pure data. |
| **app/(app)/payouts/[period]/summary/[agentId]/page.tsx** (rep statement) | | | |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:140-146 | "Agent # {n}", "{Month YYYY}" | KEEP | Data. |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:150-153 | "{n} of {m} merchants have no residual figure — this summary is incomplete." | KEEP | Money; marks the printed statement as not final. |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:179-193 | "Shared account with {partner} · your share {pct} †" | KEEP | Split data; tied to the footnote. |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:233-238 | override line label (overrideLineLabel) | KEEP | Override data. |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:267-272 | "Corrects {Month} — {note}" | KEEP | Adjustment data. |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:298-301 | "† Shared account: the payout is your share of the account's rep payout, and the residual shown is your share of the account's residual. The account…" | KEEP | The shared-account statement footnote (protected). |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:310-311 | "Tapswipe — residual payout summary. Figures as recorded in the CRM for {Month}." | KEEP | QUESTION: partly restates the header ("Payout summary" + month), but it is the printed statement's footer identifying the document and its source; owner's call whether a printed statement needs it. |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx:76-78, 330 | "Could not load this summary: …", "Loading summary…" | KEEP | Error / loading status. |
| app/(app)/payouts/[period]/summary/[agentId]/page.tsx (bulk) | table headers, MIDs, money, %, "Overrides"/"Adjustments" group rows, "Total payout" | KEEP | Pure data. |
| **components/payout-month-paid.tsx** | | | |
| components/payout-month-paid.tsx:92-94 | "not paid" / "paid {date}" badges | KEEP | Status + date. |
| components/payout-month-paid.tsx:97-100 | "Override funding changed: replace this month to apply ({n} overrides)" | KEEP | Override/replace/Mark-paid blocker (see Visual weight). |
| components/payout-month-paid.tsx:107 | aria-label "Mark paid: {label}" / "Reopen: {label}" | KEEP | Screen-reader label. |
| components/payout-month-paid.tsx:124-129 | "Once paid, this month cannot be replaced or deleted; a correction becomes an adjustment. Type {label} to confirm." | KEEP | Irreversible-action confirmation. |
| components/payout-month-paid.tsx:131-134 | "Why is {label} being reopened? At least 10 characters. The reason is kept in the audit log." | KEEP | Reopen; validation rule (10 chars); audit. |
| components/payout-month-paid.tsx:174 | {error} | KEEP | Error message. |
| **components/residual-upload.tsx** | | | |
| components/residual-upload.tsx:205 | "Upload a residual report" | KEEP | Section heading (see Visual weight). |
| components/residual-upload.tsx:206-210 | "The processor's monthly XLSX or CSV, with the six columns Processor, Merchant Number, Merchant Name, Income Type, Volume and Residual. Each line is pai…" | KEEP | Format hint that prevents a refused file; pay rule. |
| components/residual-upload.tsx:240 | "Choose a year first" (month placeholder) | KEEP | Prevents a mistake (month depends on year). |
| components/residual-upload.tsx:278 | aria-label "Residual report (XLSX or CSV)" | KEEP | Screen-reader label. |
| components/residual-upload.tsx:115, 119, 124, 139, 158, 184-190, 294, 358 | "Choose the processor this file is from." / "Choose the month and year…" / "That file is empty." / "Could not start the import." / "Could not upload…" / "… No batch was kept in Review." / "Choose a file first." | KEEP | Validation and error messages. |
| components/residual-upload.tsx:312-331 | "{processor} for {Month} was already imported on {date} and is marked paid, so it cannot be replaced." / ". Replace it?" + "Reopen the month on the Payouts page (with a reason)…" / "Yes reads this file into a new import…" | KEEP | Replace / paid-month consequence. |
| **components/residual-warning-confirmations.tsx** | | | |
| components/residual-warning-confirmations.tsx:53-55 | "Confirm before committing" | KEEP | Section heading for the residual-import confirmations. |
| components/residual-warning-confirmations.tsx:56-58 | "One answer per kind of warning covers every row listed under it." | KEEP | Residual-import confirmations text (protected); tells the admin a yes covers every listed row. |
| components/residual-warning-confirmations.tsx:69-82 | "{label} {n} rows", warning summary | KEEP | Warning label + data. |
| components/residual-warning-confirmations.tsx:85 | {block.question} | KEEP | Residual-import confirmation question. |
| components/residual-warning-confirmations.tsx:117-121 | "This import will not be committed as it stands." + "Abandon it, or correct the merchants or the file and choose "Read again"." | KEEP | Residual-import consequence + next step. |
| components/residual-warning-confirmations.tsx:128-130 | "All {n} rows read. This import is ready." / "Answer each question above to commit." | KEEP | Status + data. |
| components/residual-warning-confirmations.tsx:132-134 | "Each line is paid to the owner of the merchant its MID names." | KEEP | Pay rule at the commit point (it also appears on the upload card, a different page). |
| components/residual-warning-confirmations.tsx:153-166 | "Row {n} — {text}", "{n} more" | KEEP | Data. |
| **components/residual-batch-actions.tsx** | | | |
| components/residual-batch-actions.tsx:116 | "Abandon this import?" | KEEP | Destructive-action confirmation. |
| components/residual-batch-actions.tsx:64, 138 | "Could not get a download link." / {error} | KEEP | Error messages. |
| **components/residual-commit-button.tsx** | | | |
| components/residual-commit-button.tsx:77 | "Add {n} rows to the ledger?" | KEEP | Commit (money) confirmation. |
| components/residual-commit-button.tsx:94 | {error} | KEEP | Error message. |

### Visual weight (payouts)

- components/payout-month-paid.tsx:96-101 — a long sentence ("Override funding changed: replace this month to apply (n overrides)") is rendered as a pill StatusBadge; in the narrow Paid column it wraps into a tall, heavy pill. Proposed: keep the short badge "funding changed" (warning intent) and put the rest as a plain `text-xs text-warning` line beneath it. Text stays; only the container changes.
- app/(app)/payouts/import/[batchId]/page.tsx:282 and :297 — the "Replaced by…" and "lines were deleted" notes sit in a bespoke `rounded-xl border p-4` box, a third box style next to the Callouts and StatCards. Proposed: render as a plain muted paragraph (or `Callout tone="neutral"` if that tone exists) so the page has one box vocabulary.
- app/(app)/payouts/import/[batchId]/page.tsx:435-451 — each Note is its own bordered card (`rounded-xl border bg-card`); with many flagged rows this is a stack of boxes. Proposed: one bordered list with row dividers (`divide-y`), or plain list items like the RowList used for warnings.
- components/residual-upload.tsx:203-211 — the upload form is a bordered card with its own heading "Upload a residual report" directly under the page title "Import residuals"; a near-double heading. Proposed: drop the card's heading (keep the format hint) or keep it and drop the card border; not both. If the heading goes, the file input's aria-label already names it.
- components/residual-warning-confirmations.tsx:126-144 — the success Callout always carries the muted line "Each line is paid to…" even before every question is answered. Fine to keep; no change proposed beyond noting it is a callout + body + button stack.

### Tests referencing REMOVE/SHORTEN copy

- app/(app)/payouts/page.tsx:351 subtitle ("Residual income by period…", "Imported from the processor") — no matches in e2e/ or tests/.
- app/(app)/payouts/import/page.tsx:133 subtitle ("One file per processor", "Nothing is added to the ledger", "merchants are set up") — no matches in e2e/ or tests/.
- app/(app)/payouts/import/[batchId]/page.tsx:430-434 Notes intro ("None of these stops the import", "as the data stands now") — no text matches. The section's testid `shared-account-flags` is used at e2e/payouts-shared-commit.spec.ts:46 (`toHaveCount(0)`), unaffected by the copy change.

### Counts

REMOVE 1, SHORTEN 2, KEEP 61 rows (1 of them a QUESTION).

## Admin (users, bug reports, products, reports)

| File:line | Text (quote; truncate >140 chars with …) | Verdict | Reason (one line; for SHORTEN include → "new text") |
| --- | --- | --- | --- |
| **app/(app)/admin/users/page.tsx** | | | |
| app/(app)/admin/users/page.tsx:250 | "Accounts are created here, never by self-service sign-up. Deactivate rather than delete — a rep who leaves still owns historical deals and residuals." | SHORTEN | First sentence is how-the-page-works and no Delete control exists; keep the deactivation/residuals consequence (the Deactivate confirm only says "Deactivate?") → "Deactivating keeps a rep's deals and residuals." |
| app/(app)/admin/users/page.tsx:109 | "No users found." | KEEP | Empty state, already one short line (can only occur in a broken state; nothing to add). |
| app/(app)/admin/users/page.tsx (bulk) | :83 load error; :130 "you"; :142 email; :215 created date; :274 "Loading users…" | KEEP | Error / data / loading text. |
| **app/(app)/admin/users/new/page.tsx** | | | |
| app/(app)/admin/users/new/page.tsx:33 | "Creates the account with a one-time password you choose. There is no email invite — you hand the password over yourself, and they replace it the first time …" | REMOVE | Repeats the password field hint (new-user-form.tsx:316) word for word in substance; the hint is the one kept. |
| app/(app)/admin/users/new/page.tsx:39 | "Loading…" | KEEP | Loading fallback. |
| **components/new-user-form.tsx** | | | |
| components/new-user-form.tsx:139 | "Account created for {created.email}" | KEEP | Confirmation carrying data. |
| components/new-user-form.tsx:140 | "They sign in with the password you set. Give it to them directly — a call or a message, not email if you can avoid it. They will be required to choose …" | SHORTEN | Credential-handover security guidance, keep the substance, cut the wordiness → "Give them the password directly — not by email. They choose their own at first sign-in." |
| components/new-user-form.tsx:154 | "The password you set" | KEEP | Label for the credential value. |
| components/new-user-form.tsx:171 | "It is not stored anywhere, so this screen is the last place it appears. If it is lost before they sign in, use Reset password on the users list to issue …" | KEEP | Password not stored / shown once (security). |
| components/new-user-form.tsx:180 | "This finished an account that was left half-created" + body "A sign-in already existed for {email} with no profile attached … anything that earlier attempt issued no longer works." | KEEP | Provisioning outcome + credential consequence (earlier password invalid). |
| components/new-user-form.tsx:195 | "The legal names were not saved" + "The account was created, but its legal name and LLC legal name could not be stored … cannot submit a pre-app until both are on file." | KEEP | Error message. |
| components/new-user-form.tsx:210 | "The account was created, but the audit log entry could not be written." | KEEP | Error message. |
| components/new-user-form.tsx:275 | "Their sign-in identity. One account per person — the whole access model depends on it naming exactly one human." | SHORTEN | Label already says Email; keep the mistake-preventing rule only → "One account per person — never a shared address." |
| components/new-user-form.tsx:316 | "At least {MIN_PASSWORD_LENGTH} characters. You hand this over yourself — there is no email invite — and they must choose their own the first time they sign in." | KEEP | Format hint + credential handling; also doubles as the validation message (turns red). Now the single place this is said on the page. |
| components/new-user-form.tsx:331 | "How the processor names this rep in a residual report. Leave it blank if you don't know it yet — you can set it later from the users list, and an import …" | SHORTEN | Agent-number/residuals meaning must stay; the "how imports prompt" part is process prose → "How the processor names this rep on residual reports. Can be set later." |
| components/new-user-form.tsx:360 | "The rep's real legal name and their LLC's legal name, as they go on the processor's paperwork. A rep cannot submit a pre-app until both are set. No LLC? …" | SHORTEN | Keep the format rule and the blocking consequence, drop "set later" (repeated) → "As on the processor's paperwork. Both are needed before the rep can submit a pre-app. No LLC? Enter their legal name in both." |
| components/new-user-form.tsx:379 | "Agent — sees only their own records" / "Admin — sees the whole company" | KEEP | Option labels stating the access consequence of the role. |
| components/new-user-form.tsx (bulk) | :117 "Could not create the user."; :384 error; placeholders (:261, :273, :329, :345, :357) | KEEP | Errors / example placeholders. |
| **components/user-row-actions.tsx** | | | |
| components/user-row-actions.tsx:156 | "New temporary password — shown once" | KEEP | Credential shown once (security). |
| components/user-row-actions.tsx:216 | "Make admin — they will see every record in the company?" / "Make agent — they will see only their own records?" | KEEP | Confirmation consequence. |
| components/user-row-actions.tsx:248 | "Temporary password (optional)" | KEEP | Field label. |
| components/user-row-actions.tsx:300 | "At least {MIN_PASSWORD_LENGTH} characters. Leave blank to generate one. The rep must choose their own at first login." | KEEP | Reset-password format hint + validation (turns red). |
| components/user-row-actions.tsx:340 | title "You cannot change your own account's active state" | KEEP | Explains a disabled destructive control. |
| components/user-row-actions.tsx (bulk) | :115 "Could not reset the password."; :323 "Deactivate?"/"Reactivate?"; :351 error; aria-labels :199, :237, :270 | KEEP | Errors, confirmations, screen-reader labels. |
| **app/(app)/admin/users/import/page.tsx** | | | |
| app/(app)/admin/users/import/page.tsx:118 | "Create many accounts from one CSV. Nothing is created until you have seen what the file contains — and everyone created here needs a password issued to them …" | SHORTEN | First two clauses restate the title / how the page works; keep the provisioning consequence → "Everyone imported needs a password issued afterwards, from Manage Users." |
| app/(app)/admin/users/import/page.tsx:59 | "No rep lists have been imported yet." | KEEP | Empty state, one short line, sits directly under the upload form. |
| app/(app)/admin/users/import/page.tsx (bulk) | :46 error; :89 row count; :92/:95 dates; :85 status; :124 loading | KEEP | Error / data / loading. |
| **components/user-import-upload.tsx** | | | |
| components/user-import-upload.tsx:76 | "Upload a list of reps" | REMOVE | Heading restates the page title "Import reps" (see Visual weight; the input keeps its aria-label "Rep list (CSV)"). |
| components/user-import-upload.tsx:77 | "A CSV with the columns Full name and Email. Role, Agent #, Legal name and LLC legal name are optional — a row with no role becomes an agent, and a rep …" | SHORTEN | File-format hint prevents a bad upload, so keep the columns and limits; drop the pre-app/legal-name lecture (said on the form and the users list) → "CSV with Full name and Email. Optional: Role (blank = agent), Agent #, Legal name, LLC legal name. Up to 200 rows." (keep the font-mono spans) |
| components/user-import-upload.tsx (bulk) | :50 "That file could not be read."; :63 "Could not read that file."; :111 "Choose a file first."; :96 aria-label | KEEP | Errors / screen-reader label. |
| **app/(app)/admin/users/import/[batchId]/page.tsx** | | | |
| app/(app)/admin/users/import/[batchId]/page.tsx:118 | "Uploaded {date}" | KEEP | Data. |
| app/(app)/admin/users/import/[batchId]/page.tsx:132 | "This import has no rows." | KEEP | Status. |
| app/(app)/admin/users/import/[batchId]/page.tsx:133 | "The file could not be read, or it had a header and nothing under it. Try "Read again" — if it was the wrong file, abandon this import and upload the right one." | SHORTEN | Empty state: one line, what to do next → "Try "Read again", or abandon this import and upload the right file." |
| app/(app)/admin/users/import/[batchId]/page.tsx:181 | "{n} account(s) created — and nobody can sign in yet." | KEEP | Provisioning result + count. |
| app/(app)/admin/users/import/[batchId]/page.tsx:186 | "No passwords were issued by this import, deliberately: a list of credentials is not something to hand out in bulk. Each rep gets one when you actually …" | SHORTEN | Credentials/provisioning — keep substance, cut the justification. MUST keep the words "Reset password" (e2e asserts them) → "No passwords were issued. For each rep, open Manage Users and choose **Reset password** — it shows the password once." |
| app/(app)/admin/users/import/[batchId]/page.tsx:211 | "{n} sign-in(s) was/were left without a profile" | KEEP | Error state + count. |
| app/(app)/admin/users/import/[batchId]/page.tsx:215 | "An earlier attempt got half-way through creating these and stopped. They can log in but would land on an error page, and they cannot fix themselves. …" | SHORTEN | Provisioning failure — keep cause and fix, shorter → "An earlier run stopped half-way. These can sign in but land on an error page; running the import again finishes them." |
| app/(app)/admin/users/import/[batchId]/page.tsx:238 | "These rows will be passed over and the rest of the file will still import. If one of them is a different person who happens to share an address, that is …" | REMOVE | Section intro; the heading "Already have accounts", the "Will be skipped" stat and the ready callout ("n rows will be passed over") already say it. |
| app/(app)/admin/users/import/[batchId]/page.tsx:258 | "These cannot be fixed here, and nothing will be created until they are gone. Correct the spreadsheet and upload it again, or use "Read again" if you fixed …" | SHORTEN | Validation-adjacent: the blocking rule and the fix stay → "Nothing is created until these are fixed. Correct the file and upload it again, or use "Read again"." |
| app/(app)/admin/users/import/[batchId]/page.tsx:296 | "Every row already has an account." / "Ready to create {n} account(s)." | KEEP | Status + count. |
| app/(app)/admin/users/import/[batchId]/page.tsx:300 | "{n} row(s) will be passed over. Accounts are created without a usable password — you issue one per rep from Manage Users when you onboard them." | KEEP | Provisioning confirmation consequence + credentials. |
| app/(app)/admin/users/import/[batchId]/page.tsx:320 | "This import stopped part-way, with {n} row(s) still to do." | KEEP | Status + count. |
| app/(app)/admin/users/import/[batchId]/page.tsx:323 | "Nothing was lost. Every row that finished is recorded above, and carrying on picks up exactly where it stopped." | SHORTEN | Reassurance before re-running provisioning; keep one clause → "Nothing was lost; carrying on picks up where it stopped." |
| app/(app)/admin/users/import/[batchId]/page.tsx:344 | "Each one carries the reason the server gave. Trying again is safe: a row that got half-way is finished rather than duplicated." | SHORTEN | First sentence restates what the list shows; retry safety is non-obvious → "Trying again is safe — nothing is duplicated." |
| app/(app)/admin/users/import/[batchId]/page.tsx (bulk) | :79/:98 load errors; :236/:256/:342/:371 section headings; :246/:284/:352 "Row n — detail" lines; :272 row counts; :397–:415 table cells; :430 outcome_detail; :472 loading; StatCard labels | KEEP | Errors, headings, data. |
| **components/user-import-run-button.tsx** | | | |
| components/user-import-run-button.tsx:138 | "Creating accounts… {done} of {total}" | KEEP | Progress data. |
| components/user-import-run-button.tsx:141 | "{n} created, {n} resumed, … Leaving this page is safe — the import carries on from where it stopped when you come back." | KEEP | QUESTION: counts are data and the sentence is provisioning safety; but it reads as if the import resumes on its own — it resumes only when "Carry on with the import" is pressed. Consider → "Leaving is safe — press Carry on when you come back." |
| components/user-import-run-button.tsx (bulk) | :108 "The import stopped. … Nothing before this point was lost — press Run again to carry on."; :159/:160 confirm labels | KEEP | Error / confirmation with counts. |
| **components/user-import-batch-actions.tsx** | | | |
| components/user-import-batch-actions.tsx (bulk) | :73 "That import could not be abandoned. Reload the page."; :100 "Abandon this import?"; :121 error | KEEP | Error / destructive confirmation. |
| **components/agent-number-cell.tsx** | | | |
| components/agent-number-cell.tsx:147 | "Saving blank clears it." | KEEP | Prevents a mistake on a destructive-ish save; already minimal. |
| components/agent-number-cell.tsx (bulk) | :78 agent number; :85/:102 aria-labels; :150 error | KEEP | Data / screen-reader / error. |
| **components/territory-cell.tsx** | | | |
| components/territory-cell.tsx:157 | "Saving blank clears it." | KEEP | Same as agent-number cell. |
| components/territory-cell.tsx (bulk) | :88 territory; :95/:112 aria-labels; :160 error | KEEP | Data / screen-reader / error. |
| **components/rep-identity-cell.tsx** | | | |
| components/rep-identity-cell.tsx:106 | "can't submit pre-apps yet" (badge) | KEEP | Status carrying a real block. |
| components/rep-identity-cell.tsx:182 | "No LLC? Enter their own legal name in both. A blank box clears it." | KEEP | Format hint + clear-on-blank warning. |
| components/rep-identity-cell.tsx (bulk) | :90/:96 names; :115/:140/:151 aria-labels; :141/:152 placeholders; :184 error | KEEP | Data / screen-reader / error. |
| **components/split-rate-cell.tsx** | | | |
| components/split-rate-cell.tsx:137 | "0 to 50. Applies to pre-apps submitted from now on." | KEEP | Split-rate format hint + pay consequence. |
| components/split-rate-cell.tsx (bulk) | :51 "Enter a number from 0 to 50."; :78 rate; :84/:101 aria-labels; :139 error | KEEP | Validation / data / screen-reader. |
| **app/(app)/admin/bug-reports/page.tsx** | | | |
| app/(app)/admin/bug-reports/page.tsx:123 | "Everything reported through the bubble, newest first. Clearing a report keeps it on file — the Resolved and Dismissed tabs are where it goes." | REMOVE | How-the-page-works; the "keeps it on file" point is said again in the selection bar (kept) and the empty state; the tabs are visible. |
| app/(app)/admin/bug-reports/page.tsx (bulk) | :59 load error; :128 loading | KEEP | Error / loading. |
| **components/bug-reports-table.tsx** | | | |
| components/bug-reports-table.tsx:179 | "{n} selected. Clearing keeps the report on file and removes it from this queue." | KEEP | Count + consequence of the clear action, shown right where it is confirmed; now the single place this is said. |
| components/bug-reports-table.tsx:225 | "Nothing outstanding. Cleared reports stay on file — the Resolved and Dismissed tabs are where they go." | SHORTEN | Third copy of the same explanation on one page → "Nothing outstanding." |
| components/bug-reports-table.tsx:226 | "Nothing here yet." | KEEP | Short empty state on read-only tabs. |
| components/bug-reports-table.tsx (bulk) | :91 "Those reports could not be cleared."; :127 aria-label; :146/:151/:156 page/reporter/date; :166 status; :197 resolution labels | KEEP | Error / screen-reader / data. |
| **components/bug-report-bubble.tsx** | | | |
| components/bug-report-bubble.tsx:154 | "Thanks — that's been sent to the admins." | KEEP | Submission confirmation. |
| components/bug-report-bubble.tsx:189 | placeholder "What you did, what you expected, and what happened instead." | KEEP | Placeholder prompt that makes reports usable; costs no space. |
| components/bug-report-bubble.tsx (bulk) | :135/:144/:214/:235 aria-labels; :194 error; labels "Page", "What happened?" | KEEP | Screen-reader / error / labels. |
| **components/bug-report-launcher.tsx** | (no user-visible text) | KEEP | Server wrapper only. |
| **app/(app)/admin/products/page.tsx** | | | |
| app/(app)/admin/products/page.tsx:81 | "One box per brand. Open one to add, edit or archive its products." | REMOVE | How-the-page-works; the boxes are self-evident. |
| app/(app)/admin/products/page.tsx (bulk) | :35 load error; :59 "{n} products"; :63 "{n} inactive"; :84 loading | KEEP | Error / counts / loading. |
| **app/(app)/admin/products/[brandId]/page.tsx**, **unbranded/page.tsx** | :47 / :30 "Loading…" | KEEP | Loading only; no other copy. |
| **components/brand-catalog.tsx** | | | |
| components/brand-catalog.tsx:80 | subtitle "{n} devices, {n} add-ons · {n} inactive" | KEEP | Counts (data). |
| components/brand-catalog.tsx:82 | subtitle (empty brand) "No products yet." | REMOVE | Duplicates the list's empty line directly below (brand-products.tsx:80); render no subtitle when empty. |
| components/brand-catalog.tsx:105 | "Products are archived, never deleted: a quote line records the product it was built from. Editing a price here does not change any quote already built — …" | SHORTEN | Price/quote fact is non-obvious and money-related, keep it; "archived, never deleted" is moot (no delete control) → "Price changes apply to new quotes only; existing quotes keep theirs." |
| components/brand-catalog.tsx:42 | "Could not load the catalog: …" | KEEP | Error. |
| **components/brand-products.tsx** | | | |
| components/brand-products.tsx:80 | "No products in this brand yet." | SHORTEN | Empty state should say what to do next → "No products yet — use Add product." |
| components/brand-products.tsx (bulk) | :55 "Products"; :66 "New product"; :158 name; :161 category · SKU; :168 price; :171 kind badge; :173/:175 Archived/Active; :180 "No price"; :185 "Fits nothing"; :195/:206 aria-labels; :219 error | KEEP | Headings / data / warning badges / screen-reader / error. ("Active" badge: see Visual weight.) |
| **components/product-form.tsx** | | | |
| components/product-form.tsx:274 | placeholder "Blank = not priced yet" | KEEP | Price format hint that prevents a $0 mistake. |
| components/product-form.tsx:366 | "An add-on that fits nothing is not offered in the store." | KEEP | Non-obvious consequence, one line, only shown when relevant. |
| components/product-form.tsx:375 | "Review note: {specs.review}" | KEEP | Data. |
| components/product-form.tsx:389 | "A name and a type are required." | KEEP | Validation. |
| components/product-form.tsx (bulk) | :202 "The product was saved, but its devices were not linked: …"; :218 SKU-clash error; :379 error; field labels; placeholders | KEEP | Errors / labels / examples. |
| **components/brand-add-box.tsx** | :67 "Brand name"; :53 "Add brand"; :76 error | KEEP | Label / control / error. |
| **components/brand-settings.tsx** | :93 sr-only "Brand name"; :120 "Delete {brand}?"; :141 error | KEEP | Screen-reader / destructive confirmation / error. |
| **app/(app)/admin/reports/page.tsx** | | | |
| app/(app)/admin/reports/page.tsx:262 | "Committed residual months only. Every figure is read from the payout ledger, so it matches the reps' statements." | KEEP | Report figures and where they come from (money). |
| app/(app)/admin/reports/page.tsx:70 | "No residual month has been committed yet. The reports read committed months only." | SHORTEN | Second sentence repeats the subtitle; empty state should say what to do next → "No residual month has been committed yet — commit one from Payouts." |
| app/(app)/admin/reports/page.tsx:182 | "Nothing is committed for {range}, {scope}." | KEEP | Empty selection carrying data (range, scope). |
| app/(app)/admin/reports/page.tsx (bulk) | :62/:102/:120/:129 errors; :79 parsed.message + "Show the latest month"; :151 report heading; :156 aria-label; :161–:165 paid/not marked paid badges with dates; :269 loading | KEEP | Errors / validation / data / screen-reader / paid state. |
| **components/rep-payout-report.tsx** | (bulk) column labels; detail lines "Override n% on … · to …"; "Override detail"; totals; aria-labels :92, :95, :129 | KEEP | Money / report figures / screen-reader. No helper prose in this file. |
| **components/merchant-processor-report.tsx** | (bulk) "paid"/"not marked paid"; "subtotal"/"Grand total"; MIDs; owner; figures; aria-label :81 | KEEP | Money / paid state / data. No helper prose. |
| **components/report-filters.tsx** | (bulk) "From month", "To month", "Processor", "All processors", aria-label :71 | KEEP | Labels / screen-reader. |
| **components/report-export-button.tsx** | :35 "Could not build the export."; :42 "The export came back in an unexpected format and was not saved. This is a bug — please report it." | KEEP | Error messages. |

### Visual weight (admin)

- components/user-import-upload.tsx:74-89 — the upload form is a bordered card with its own heading "Upload a list of reps" directly under the page title "Import reps" (double heading). Proposed: drop the `<p className="text-sm font-medium">` heading (the input already has `aria-label="Rep list (CSV)"`, upload-labels QA covers it); keep the card and the shortened format hint.
- app/(app)/admin/users/import/[batchId]/page.tsx:265-288 — every file problem gets its own bordered card inside the "Problems in the file" section. Proposed: one bordered card with a divider list (`divide-y`), matching the single card used for skipped rows (:243) and failures (:349).
- app/(app)/admin/users/import/[batchId]/page.tsx:294-302 — the "Ready to create n accounts" callout title repeats the "Will be created" stat card just above, and "n rows will be passed over" repeats "Will be skipped". Proposed: drop the `willSkip` sentence (:301-302) from the callout body; keep the title and the password sentence (provisioning consequence).
- app/(app)/admin/reports/page.tsx:160 — paid-state chips are a bordered pill (`rounded-full border`) wrapping a StatusBadge pill: pill-in-pill. Proposed: remove `rounded-full border px-2.5 py-1` from the `<li>` and keep text + badge with the existing gap. (Paid state itself stays.)
- components/merchant-processor-report.tsx:111/138 — each processor subtotal repeats the paid badge already shown in the paid-state chip list at the top of the page. QUESTION: keep (paid state is money-related and the subtotal row is where a printed page needs it); no change proposed.
- components/brand-products.tsx:172-176 — every live product row carries a green "Active" StatusBadge next to an outline kind Badge, so a normal row shows two or three pills; "Active" is the default and conveys nothing. Proposed: show only the "Archived" badge (the archived name is already muted). NOTE: e2e/admin-products.spec.ts:197 asserts `getByText("Active", { exact: true })` after Restore — that assertion would need to become "Archived" toHaveCount(0).
- components/brand-catalog.tsx:82 + components/brand-products.tsx:80 — empty brand shows "No products yet." as the page subtitle and "No products in this brand yet." directly below (double empty state). Covered by the REMOVE/SHORTEN rows above.
- components/report-filters.tsx:70 — the filter bar is a bordered card sitting under the FilterTabs; minor. Optional: drop `rounded-xl border bg-card p-4` so the selects sit flat under the tabs. Low priority.
- app/(app)/admin/users/page.tsx — no proposals (measured wide-table layout; out of scope per design-system.md "Wide tables").

### Tests referencing REMOVE/SHORTEN copy

- e2e/admin-products.spec.ts:79 — `getByText("No products in this brand yet.")` (components/brand-products.tsx:80, SHORTEN). Update to the new line.
- e2e/user-import.spec.ts:91 — `getByText(/Reset password/)` matches the `<strong>Reset password</strong>` inside the post-run callout (app/(app)/admin/users/import/[batchId]/page.tsx:186, SHORTEN). The proposed text keeps "Reset password" in exactly one element; if it ever appears twice the strict locator fails.
- e2e/user-import.spec.ts:102-107 — comment quotes "a list of credentials is not something to hand out in bulk" (same callout); not an assertion, but the comment goes stale when shortened.
- e2e/admin-reports-export.spec.ts:174 and e2e/admin-reports.spec.ts:173 — use `data-testid="reports-empty"`; :173 asserts "Nothing is committed for" (KEEP line, unaffected). The :70 SHORTEN keeps the testid, so both still pass.
- e2e/user-import.spec.ts:77, :153 assert the headings "Already have accounts" / "Problems in the file" (KEEP); the REMOVE/SHORTEN intros under them are not asserted.
- No e2e/ or tests/ assertion found for: users subtitle, new-user subtitle, import subtitle, "Upload a list of reps", the CSV hint, the new-user field hints, the no-rows/orphan/mid-run/failures prose, bug-reports subtitle and "Nothing outstanding…", products subtitle, brand-catalog footnote, "No products yet." subtitle, reports empty line text.
- Visual-weight note: e2e/admin-products.spec.ts:197 asserts the "Active" badge (only matters if the "Active" badge proposal is taken).

### Counts

REMOVE 6, SHORTEN 17, KEEP 69 (KEEP includes one bulk "data/errors" summary row per file). QUESTION rows: 1 (plus 1 QUESTION in Visual weight).

## Auth pages and shared components

Scope: `app/auth/**`, `components/{login,forgot-password,update-password}-form.tsx`, `components/logout-button.tsx`, `app/page.tsx`, `app/layout.tsx`; shared shell and primitives. Read-only audit; nothing in the repo was edited. Rules applied: `docs/claude/design-system.md` (tokens only; `primary` vs `destructive`; status colours only on badges; active filter chip is black).

### Auth pages

Every auth flow (sign-in, forgot, reset/update password, confirm/continue, error) is KEEP by owner rule. Rows are listed so the inventory is complete.

| File:line | Text | Verdict | Reason |
|---|---|---|---|
| components/login-form.tsx:74 | "Login" (card title) | KEEP | Sign-in flow (explicit KEEP). |
| components/login-form.tsx:75-77 | "Enter your email below to login to your account" (CardDescription) | KEEP | Sign-in flow (explicit KEEP). |
| components/login-form.tsx:116-119, :50, :64 | error line; "This account has been deactivated. An admin can turn it back on."; "An error occurred" | KEEP | Error messages. |
| components/login-form.tsx:125, :133 | "Logging in..." / "Forgot your password?" | KEEP | Button/link labels and status. |
| components/forgot-password-form.tsx:52-53 | "Check Your Email" / "Password reset instructions sent" | KEEP | Reset flow (explicit KEEP); confirms the action happened. |
| components/forgot-password-form.tsx:56-59 | "If you registered using your email and password, you will receive a password reset email." | KEEP | Reset flow; also deliberately non-committal about whether the account exists. |
| components/forgot-password-form.tsx:65-69 | "Reset Your Password" / "Type in your email and we'll send you a link to reset your password" | KEEP | Reset flow (explicit KEEP). |
| components/forgot-password-form.tsx:86, :88-97 | error line; "Sending..."; "Already have an account? Login" | KEEP | Error / labels / navigation. |
| components/update-password-form.tsx:104-108 | "Choose a new password" / "This replaces whatever you signed in with. You'll use the new one from now on." | KEEP | Update-password flow (explicit KEEP); also serves the forced first-sign-in change. |
| components/update-password-form.tsx:125-135 | "At least {MIN_PASSWORD_LENGTH} characters." (`password-hint`, turns destructive when too short) | KEEP | Validation; wired via `aria-describedby`. |
| components/update-password-form.tsx:118, :143 | placeholders "New password" / "Type it again" | KEEP | Field affordance in reset flow. |
| components/update-password-form.tsx:148-152, :44, :89, :155 | "Those two do not match." / "Those two passwords do not match." / "An error occurred" / error line | KEEP | Validation and errors. |
| app/auth/confirm/continue/page.tsx:48-49 (copy in lib/confirm-link.ts:40-43) | "Reset your password" / "Continue to choose a new password for the account this link was sent to." | KEEP | Confirm/continue flow; part of the login-CSRF fix (page must say what Continue does). |
| app/auth/confirm/continue/page.tsx:57-61 | "You are signed in as {email}. Continuing signs you out of that account and into the one this link was sent to. If you did not ask for this email, close this page." | KEEP | Security warning (phase 7) and carries data. |
| app/auth/error/page.tsx:129-131 | "Sorry, something went wrong." | KEEP | Error page title. |
| app/auth/error/page.tsx:17-22 | "This account is not set up yet" + detail | KEEP | Error message. |
| app/auth/error/page.tsx:24-29 | "We could not load your profile" + detail | KEEP | Error message. |
| app/auth/error/page.tsx:31-35 (lib/auth-copy.ts:10-14) | "This account has been deactivated" + "…switched off… An admin can turn it back on." | KEEP | Error message. |
| app/auth/error/page.tsx:39-44 | "This link has expired or was already used" + detail | KEEP | Error message. |
| app/auth/error/page.tsx:45-50 | "This link is incomplete" + detail | KEEP | Error message. |
| app/auth/error/page.tsx:52-57 | "This kind of link is not used here" + detail | KEEP | Error message. |
| app/auth/error/page.tsx:95-97 | "Code: {error}" | KEEP | Data (quotable code for support/log search). |
| app/auth/error/page.tsx:111-114 | "An unexpected error occurred. Try signing in again; if it keeps happening, tell an admin…" | KEEP | Error message. |
| components/logout-button.tsx:76-77, :101 | aria-label/title "Log out"; "Log out" | KEEP | Screen-reader label / button label. |
| app/auth/login, forgot-password, update-password page.tsx | (wrappers only, no copy) | KEEP | No text. |
| app/page.tsx | (redirect only, renders nothing) | KEEP | No text. |
| app/layout.tsx:12-13 | metadata title "Tapswipe CRM", description "Internal CRM for Tapswipe merchant services." | KEEP | Not rendered on screen (tab title/meta). |

### Shared components

| File:line | Text | Verdict | Reason |
|---|---|---|---|
| app/(app)/not-found.tsx:26 | "We couldn't find that" | KEEP | Heading; asserted by many e2e specs. |
| app/(app)/not-found.tsx:27-30 | "The page or record you asked for isn't here. It may have been removed, or it may belong to another rep's book." | SHORTEN | Only explanation of why a link dead-ends, and it must not confirm the record exists. New text: "It may have been removed, or belong to another rep." |
| components/page-header.tsx:27-29 | `subtitle` slot (`text-sm text-muted-foreground`) | KEEP | The slot itself; its content is decided per page (see appendix — 29 callers). Its own doc comment already says "a one-line summary or count", so the prose subtitles are misuses. |
| components/loading-state.tsx:19, :34 | "Loading…" | KEEP | Loading status. |
| components/loading-state.tsx:36-45 | "This is taking longer than usual. Reload the page." | KEEP | Status + action; only appears after 10 s. |
| components/list-table.tsx:243-248, :268-270 | `emptyMessage` (pass-through) | KEEP | No copy of its own; each list's empty line is audited with its page (one short "what to do next" line). |
| components/list-pagination.tsx:47-56, :84-86 | "{n} merchants · showing a–b", "Page x of y" | KEEP | Data. |
| components/list-pagination.tsx:60, :82, :88 | "Per page", "Previous", "Next" | KEEP | Control labels. |
| components/confirm-pair.tsx:44 | `label` (e.g. "Delete this note?") | KEEP | Destructive confirmation. |
| components/confirm-pair.tsx:53, :63 | "Working…", "Cancel" | KEEP | Status / button. |
| components/filter-select.tsx:36-38 | field label (muted, xs) | KEEP | Label, not prose. |
| components/global-search.tsx:162-163 | placeholder "Search leads, merchants, tickets…"; aria-label "Search records" | KEEP | Affordance / screen-reader label. |
| components/global-search.tsx:184-186 | "Search failed: {error}" | KEEP | Error. (Aside, not a text cut: it prints the raw RPC `.message`; worth a separate look.) |
| components/global-search.tsx:188-190 | "Searching…" / "No matches for "{term}"." | KEEP | Status / empty result. |
| components/global-search.tsx:198-225 | group labels, hit titles/subtitles | KEEP | Data. |
| components/notifications-bell.tsx:135-139, :154, :214 | aria-labels ("Notifications, N new", "Dismiss: …") | KEEP | Screen-reader text. |
| components/notifications-bell.tsx:158-163 | "Notifications" heading + count | KEEP | Title / data. |
| components/notifications-bell.tsx:169-171, :175, :103 | "Loading…", error line, "Could not load notifications." | KEEP | Status / error. |
| components/notifications-bell.tsx:179-181 | "Nothing new since you last looked." | KEEP | Empty state, already one short line. |
| components/notifications-bell.tsx:196-207 | kind label, title, date/time | KEEP | Notification data. |
| components/notifications-bell.tsx:235-237 | "Showing the {N} most recent." | KEEP | Data (tells you the list is capped). |
| components/app-sidebar.tsx:49-51, :102-107 | "TAPSWIPE CRM"; user name; role | KEEP | Brand / data. |
| components/sidebar-nav-list.tsx:37-39, :101, :119-124 | group labels, item labels, open-ticket count | KEEP | Navigation / data. |
| components/sidebar-drawer.tsx:248, :278, :316-317, :326 | "Close menu", "Open/Close navigation", "Show/Hide menu", "Menu" | KEEP | Screen-reader labels / control label. |
| components/app-topbar.tsx, app/(app)/layout.tsx, sidebar-nav.tsx, sidebar-collapse-script.tsx | (no visible prose; comments only) | KEEP | No text. |
| components/page-shell.tsx, stat-card.tsx, status-badge.tsx, callout.tsx, filter-tabs.tsx | (no copy of their own; render caller's label/value/children) | KEEP | Callout bodies and stat labels are audited with their pages. |
| components/ui/*.tsx (badge, button, card, checkbox, dropdown-menu, input, label, table, textarea) | (no copy; `CardDescription` and `TableCaption` are muted slots) | KEEP | Primitives only. `CardDescription` callers outside auth: city-accounts-search.tsx:102-105, ghost-sheet-form.tsx (and the other Card forms) — for the page auditors. |

### Visual weight (shared components)

Ordered by impact. All use existing tokens; no change to brand colours, fonts, the red primary button, or text contrast.

- **components/ui/card.tsx:12 — `shadow` on every Card.** The Table card, ListTable cards and StatCard are border-only (`rounded-xl border bg-card`); Card alone adds a drop shadow, so form pages look heavier than list pages. Proposed: drop `shadow` (keep `rounded-xl border bg-card`). Affects the five auth cards (login, forgot, update, continue, error), lead-form, merchant-form, ghost-sheet-form, pre-app-create-form, support-ticket-form, city-accounts-search.
- **components/ui/table.tsx:76 — TableHead `font-bold` uppercase xs.** Bold + uppercase + tracking reads loud on every list. Proposed: `font-semibold` (keep `text-xs uppercase tracking-wide text-muted-foreground`, same colour so same contrast). Must change together with **components/list-table.tsx:304** (card `<dt>` `font-bold` → `font-semibold`) because that comment requires the two to match. Affects all 17 table/ListTable pages.
- **components/page-header.tsx:24 — h1 `text-[22px] font-bold`.** Proposed: `font-semibold`, size unchanged. Every page. Subtitle styling (`text-sm text-muted-foreground`, `gap-1`) is right for what should remain — dates, file kind, legal name, linked record, counts — so no style change; once prose subtitles are cut, 7 of 29 callers keep a data subtitle (see appendix).
- **components/stat-card.tsx:52 — figure `font-bold`.** Proposed: `font-semibold` (accent red unchanged). Affects dashboard, payouts, payouts/[period], and the three import-batch pages. Note e2e geometry specs measure these boxes; a weight change slightly alters width, so re-run `e2e/*stat*`/payouts layout specs.
- **components/ui/input.tsx:11, components/ui/textarea.tsx:12, components/filter-select.tsx:46 — `shadow-sm` on fields.** The `border-input` already defines the field. Proposed: drop `shadow-sm` in all three together (filter-select copies Input's classes by design). Every form and filter row.
- **components/ui/badge.tsx:12, :16 — `shadow` on default/destructive Badge.** Proposed: drop. Used only in admin/users, dashboard, brand-products.
- **components/notifications-bell.tsx:155 — panel `rounded-md`** while the search panel (global-search.tsx:181) and every card are `rounded-xl`. Consistency rather than weight: `rounded-xl`.
- Left as is (deliberate or already light): Callout (`border-*/25` tinted, p-3); FilterTabs (active chip must be black per design-system.md; inactive `bg-muted` is light); StatusBadge `font-semibold` (badges only, small); ListPagination's bordered Prev/Next; PageShell gaps; main padding in app/(app)/layout.tsx:56; the primary Button's `shadow` (red primary button is out of scope).

### Tests referencing REMOVE/SHORTEN copy

- not-found.tsx:27-30 body text: **no spec asserts on it.** The specs that hit the 404 assert only the heading "We couldn't find that", which stays: e2e/merchant-shares.spec.ts:216, e2e/merchant-tabs.spec.ts:52, e2e/payouts-adjustments.spec.ts:123, e2e/payouts-roles.spec.ts:239, e2e/payouts-shares.spec.ts:160, :308, e2e/payouts-states.spec.ts:56, e2e/print.spec.ts:189, :389, e2e/proposals.spec.ts:68. (Grepped e2e/ and tests/ for "isn't here", "another rep's book", "may have been".)

### Counts (per section)

- Auth pages: REMOVE 0, SHORTEN 0, KEEP 27.
- Shared components: REMOVE 0, SHORTEN 1, KEEP 27.
- QUESTION rows: 0.

### Appendix: every PageHeader subtitle in the app

29 `subtitle=` props in 29 files (27 pages + 2 components). No verdicts here (for cross-checking).

| File:line | Title | Subtitle |
|---|---|---|
| app/(app)/admin/bug-reports/page.tsx:123 | Bug reports | "Everything reported through the bubble, newest first. Clearing a report keeps it on file — the Resolved and Dismissed tabs are where it goes." |
| app/(app)/admin/merchants/import/page.tsx:80 | Import merchants | "Create many merchants from the ISO Hub export. Nothing is created until every problem in the file is fixed and you press Commit — and then all of them are created, or none." |
| app/(app)/admin/merchants/import/[batchId]/page.tsx:95 | {file name} | `Uploaded {date} · {FILE_KIND}` (data) |
| app/(app)/admin/products/page.tsx:81 | Product catalog | "One box per brand. Open one to add, edit or archive its products." |
| app/(app)/admin/reports/page.tsx:262 | Reports | "Committed residual months only. Every figure is read from the payout ledger, so it matches the reps' statements." |
| app/(app)/admin/users/import/page.tsx:118 | Import reps | "Create many accounts from one CSV. Nothing is created until you have seen what the file contains — and everyone created here needs a password issued to them afterwards, from the users list." |
| app/(app)/admin/users/import/[batchId]/page.tsx:118 | {file name} | `Uploaded {date}` (data) |
| app/(app)/admin/users/new/page.tsx:33 | New user | "Creates the account with a one-time password you choose. There is no email invite — you hand the password over yourself, and they replace it the first time they sign in." |
| app/(app)/admin/users/page.tsx:250 | Manage Users | "Accounts are created here, never by self-service sign-up. Deactivate rather than delete — a rep who leaves still owns historical deals and residuals." |
| app/(app)/documents/manage/page.tsx:95 | Manage documents | "Add, rename, recategorise and delete. Everything here is visible to every active rep." |
| app/(app)/documents/page.tsx:79 | Document Center | "Company policies, agreements, forms and guides, published by the office. View, download or print any of them." |
| app/(app)/ghost-sheets/page.tsx:161 | Ghost Sheets | "Lightweight pre-lead capture. Convert one to promote it to a full lead." |
| app/(app)/leads/page.tsx:218 | Leads | "Filter by pipeline stage, follow-up date, or both. Agents see their own; admins see all." |
| app/(app)/marketing/manage/page.tsx:107 | Manage the library | "Publish, rename, recategorise and archive. Everything here is visible to every active rep." |
| app/(app)/marketing/page.tsx:78 | Marketing materials | "Sell sheets, rate cards and one-pagers, published by the office. Open one from a lead to record it against that deal." |
| app/(app)/merchants/page.tsx:323 | Merchants | "Agents see their own book; admins see the whole company." |
| app/(app)/notes/page.tsx:113 | Notes | "Notes across every lead, merchant, pre-app and ghost sheet, newest first. Agents see their own; admins see all. Notes cannot be edited — a correction is a new note on the record." |
| app/(app)/payouts/import/page.tsx:133 | Import residuals | "One file per processor and month. Nothing is added to the ledger until every row of a batch is accepted, so an import can wait here while its merchants are set up." |
| app/(app)/payouts/import/[batchId]/page.tsx:244 | {file name} | `{processor or "No processor"} · {month or "no month"} · Uploaded {date}` (data) |
| app/(app)/payouts/page.tsx:351 | Payouts | "Residual income by period, per merchant. Imported from the processor's monthly report." |
| app/(app)/payouts/[period]/page.tsx:206 | {period} | "Residual income per merchant, grouped by rep." |
| app/(app)/pre-apps/page.tsx:170 | Pre-Apps | "Merchant applications. Agents see their own; admins see the whole company and land on what needs review." |
| app/(app)/pre-apps/[id]/page.tsx:121 | {DBA} | `{legal business name}` (data) |
| app/(app)/proposals/page.tsx:181 | Proposals | "Hardware proposals, each with its full version history." |
| app/(app)/proposals/[quoteGroupId]/page.tsx:76 | {customer name} | link "{Lead/Merchant}: {customer}" or "Not linked to a lead or merchant" / "Linked record not visible to you"; "Rep: {name}" (data) |
| app/(app)/support-tickets/page.tsx:200 | Support Tickets | "Open tickets first. Agents see their own; admins see all." |
| app/(app)/tasks/page.tsx:85 | Tasks | "Tasks across every lead, merchant, pre-app and ghost sheet. Agents see their own; admins see all." |
| components/brand-catalog.tsx:80 | {brand name} | "No products yet." or `{n} devices, {m} add-ons · {k} inactive` (data) |
| components/pre-app-wizard-shell.tsx:200 | {DBA} | `Pre-app #{id} · changes save as you go.` (data + autosave notice) |

Data subtitles (7): merchants import batch, users import batch, payouts import batch, pre-apps/[id], proposals/[quoteGroupId], brand-catalog, pre-app-wizard-shell. Prose subtitles (22): every other row.
