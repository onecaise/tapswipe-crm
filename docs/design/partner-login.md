# Partner login: a second person working one rep's book

Design memo, 17 Dec 2026. **Scoping only. Nothing here is built**: no migration, no code, nothing run against dev or prod. Branch `partner-login-design`, cut from `master` at `ee8288e`.

## 0. The need, and the answer in one paragraph

A married couple works as one rep: one profile, one agent number, every account's `agent_id` pointing at that profile. The second person wants their own email and password and the same working access to that book. Today a login *is* a profile (`auth.users.id = profiles.id`), and every own-row rule compares the row's `agent_id` with `auth.uid()`. A second login therefore sees an empty CRM.

**Recommendation: build it as option C (§2): a delegation table plus one helper, `acting_agent_id()`, used only where the code compares an owner column with the caller.** Everywhere the code records *who did something* (audit actor, reply author, rate limits, the caller's own profile), it keeps `auth.uid()`. The ownership checks sit in 40 policies and 10 functions, and the Edge Functions already authorize through RLS, so the change is contained. With no delegation row, the helper returns `auth.uid()`, so the schema can ship with the feature off, and the existing suites prove nothing changed. Size: about 15–19 prompts over five phases (§6). I would build it rather than keep a shared login. The reasons, and the case for not building it, are in §8.

## 1. Inventory: everything that decides whose data a row is

Counts come from the schema as the 105 migrations actually build it. I applied every migration to a throwaway in-memory PGlite database and queried `pg_policies` and `pg_proc`, not the spec text, because the spec keeps superseded definitions alongside the live ones.

| Surface | Total | Reads `auth.uid()` | Ownership decisions to change |
| --- | --- | --- | --- |
| Tables in `public` | 39 (RLS on all) | — | 15 tables |
| RLS policies | 85 | 43, on 17 tables | 40 (plus 1 optional on `profiles`) |
| Functions in `public` | 94 (56 definer, 23 trigger) | 47 | 10, plus 2 audit triggers and 5 new guards |
| Views | 1 (`merchant_list`, `security_invoker`) | 0 | 0, because it follows RLS |
| Storage policies on `storage.objects` | 0 (signed URLs only) | — | 0 |
| Edge Functions | 16 | each reads the caller's id | 1 (`export-residuals` names), 0 otherwise |
| Next.js call sites using the caller's id as an owner | about 25 | — | about 25 |

### 1.1 Helpers

| Object | How it decides today | What a partner login needs |
| --- | --- | --- |
| `is_admin()` (definer) | `profiles.id = auth.uid() and role='admin' and is_active` | **Unchanged.** A partner's role is `agent`, and nothing may ever make it `admin` (§4). |
| `is_active_agent()` (definer) | the caller's own `is_active` | **Unchanged.** It still means "this login is enabled". Whether the principal is active is checked inside the new helper. |
| *(new)* `acting_agent_id()` (definer, stable) | — | Returns the principal's id when the caller is an active agent with a live delegation to an active agent principal. Returns `auth.uid()` for everyone else, and `null` when the delegation exists but the principal is inactive. |

### 1.2 RLS policies that compare an owner column with `auth.uid()` (43)

| Table | Policies | Today | Partner needs |
| --- | --- | --- | --- |
| `merchants` | SELECT | `agent_id = auth.uid() and is_active_agent()` or admin | the same check with `acting_agent_id()`; writes are already admin-only |
| `leads` | SELECT, INSERT, UPDATE | same | same swap; `with check` then forces `agent_id` = principal |
| `ghost_sheets` | SELECT, INSERT, UPDATE | same | swap |
| `pre_apps` | SELECT, INSERT, UPDATE | same | swap |
| `pre_app_owners`, `pre_app_terminal`, `pre_app_business_profile` | 4 each = 12 | `exists (pre_apps … agent_id = auth.uid())` | swap inside the `exists` |
| `support_tickets` | SELECT, INSERT, UPDATE | same | swap |
| `support_ticket_replies` | SELECT, INSERT | ticket owner = `auth.uid()`, and on insert `author_id = auth.uid()` | swap the **ticket-owner** test only; `author_id = auth.uid()` stays, because the author is the real person |
| `notes` | SELECT, INSERT | `agent_id = auth.uid()`. Today `agent_id` *is the author* (`lib/timeline.ts`). | swap, and add `created_by` (§3.1), because `agent_id` stops meaning the author |
| `tasks` | SELECT, INSERT, UPDATE | same as notes | swap, and add `created_by` |
| `quotes` | SELECT, INSERT (with a lead subquery), UPDATE | same | swap both comparisons |
| `quote_line_items` | SELECT, INSERT | `exists (quotes … agent_id = auth.uid())` | swap |
| `marketing_material_events` | SELECT, INSERT (with a lead subquery) | same | swap |
| `rep_payout_rows` | SELECT | same | swap. There is no client write path, so this access is read-only by construction. |
| `bug_reports` | SELECT, INSERT | the reporter's own reports | **Unchanged.** A bug report is personal. |
| `profiles` | SELECT | `id = auth.uid()` or admin | Optional: also `id = acting_agent_id()`, read-only (decision 4) |

The other 42 policies are admin-only, or "any active user" for reference data (`processors`, `products`, `brands`, `product_compatibility`, `marketing_materials`, `business_documents`). A partner reaches the reference data through their own `is_active_agent()`, with no change.

### 1.3 Functions (47 read `auth.uid()`)

**Ownership decisions that must use `acting_agent_id()` (10):**

| Function | Kind | Today | Change |
| --- | --- | --- | --- |
| `check_duplicates()` | definer | `'own'` vs `'redacted'` on `agent_id = caller` | test against the acting id, so the partner sees the principal's own matches in full. It still only warns. |
| `submit_pre_app()` | definer | `pa.agent_id = auth.uid()` | acting id. The split and rep-name snapshot already come from `pa.agent_id`'s profile, not the caller's, so it is already partner-safe. |
| `reopen_pre_app()` | definer | same | acting id |
| `pre_app_missing_fields()` | definer | same | acting id |
| `pre_app_secrets_presence()` | definer | same | acting id |
| `delete_draft_pre_app()` | definer | `app.agent_id is distinct from caller` | acting id (decision 6) |
| `delete_lost_lead()` | definer | same | acting id (decision 6) |
| `my_share_partners()` | definer | `caller` is a share party | acting id. It stays party-only: the result is the principal's own side. |
| `my_override_recipients()` | definer | `l.agent_id = caller` | acting id |
| `move_lead_to_lost()` | **invoker** | inserts a note with `agent_id = auth.uid()` | `agent_id` = the lead's owner, and `created_by = auth.uid()`. Without this, a partner's Lost move fails the new notes `with check`. |

**Audit triggers to adjust (2):** `log_cross_agent_change()` (on 10 tables) and `log_cross_agent_reply()`. Every partner write has actor ≠ owner, so today's code would log each one as `cross_agent_insert/update/delete`. That is correct attribution, but it buries real cross-book events. Change: when the actor is the owner's live delegate, the action becomes `delegate_insert/update/delete`. **Still no exception handler**: the trigger keeps failing closed.

**Guards to add to existing admin RPCs (5):** `set_user_role()` refuses promoting a live delegate. `set_agent_number()` refuses one. `move_merchants()` refuses a delegate as the target owner. `set_merchant_override()` and `set_merchant_rep_share()` refuse a delegate as recipient or party. Each is a single `if exists (…agent_delegates…)` line after `is_admin()`.

**Deliberately unchanged (35):**
- `is_admin`, `is_active_agent`.
- `update_own_full_name`, `clear_must_change_password` and `mark_notifications_viewed`: each edits the *caller's own* profile. The partner's name, password and bell watermark are their own.
- `accounts_in_city` and `record_pre_app_secret_reveal`: their rate limits are keyed on the person, so the couple gets two buckets of 30 an hour (see §4).
- About 30 admin-only definers (`approve_`/`decline_pre_app`, every `set_*`, the commits, the payout-period functions). They use `auth.uid()` only as the audit actor and fail `is_admin()` for a partner.

**Invoker functions that follow RLS with no change:** `dashboard_counts`, `search_crm`, `lead_board_counts`, `kpi_pre_app_months`, `kpi_residual_months`, `kpi_ticket_months`, `payout_period_summary`, `agent_payout_summary`, `convert_ghost_sheet_to_lead`, the `merchant_list` view. With the policies swapped, a partner's dashboard, KPI cards, lead board, global search and payouts index all show the principal's book.

### 1.4 Edge Functions (16)

All 16 follow `withSupabase` → `callerIsActive` → RLS → `supabaseAdmin`.

| Function | How it identifies the caller's data | Partner needs |
| --- | --- | --- |
| `create-user`, `deactivate-user`, `admin-reset-password`, `admin-change-email`, `stage-user-import`, `provision-user-batch`, `residual-import-file-url`, `parse-residual-import`, `export-report`, `export-merchants`, `stage-merchant-import` | `callerIsAdmin` | Nothing: a partner gets the same 403/404 as a rep. |
| `submit-pre-app-secrets` | finds the pre-app **through the caller's client** (RLS), writes as service role, audit `actor_id = userId` | Nothing. The swapped `pre_apps` policies let the partner fill in the principal's draft, and the audit names the partner. |
| `read-pre-app-secrets` | last four through RLS on `pre_apps`; `reveal` admin-only, before any lookup | Nothing. The partner gets last four, exactly like the rep, and a reveal is refused (decision 7). |
| `export-residuals` | ledger through RLS (never `supabaseAdmin`), names through a caller-scoped `profiles` read | The ledger works as is. Names come back blank unless `profiles` SELECT also admits the principal's row (decision 4) or the function reads the new `my_acting_context()` RPC. |
| `marketing-material-file-url`, `business-document-file-url` | any active user downloads; uploads admin-only | Nothing. |

Storage has no `storage.objects` policy at all. Every object leaves through a signed URL that one of these functions mints after authorizing, so storage needs no change.

### 1.5 Next.js

- **`agentId={profile.id}` used as the insert owner (about 20 sites):** the lead, ghost-sheet, pre-app, support-ticket, notes, tasks, marketing-event and quote forms. Each one becomes `profile.actingAgentId`. If any is missed, the insert fails loudly on the new `with check` rather than writing to the wrong book. That is the safe failure, and an e2e spec should catch it.
- **Other uses of the caller's id that mean "the book":** `loadMyTaskDigest(profile.id)` (dashboard), the residual summary link `/payouts/…/summary/${profile.id}`, `loadOwnShareViews(…, profile.id, …)`, and `viewerId` on the proposal builder. Each becomes the acting id.
- **Uses that mean the person, and stay `profile.id`:** `authorId` on a support-ticket reply, the bug-report launcher, the bell watermark, password change, own name.
- **Everyone / My accounts switch:** `accountScopeEligible` requires `role = 'admin'`, so a partner never sees it. Unchanged.
- **Global search:** `search_crm` is invoker, so it follows RLS. The `ownerId` prop is admin-only. Unchanged.
- **Notifications:** an RLS-driven feed of tickets and ghost sheets against the *caller's own* watermark. The partner sees the principal's new items on their own read/unread clock. Unchanged.
- **Dashboard:** every figure comes from the invoker functions above. Unchanged, apart from the task-digest id.
- `getCurrentProfile()` gains one RPC call, `my_acting_context()` (§3.1), which every layout already in a Suspense boundary can await.

## 2. Design options

### A. A central "effective agent id" fed by a column on `profiles`

`profiles.acts_for_profile_id`, and `auth.uid()` replaced by `effective_agent_id()` **everywhere**.
- *How:* one helper, a global search-and-replace.
- *Problems:* "everywhere" is wrong. About 35 of the 47 functions use `auth.uid()` as the audit actor, the reply author, a rate-limit key or the caller's own profile. Replacing those would log the principal as the actor of the partner's work, which breaks the core requirement. The column also needs a setter RPC, and `profiles` is the most sensitive table in the schema, where every new column means a new definer and more policy rules. A column also leaves no place for history (who granted the delegation, when it was revoked).
- *Size:* medium. *Risk:* high, because attribution is silently lost.

### B. A delegation table, widening only the policies a partner needs

`agent_delegates(delegate_user_id, principal_profile_id, read_only)`, and each needed policy gains `or exists (select 1 from agent_delegates …)`.
- *How:* 40 policies each get their own subquery. The definer functions get their own copies too.
- *Problems:* 40-odd hand-written copies of one rule (live, active principal, active delegate, not revoked). One copy that forgets `principal.is_active` leaks a deactivated rep's book. A per-row `exists` on hot tables is also exactly the per-row helper cost `docs/claude/perf-audit.md` measured.
- *Size:* medium–large. *Risk:* medium, because there are many places to get one wrong.

### C. Recommended: B's table, A's single helper, used only for ownership

- `agent_delegates` holds the relationship and its history. It is written only by two audited admin RPCs.
- `acting_agent_id()` is the only code that reads the table for access decisions. It encodes the full rule once.
- In the 40 policies and 10 functions listed in §1, the owner-column comparison `agent_id = auth.uid()` becomes `agent_id = (select acting_agent_id())`. Every other `auth.uid()` stays where it is.
- The `(select …)` wrapper makes Postgres evaluate the helper once per statement, not once per row.

Why it is better: a single place holds the rule. Identity and book become two separate words in the code. And with no delegation rows the helper is exactly `auth.uid()` for every user, so the change can ship dark and the existing 3,377 hermetic tests act as the equivalence proof.

*Size:* medium–large (§6). *Risk:* medium, concentrated in one 15-line function that gets the densest tests.

### D. Approaches outside the database (considered, not recommended)

- **Keep sharing one login.** Zero cost, but nothing records which spouse did what. Both people lose access at once on a deactivation, a ban or a forced password change. And a `must_change_password` reset hands a temporary password to two people.
- **Supabase identity linking** (a second sign-in method attached to the same `auth.users` row). It gives a second credential, but it is the same user, so the audit trail still shows one person. It is also tied to OAuth providers, not a second email and password.
- **Impersonation: an Edge Function mints a JWT with the principal's `sub`.** The function would hold the JWT secret, and every log would name the principal. It recreates the shared login with more attack surface. Rejected.

### On `profiles.manager_id`

**Not reusable. Keep it separate.**
- `manager_id` means "reports to". It drives the default override recipient (`lib/merchant-detail-data.ts`) and the dashboard's manager filter. The schema comment says outright that nothing reads it for access.
- Making it grant access would turn every existing reporting line into a data grant overnight. It would also point the wrong way (the manager would see the rep, not the partner act as the rep).
- It is one hop and `on delete set null`, which is the wrong lifecycle for a credential.

A separate table keeps "who I report to" and "whose book I work" apart.

## 3. The recommended option in detail

### 3.1 Migration outline (schema doc first, then one migration)

**Table `agent_delegates`**

```sql
create table agent_delegates (
  id           bigint generated always as identity primary key,
  delegate_id  uuid not null references profiles(id),   -- the partner's own login/profile
  principal_id uuid not null references profiles(id),   -- the rep whose book they work
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz,
  constraint agent_delegates_not_self check (delegate_id <> principal_id)
);
-- one live principal per partner; history kept
create unique index agent_delegates_one_live_per_delegate
  on agent_delegates (delegate_id) where revoked_at is null;
create index on agent_delegates (principal_id) where revoked_at is null;
```

- There are no `created_by` / `revoked_by` columns. `audit_log` records who did it, the same precedent as "no `committed_by`". This keeps the new `profiles` FKs at **two** (26 → 28, both `NO ACTION`).
- There is no `read_only` flag in v1 (decision 2). Payouts are already read-only for every rep, so "read-only residuals" comes free.
- No `agent_id` column. This is an admin-managed table like `merchant_overrides`, so step 1 of the four-step checklist does not apply. Steps 2–4 do:
  - `alter table agent_delegates enable row level security;`
  - one policy: `create policy "admin only select" on agent_delegates for select using (is_admin());`
  - grants: `grant select on agent_delegates to authenticated; grant select, delete on agent_delegates to service_role;` (`delete` is for the teardowns). There is **no insert or update grant to anyone**, and nothing to `anon`. The identity column needs no sequence grant, because nobody inserts as `authenticated`.

**Helper `acting_agent_id()`**: definer, `stable`, `set search_path = public`, `revoke all … from public; grant execute … to authenticated, service_role;`.

```sql
select case
  when not exists (select 1 from profiles where id = auth.uid() and is_active) then null
  when d.id is null then auth.uid()                          -- not a partner: today's behaviour
  when pr.is_active and pr.role = 'agent' and me.role = 'agent' then d.principal_id
  else null                                                  -- principal off, or roles wrong: no book at all
end
from profiles me
left join agent_delegates d on d.delegate_id = me.id and d.revoked_at is null
left join profiles pr on pr.id = d.principal_id
where me.id = auth.uid();
```

A delegation that is live but broken returns `null` and never falls back to `auth.uid()`, so a partner with a revoked principal never quietly gets a book of their own.

**Context RPC `my_acting_context()`**: definer, `stable`, the same grants. Built with `jsonb_build_object` so hidden fields are absent: `{ acting_agent_id, is_delegate, principal: { id, full_name, agent_number, is_active } }`. The `principal` key appears only for a delegate. Nothing about territory, manager, legal names or split goes in it.

**Admin RPCs** (definer, `is_admin()` first, `set search_path`, no exception handler, audited, a reason of 10–500 characters):
- `add_agent_delegate(delegate_id uuid, principal_id uuid, reason text)` refuses when:
  - the delegate is an admin, inactive, already a live delegate, a principal of anyone, holds an `agent_number`, or owns any row in the 10 owner tables or the ledger (otherwise that book would vanish from view);
  - the principal is not an active agent, or is itself a delegate (one hop only);
  - the delegate is a live override recipient or share party.

  It writes `audit_log (actor, 'add_agent_delegate', 'agent_delegates', id)`.
- `revoke_agent_delegate(delegation_id bigint, reason text)` sets `revoked_at` and is audited.

**Policy rewrite:** the 40 policies in §1.2, `drop policy` and `create policy` with the same names. The expression changes only `auth.uid()` → `(select acting_agent_id())` on the owner column. `support_ticket_replies.author_id = auth.uid()` and the two `bug_reports` policies are left as they are.

**Function edits:** the 10 functions, 2 triggers and 5 guards in §1.3, re-created with their existing privilege lines restated. Per the rule, `move_lead_to_lost` stays invoker.

**Authorship columns:** `notes.created_by` and `tasks.created_by`, `uuid not null default auth.uid()`, referencing `profiles`, which adds two more FKs (28 → 30). A backfill sets `created_by = agent_id`, which is true today because `agent_id` was the author. There is no client UPDATE grant on either column, and a `before insert` trigger forces `created_by := auth.uid()` for client roles: the column is supplied by the client and read by no policy, so it is trusted only from the trigger (the `documents.file_key` lesson). The panels then show the `created_by` name. Adding `created_by` to the other owner tables is decision 3.

**Housekeeping in the same commit:**
- `scripts/reset-business-data.sql`: `agent_delegates` joins `keep_tables`, because it is user configuration like `profiles`.
- `docs/claude/grants-inventory.md` and `tests/rls/grants-inventory.test.ts`.
- `tests/rls/user-imports.test.ts`: the FK count moves from 26 to 30.
- CLAUDE.md: a security-rules line on `acting_agent_id()` versus `auth.uid()`.

### 3.2 How the app shows it

- **Working for indicator.** For a delegate, a persistent bar under the topbar on every page in `(app)` reads "Working for **<principal name>** (agent <number>). Everything you add belongs to their book." It uses the `Callout` / neutral tokens, not a status colour. The sidebar keeps the partner's own name under the avatar, so both names are always visible.
- **Partner's own account page.** They can change only their own name and password (`update_own_full_name`, update-password). Nothing about the principal is editable or even shown beyond the name and number.
- **Manage Users.**
  - The partner's row: role "Agent", a "Partner of <principal>" tag, no agent number.
  - Its actions menu has Change email, Reset password, Deactivate and **Remove partner access**.
  - Role change, agent number, split and rep identity are absent for a partner (the RPCs refuse them anyway).
  - The principal's details panel lists "Partner login: <name>".
- **Creating a partner.** First create the user through the existing Add user flow (the `create-user` Edge Function, no change). Then, from the principal's details panel, **Add partner login…** lets the admin choose that user and type a reason, which calls `add_agent_delegate`. I chose two steps on purpose: folding delegation into `create-user` would add a third step to its rollback chain (delete the auth row if the profile insert fails, and now also if the delegation fails).
- **Removing a partner.** **Remove partner access** calls `revoke_agent_delegate`. The confirm dialog offers "and deactivate the login" (`deactivate-user`), recommended on by default. A revoked partner who is still active has an empty CRM.
- **Pages that do not apply** (`/admin/*`, Manage Users) stay hidden from a partner exactly as from a rep, because `lib/nav.ts` already branches on role.

### 3.3 Deactivation

| Event | Effect |
| --- | --- |
| Principal deactivated | The helper returns `null` for the partner, so every owner-scoped read and write is empty or refused at once, within the same request. Reference data and documents still load. The app shows "<principal> account is inactive". The partner's login is not banned automatically (decision 5). |
| Partner deactivated | The existing two layers (GoTrue ban, then `is_active`) apply. The principal is unaffected. |
| Delegation revoked | The partner sees nothing at once. The ban is the admin's choice in the same dialog. |
| Principal reactivated | Access returns, because the delegation row is still live. |

## 4. Security analysis

| Worst realistic mistake | How it is prevented | How it is tested |
| --- | --- | --- |
| **The partner sees a different rep's book** | The helper returns only the one live `principal_id`. The unique partial index allows one live principal per delegate. No policy reads `agent_delegates` directly. | An RLS matrix row for each of the 15 tables, partner against an unrelated rep's rows: zero rows visible and every write refused. A guard test fails if any policy compares `agent_id` with `auth.uid()` directly, or reads `agent_delegates` outside the helper (modelled on `row-cap-guard`). |
| **A rep grants themselves partner rights** | No insert or update grant on `agent_delegates`, and RLS has no write policy. The only writer is the admin RPC with `is_admin()` first. | As each role, a direct `insert`/`update` gives "permission denied" (grant layer), and each RPC called as a rep gives `PT403`. |
| **Escalation through the delegation itself** (partner becomes admin, partner of an admin, a chain, or a dormant book reappearing) | The helper requires both parties to have `role = 'agent'`. `set_user_role` refuses a live delegate. The add RPC refuses admins, chains, agent numbers and any owned rows. `is_admin()` is untouched. | Each refusal tested, plus a test promoting the principal to admin: the helper then returns `null` for the partner. |
| **The partner reads pre-app secrets they should not** | Secrets tables still have zero policies and zero grants. `read-pre-app-secrets` gives last four through RLS (the same as the rep). `reveal` is checked admin-only *before* any lookup, so the partner gets 403. | Live tests: partner last-four on the principal's pre-app gives 200; on another rep's gives 404; `reveal` gives 403. Audit `actor_id` is the partner. |
| **Service-role code bypasses RLS** | Every Edge Function authorizes through the caller-scoped client before `supabaseAdmin` (§1.4). The 56 definer functions were classified one by one (§1.3); the 10 that decide ownership switch to the helper, and the admin-only ones still fail `is_admin()`. | A live test per Edge Function as partner, principal, other rep and deactivated. A hermetic test listing every `prosecdef` function that mentions `agent_id` together with `auth.uid()`, pinned to the reviewed list, so a new one must be classified. |
| **Attribution lost** | `audit_log.actor_id` stays `auth.uid()` in every function and trigger. Partner writes are logged as `delegate_*`. Notes and tasks get `created_by`, forced by a trigger. | Hermetic: a partner insert, update and Lost move each produce audit rows with the partner as actor, and `created_by` cannot be spoofed. |
| **A deactivated principal's book stays reachable** | The helper checks `principal.is_active` on every statement, so there is nothing to cache. | Matrix column "principal deactivated". |
| **Rate limits doubled** (city search, reveal) | They are keyed per person by design. Reveal is admin-only, so only city search is affected: 2 × 30 an hour for one couple. | Accepted, documented, not tested further. |

## 5. Test plan

**Hermetic (PGlite, `tests/rls/partner-login.test.ts` plus extensions to existing files).**
- New personas in `seed()`: `PARTNER_ID` (delegate of `AGENT_ID`), the existing `OTHER_AGENT_ID`, the admin, and a deactivated variant of each through `asPlatform`.
- **RLS matrix:** {partner, principal, other rep, admin, deactivated partner, partner with deactivated principal, revoked partner} × the 15 owner tables × {select, insert own, insert with `agent_id` = self, insert foreign, update, delete}. Written as a table-driven test so the gaps show.
- **Per function:** the 10 changed functions and 5 new guards, each as partner, principal, other rep and admin. `prosecdef` stays false for the invoker set.
- **Equivalence:** the whole existing hermetic suite runs unchanged and must stay at 3,377. It has no delegation rows, so it proves today's behaviour holds for reps and admins. Add one explicit test: for every seeded non-delegate, `acting_agent_id() = auth.uid()`.
- **Grants:** `agent_delegates` and the two new functions in `grants.test.ts` and `grants-inventory.test.ts`. Policy-text tests for RLS enabled, as `processors.test.ts` does, because `ensure_rls` is not to be relied on.

**Live (`tests/live/`, stack + `functions serve`).**
- `submit-pre-app-secrets`, `read-pre-app-secrets` (last four and reveal), `export-residuals` (rows and names) and the two file-URL functions, as partner, principal, other rep, and partner with a deactivated principal.
- Every admin-only function as partner gives the rep's status.
- Uses `skipWhenFunctionsDown()` and `warmFunctions([...])`.

**e2e (Playwright).** Limited to what a person only finds by looking:
- The partner signs in and sees the "Working for" bar.
- Creates a lead, then converts it to a pre-app and submits.
- The principal sees the new records with the partner as author on notes.
- An admin adds and removes the partner in Manage Users.
- After removal the partner's lists are empty.
- Prove each spec by reverting the fix, per `docs/claude/testing.md`.

**Fixtures and teardown.** The brief mentions three drifting teardown lists. **There are four** (`docs/claude/payouts-and-teardown.md`):
- `scripts/seed-local-users.mjs` (`PROFILE_REFERENCES`)
- `tests/live/helpers/stack.ts`
- `e2e/fixtures/seed.ts`
- `seed-dev-local.mjs`

`agent_delegates` (both FKs) and `notes`/`tasks.created_by` go into all four, delegations cleared first. The profile-FK count test moves 26 → 30. Live tests clean `audit_log` before deleting users, as now.

## 6. Rollout

**Order:**
1. Schema doc, then migration, then hermetic suite green.
2. Push to dev with `npm run db:push`, after `migration list --linked`.
3. Live suite on the local stack.
4. Vercel preview against dev, partner flow checked by hand.
5. `scripts/push-prod-migration.ps1 -DryRun`, then the real prod push.
6. `functions:deploy export-residuals`, only if decision 4 goes the RPC way; otherwise no function changes.
7. Merge the app, then `npm run test:deployed`.
8. Create the real partner on prod last.

The schema is inert until a delegation row exists, so steps 1–7 change nothing for anyone.

**Rollback:**
- **Kill switch:** `revoke_agent_delegate` on the one row, which is instant, audited and needs no deploy.
- **App rollback:** revert the merge. The old app works against the new schema because for non-delegates the helper equals `auth.uid()` and `created_by` defaults itself.
- **Schema rollback** (only if the helper itself is wrong): a forward migration restoring the 40 policies and 10 functions from the previous migration's text, and dropping the table after revoking. Write it, and test it hermetically, before the prod push.

**Phases:**

| Phase | Content | Size | Prompts |
| --- | --- | --- | --- |
| 1 | Schema doc, table, helper, context RPC, add/revoke RPCs, grants, reset list | medium | 2–3 |
| 2 | Policy rewrite (40), function edits (10 + 2 triggers + 5 guards), `created_by` on notes/tasks, hermetic matrix and guard tests | large | 4–5 |
| 3 | App: `my_acting_context` in `getCurrentProfile`, about 25 call sites, Working-for bar, author names, Manage Users add/remove, inactive-principal screen | medium | 3–4 |
| 4 | Live tests, `export-residuals` names, four teardown lists, e2e specs | medium | 3–4 |
| 5 | Deploy dev, preview, prod dry run, prod, deployed tests, docs/CLAUDE.md, baselines | small–medium | 2–3 |
| **Total** | | **medium–large** | **about 15–19** |

## 7. Open decisions for Owen

1. **Scope as assumed?** Full work access to merchants (view), leads, ghost sheets, pre-apps including submit and secrets entry, tickets, proposals, notes/tasks and documents. Read-only residuals and payouts. No profile, role, rate or user changes, and never admin. *Recommend: yes, as written.*
2. **A read-only partner variant?** *Recommend: not in v1.* Add a `can_write` column later if a second case appears.
3. **`created_by` beyond notes and tasks** (leads, pre-apps, tickets, ghost sheets, quotes)? The audit log already names the partner for every write. *Recommend: notes and tasks only.* Each extra table means another `profiles` FK and another entry in all four teardown lists.
4. **Partner reads the principal's `profiles` row** (needed for the export names and the summary page heading)? Widening the SELECT policy is simpler, but shows legal names and split. The `my_acting_context()` RPC shows only name and number. *Recommend: the RPC.*
5. **Deactivating the principal also bans the partner?** *Recommend: no automatic ban.* Access already stops at once, and the admin dialog offers the ban.
6. **May the partner delete a draft pre-app or a lost lead,** as the rep can? *Recommend: yes*, because each is audited with the partner as actor.
7. **Partner sees last-four of secrets** (the rep's level) and never reveals? *Recommend: yes.*
8. **One principal per partner, and at most one partner per principal?** The design allows several partners per principal. *Recommend: allow several, enforce one principal per partner.*
9. **Audit label for partner work:** `delegate_*` rather than `cross_agent_*`. *Recommend: yes.*
10. **Until it ships, keep the shared login?** *Recommend: yes*, but rotate its password on the day the partner login goes live.

## 8. Build it, or keep sharing one login?

**Build it.** The cost is real (about 15–19 prompts, 40 policies and 10 functions touched, and a large test matrix), but the risk is controllable, for three reasons:
- Ownership is decided in a small, enumerable set of places, and the Edge Functions already defer to RLS.
- A single helper carries the whole rule, and it ships dark.
- The existing 3,377-test suite proves that reps and admins are unaffected.

A shared login defeats the audit trail this codebase is built around: every fail-closed audit row would name the wrong person. It also couples two people's access to one password reset and one ban.

**The honest case for not building:** if this is the only couple there will ever be, and Owen accepts that the CRM cannot tell the two of them apart, then a shared login costs nothing and the 15–19 prompts could go elsewhere. That is a business judgement, not a technical blocker.
