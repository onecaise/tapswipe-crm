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

**A5. The bulk dialog is a native `<dialog>`, not a new library.** There is no Dialog primitive in
`components/ui`, and Radix Dialog would be a new dependency. `showModal()` gives what §4.5 asks for
— focus kept inside, the page behind inert, Escape closes — and focus is returned to the opener by
hand. Full width on a phone, a 36rem column from `sm`.

**A6. "Select all N matching" up to 1,000, the three changes up to 200.** The design shows "Select
all" disabled above 200 (the change limit) but also sets 1,000 as the export limit, and the build
prompt says the export takes "the filtered list the admin is looking at, capped at 1,000".
*Chosen:* select-all is offered up to 1,000 matching; above 200 the bar disables Assign agent,
Change status and Update processor and says "Narrow the filters to 200 or fewer to change them
together; up to 1,000 can be exported", and Export stays enabled. Above 1,000 select-all is
disabled. The database refuses more than 200 ids for a change in any case.

**A7. The preview's reason.** The functions require a reason of 10–500 characters on every call,
the preview included, but the design's dialog asks for the reason after the preview. *Chosen:* the
preview sends the reason typed so far or the placeholder `preview only` (a preview writes nothing,
so nothing records it); the apply requires the real one and the button refuses a short one.

**A8. Not changed: the primary button's contrast.** axe measures the brand red primary button
(`--primary` behind `--primary-foreground`) at 4.3:1, under WCAG AA's 4.5:1 for 14px text. It is the
same on every primary button in the app, so it is a design-system token question, not this build's;
the bulk spec excludes exactly that rule on `bg-primary` buttons and nothing else. *Owen to decide*
whether to darken the token.

## Part B — merchant page

**B1. Tabs live in a `(tabs)` route group.** The design leaves open how `print/` escapes the tab
layout ("its own route group or the layout skips the tab bar"). *Chosen:* the tab pages sit in
`app/(app)/merchants/[id]/(tabs)/`, with the layout there; `edit/` and `print/` stay beside the group
and get no tab bar. No URL changes.

**B2. The Residuals tab shows a rep every one of their own lines for the merchant**, adjustment lines
included, exactly as RLS returns them and as their statement labels them; the design names import
and override lines and is silent on adjustments, which the statement already shows the rep.

**B3. `date_added` stays client-writable in phase 2d.** The design's column list for the merchant
form's UPDATE grant omits `date_added`, but the edit form has always sent it and it does not change
who is paid. *Chosen:* it is in the grant, so the form keeps working; `agent_id` and `processor` are
out, as decided.

**B4. The edit form on an existing merchant no longer shows the owner and processor controls**; it
says where they change (the Admin menu) instead. Creating a merchant still picks both (an INSERT).

**B5. Existing tests that moved a merchant or set its processor with a client UPDATE** now do it the
way the product does — `move_merchants()` / `set_merchants_processor()`, previewed then applied — or,
where the test is about a trigger or a constraint that binds every writer, as the owner role (the role
the definer functions write as). Each kept its assertion; the rep and admin refusals are now stricter
(a `permission denied` from the grant, not a silent zero-row update). Files: `tests/rls/merchants`,
`merchants-admin-only-writes`, `audit-trigger`, `commit-residual-import-v3`, `merchant-default-rate`,
`merchant-location`, `processors`, `grants`; `tests/live/grant-surface`, `residual-import`.

## Part C — dashboard lead board

**C1. The hermetic shim now grants USAGE on schema `auth`** to the three Data API roles, as the
platform does (checked on the local stack). `move_lead_to_lost()` is security invoker, as the design
requires, and its plpgsql body resolves `auth.uid()` as the caller at run time; a policy's
`auth.uid()` is resolved when the policy is created, which is why nothing needed it before. No table
in `auth` is granted. `tests/live/lead-board.test.ts` proves the function on the real stack.

**C2. A move FROM Lost through `move_lead_to_lost()` is refused (22023, "This lead is already
lost.")**; the board never offers it, and moving out of Lost is the ordinary client UPDATE, which
clears `lost_reason` and leaves the note.

**C3. Mouse and Touch sensors rather than one Pointer sensor.** The design names `PointerSensor`
(5px) and `TouchSensor` (250ms). A Pointer sensor also handles touch, with the 5px rule, which would
start a drag on any finger slide and fight the board's scroll on an iPad. *Chosen:* `MouseSensor`
(5px) + `TouchSensor` (250ms press, 8px tolerance) + `KeyboardSensor`, which is the behaviour the
design describes for each device.

**C4. The keyboard drag records the column its arrows chose.** With seven columns in a scrolling
board, dnd-kit's KeyboardSensor scrolls the board instead of moving the card once the next column is
past the middle, so its collision "over" stays on the old column (measured: a keyboard drop from
Contacted landed back in Contacted). The arrow keys now step through the board's stage order,
announce the column, scroll it into view, and the drop uses that column.

**C5. A chosen "Move to…" stage is applied when the menu has closed**, and the moved card's button
takes focus once its save finishes (it is disabled while in flight). Moving the card while its menu
was still open unmounted the menu mid-close and left focus on the page body.

**C6. The admin's rep filter lists active reps**, like the old dashboard bar's rep list did not
(it listed every profile). A deactivated rep's leads are still on the all-reps board.
