# Merchants and dashboard build: decisions the design did not settle

Written during the build of the last three pieces of `docs/design/merchants-and-dashboard.md`
(25 Nov 2026): Part A (`merchants-1b`: bulk actions and the Excel export), Part B
(`merchant-page`: the tabbed merchant page and the Admin menu) and Part C (`dashboard-board`: the
lead board). The rule for each entry: where the design is silent, take the option that cannot change
pay or expose another rep's data, write the question down here, and keep going. The design doc wins
over the build prompt where they differ; those differences are recorded here too.

Each entry: the question, what was chosen, and why.

## Part A — bulk actions and export

**A1. "Refuse a merchant whose payout month is paid" (build prompt) vs the design's refusal list.**
The prompt asked that every pay-affecting bulk action refuse a merchant whose payout month is paid,
"the way `set_merchant_override_funding` does". The design (§1.5.3) lists the refusals for a move as
`live_share`, `live_override`, `target_inactive`, `target_not_found`, `not_found` (plus
`changed_since_preview`), and says "Months marked paid never change; a correction there is an
adjustment line."
*Chosen:* the design's list, **no blanket paid-month refusal**. A move or processor change writes no
ledger line; a committed month changes only by a replace, and a replace is already refused once the
month is paid (`commit_residual_import_v3`, `delete_payout_period`). So a paid month cannot change
through these functions in any case. `set_merchant_override_funding` refuses a paid month because a
funding change makes that month *pending a replace* (and Mark paid checks for it); a move creates no
such pending state. Refusing every merchant that has any paid month would make every established
merchant unmovable, which is not what the design describes.
*Pinned by:* `tests/rls/merchant-bulk.test.ts`, "never touches a paid month" — after a move the paid
month's ledger lines keep their payee, and a replace of that month is still refused.
*Owen to confirm:* if a paid-month refusal of some narrower kind was meant (for example "the
merchant's latest committed month is not yet paid", i.e. refuse while an unpaid month could still be
replaced to the new owner), it is a one-line addition to both functions.

**A2. Duplicate or null ids in a bulk call.** The design says "1–200 distinct ids". *Chosen:* a
duplicate or a null id is refused (22023), not silently de-duplicated, so the count the admin
confirmed is the count acted on.

**A3. The audit `detail` for a move names people by name, not uuid.** `'<from name> -> <to name>;
reason: <reason>'`, each name cut to 200 characters so the detail fits its 1000. The `row_id` (the
merchant) and `actor_id` are exact; the names are for the person reading the Activity tab.

**A4. The export's columns needed four more on the view.** The export reads through `merchant_list`
(design §1.5, step 3), which did not carry street, ZIP, company rate or the owner's agent code. They
are appended by their own migration, `20261125120000_merchant_list_export_columns.sql`, which
restates `security_invoker` and the grants. No new access: the same two tables, the same policies.
