# Dashboard feature inventory (before the KPI redesign, 4 Dec 2026)

Every widget, filter and link on `/dashboard` as built on `dashboard-kpis`'s base
(`delete-drafts-lost`, which includes Part A's "Everyone / My accounts"), taken
**before** Part C changed anything. The rule for Part C: **move things, never
remove them.** `e2e/dashboard-inventory.spec.ts` asserts that each item below
still exists after the redesign; a row removed here must be removed from that
spec in the same commit, with the reason.

| # | Item | Who | What it is / where it links | Selector the spec uses |
| --- | --- | --- | --- | --- |
| 1 | Page header "Welcome back, *name*" | all | `PageHeader` title, the role badge under it | heading `/Welcome back/` |
| 2 | Role badge | all | `admin` / `agent` | text in the header |
| 3 | "Viewing: My accounts" note | admins with an agent number, in My accounts | `AccountScopeNotice` (Part A) | `account-scope-notice` |
| 4 | The five-figure strip | all | `dashboard_counts()`: Ghost sheets, Unconverted leads, Pre-apps, Active merchants, Open tickets (red accent); follows the admin's `?rep=` and My accounts | `dashboard-strip`, 5 × `[data-slot=stat-card]` |
| 5 | Lead board section, heading "Leads" — **renamed "Sales pipeline" by Part C** (same section and id) | all | `#lead-board-heading` | heading "Sales pipeline" (level 2) |
| 6 | Rep filter (select "Rep" + "Show") | admins, Everyone mode | GET form to `/dashboard?rep=` | label "Rep", button "Show" |
| 7 | "N leads need a stage — review" | when stray statuses exist | link to `/leads` | `needs-review` |
| 8 | Phone stage chips | below `md` | nav "Lead stages", links `?stage=` | nav "Lead stages" |
| 9 | Seven stage columns | all | New, Contacted, Qualified, Proposal sent, Application sent, Nurturing, Lost; region named "*Stage* (*count*)" | region `/^New \(\d+\)$/` etc. |
| 10 | Lead card: DBA link | all | `/leads/<id>` | link with the DBA |
| 11 | Lead card: contact name | all | text | — |
| 12 | Lead card: follow-up / "Overdue —" date — **now "Follow up · Overdue · date"** with a calendar icon (Part C) | all | destructive colour when overdue | — |
| 13 | Lead card: rep name — **now an initials chip**, full name on hover and for screen readers (Part C) | admins, all reps | text | card contains the rep's full name |
| 14 | Drag handle | `md` and up | "Drag *DBA*" button; mouse, touch and keyboard drag | button `/^Drag /` |
| 15 | "Move to…" menu | all sizes | dropdown of the other six stages | button "Move *DBA* to…" |
| 16 | Lost dialog | all | reason required, `move_lead_to_lost()` | dialog "Why was … lost?" |
| 17 | "Show N more" | column with more than 20 | loads the next 20 in place | button `/^Show \d+ more$/` |
| 18 | Board status live region | all | announcements and errors | `board-status` |
| 19 | "No leads here." — **now a dash on screen**, the words kept for screen readers (Part C) | empty column | text | column contains "No leads here." |
| 20 | "Your tasks" digest | all | heading, overdue group (links `/tasks?filter=overdue`), due in 7 days, "All open tasks" link, truncation note | heading "Your tasks" |
| 21 | "Only your own tasks." | admins | under the tasks heading | `tasks-own-work` |
| 22 | Missing-location callout | admins, when > 0 | link `/admin/merchants/missing-location` | `missing-location-count` |
| 23 | "Find accounts in a city" | all | `CityAccountsSearch` (audited, rate-limited) | heading "Find accounts in a city" |
| 24 | Top bar (layout, not the page) | all | search box (+ Users group for admins), switch, bell, sign-out | — |

Part C adds the KPI filter row, the "Data as of" line, the KPI cards and the
restyled pipeline card around items 5–19. Nothing above is removed: the strip
(4) stays as the record-count row under the KPI cards, and the board keeps every
control, selector and behaviour, restyled only.
