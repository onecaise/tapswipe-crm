# Grants inventory: tables created after `20261023120000`

Supabase stopped auto-granting Data API access to new tables on 30 Oct 2026. Since then, a table a
migration creates has exactly the grants that migration writes, and nothing else. This repo never
relied on the automatic grants: `20260805210000_revoke_legacy_anon_grants.sql` removed the old
default privileges (CLAUDE.md, "RLS and grants are two separate layers"). This file lists, for every
table a migration created after `20261023120000`, the exact table grants each Data API role should
hold, which migration sets them, and one read-only query that compares a project against the list.

Written in phase 13 of `docs/design/intake-and-reports.md` (4 Nov 2026). Pinned by
`tests/rls/grants-inventory.test.ts` (PGlite) and `tests/live/grants-inventory.test.ts` (the local
stack). Both run the query below **as written here**, and both fail on any table created after the
cutoff that is not in it.

## The seven tables

"none" means no privilege at all. "ALL" is `grant all`, which `information_schema` lists as the
seven privileges DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE and UPDATE.

| Table | Migration that sets the grants | `anon` | `authenticated` | `service_role` | Why |
| --- | --- | --- | --- | --- | --- |
| `agent_delegates` | `20261217163453_partner_login_delegates.sql` | none | SELECT | DELETE, SELECT | Partner logins (`docs/design/partner-login.md`). Admin SELECT by policy; written only by `add_agent_delegate()` / `revoke_agent_delegate()` (definer, audited). Nobody INSERT or UPDATE. The service role reads and deletes for the teardowns. |
| `merchant_import_batches` | `20261106120000_merchant_import.sql` | none | SELECT (+ column UPDATE on `status`, which `role_table_grants` does not list) | INSERT, SELECT, UPDATE | The merchant import's batches. Admin SELECT and Abandon by policy; `stage-merchant-import` writes as the service role; `commit_merchant_import()` (definer) commits. |
| `merchant_import_rows` | `20261106120000_merchant_import.sql` | none | SELECT | DELETE, INSERT, SELECT | The staged rows. Admin SELECT by policy; the service role stages them and clears them before a re-read. |
| `processors` | `20261023130000_processors.sql` | none | SELECT | SELECT | Reference list, changed only by migration. The service role reads it to check a chosen processor. |
| `pre_app_tax_secrets` | `20261026140000_pre_app_tax_secrets.sql` | none | none | ALL | The fourth secrets table: zero policies, no client grant, Edge Function only (CLAUDE.md, "Three tiers"). |
| `payout_period_closures` | `20261030120000_import_schema.sql` | none | SELECT | SELECT | Mark paid. Admin SELECT by policy; written only by `close_payout_period()` / `reopen_payout_period()` (definer). |
| `merchant_overrides` | `20261102120000_merchant_overrides.sql` | none | SELECT | DELETE, SELECT | Admin SELECT by policy; written only by its definer RPCs (set, end, cancel, and since `20261116120000` `set_merchant_override_funding`, which adds no grant). The service role reads and deletes for the teardowns. |

Each migration starts with `revoke all … from` the Data API roles (and `public` on the two tables
that have a sequence), then grants. That first revoke is load-bearing on the local stack: there,
the default ACL for tables `postgres` creates in `public` still hands `service_role` TRUNCATE,
REFERENCES, TRIGGER and MAINTAIN (`pg_default_acl`, checked 4 Nov 2026). A table that left out the
revoke would show those extra privileges for `service_role` here, and the tests would fail.

Sequences are not in `role_table_grants`, so they are not in the query.

- `pre_app_tax_secrets_id_seq`: `service_role` only (`grant all on sequence`).
- `merchant_overrides_id_seq`: no Data API role. Its inserts run as the owner inside definer
  functions.
- `agent_delegates_id_seq` (an identity column): no Data API role, for the same reason
  (`add_agent_delegate()`).
- `merchant_import_batches_id_seq`, `merchant_import_rows_id_seq`: USAGE for `service_role` only
  (`stage-merchant-import` inserts).
- `processors` and `payout_period_closures` have no sequence (natural keys).

The tests check the five sequences too.

## Views

Not in the query or its tests, which track tables (`create table`). One view exists since the cutoff:

| View | Migration | `anon` | `authenticated` | `service_role` | Why |
| --- | --- | --- | --- | --- | --- |
| `merchant_list` | `20261124120000_merchant_list_view.sql`, restated by `20261125120000_merchant_list_export_columns.sql` | none | SELECT | none | The merchants list page (phase 1a of `docs/design/merchants-and-dashboard.md`) and, since phase 1b, the rows `export-merchants` writes (read through the caller-scoped client, so still no `service_role` grant). **`security_invoker = true`**, so the caller's `merchants` and `profiles` policies apply; without it the view would run as its owner and bypass RLS. `20261125120000` appends `street`, `zip`, `split_company_pct` and `agent_code` and restates both the option and the grants. Each migration revokes all from every Data API role first (the local stack's default ACL would otherwise give `service_role` extra privileges). Pinned by `tests/rls/merchant-list-view.test.ts` and `tests/rls/merchant-bulk.test.ts`. |

## Column grants on an older table

`merchants` predates the cutoff, so it is not in the query. Since
`20261125160000_merchants_column_update_grants.sql`, `authenticated` holds SELECT, INSERT and DELETE on
the table and UPDATE on `dba, legal_business_name, mid, status, street, city, state, zip, date_added`
only; `agent_id` and `processor` change through the audited `move_merchants()` /
`set_merchants_processor()`. Pinned by `tests/rls/grants.test.ts` ("gives authenticated the 13
non-secret tables").

## Functions

Not in the query either (it reads `role_table_grants`). Every function below carries `revoke all … from
public` (and `from anon`) plus `grant execute … to authenticated, service_role` in its own migration;
`anon` and `PUBLIC` hold nothing. Pinned by `tests/rls/grants.test.ts` (anon list) and by each
function's own test.

| Function | Migration | Kind | Guard | Test |
| --- | --- | --- | --- | --- |
| `set_merchants_status(int[], text)` | `20261125130000_set_merchants_status.sql` | definer | `is_admin()` first (PT403) | `tests/rls/merchant-bulk.test.ts` |
| `move_merchants(int[], uuid, text, jsonb, boolean)` | `20261125140000_move_merchants.sql` | definer | `is_admin()` first (PT403) | `tests/rls/merchant-bulk.test.ts`, `tests/live/merchant-bulk.test.ts` |
| `set_merchants_processor(int[], text, text, jsonb, boolean)` | `20261125150000_set_merchants_processor.sql` | definer | `is_admin()` first (PT403) | `tests/rls/merchant-bulk.test.ts` |
| `lead_board_counts(uuid)` | `20261125170000_lead_board_counts.sql` | **invoker** | the caller's `leads` policy | `tests/rls/lead-board.test.ts` |
| `move_lead_to_lost(int, text, text)` | `20261125180000_move_lead_to_lost.sql` | **invoker** | the caller's `leads` and `notes` policies | `tests/rls/move-lead-to-lost.test.ts`, `tests/live/lead-board.test.ts` |
| `payout_period_summary()` | `20261201120000_payout_period_summary.sql` (**not applied anywhere yet**) | **invoker**, read-only (`stable`, `sql`) | the caller's `rep_payout_rows` policy | `tests/rls/payout-period-summary.test.ts`, `tests/live/payout-period-summary.test.ts` |
| `search_crm(text, int, uuid)` | `20261204120000_search_crm_owner_filter.sql` (re-created with a third argument; **not applied anywhere yet**) | **invoker**, read-only | the caller's policies on the five tables; the owner argument only narrows | `tests/rls/dashboard-and-search.test.ts`, `tests/rls/admin-as-agent.test.ts` |
| `search_users(text, int)` | `20261204121000_search_users.sql` (**not applied anywhere yet**) | **invoker**, read-only | `(select is_admin())` in its WHERE, then the `profiles` policy | `tests/rls/admin-as-agent.test.ts` |
| `agent_payout_summary(uuid)` | `20261204122000_agent_payout_summary.sql` (**not applied anywhere yet**) | **invoker**, read-only | the caller's `rep_payout_rows` policy, ANDed with the agent | `tests/rls/admin-as-agent.test.ts` |
| `delete_draft_pre_app(int, boolean)` | `20261204131000_delete_draft_pre_app.sql` (**not applied anywhere yet**) | definer | `is_admin()` or the active owner, else P0002; draft only (PT409) | `tests/rls/delete-drafts-lost.test.ts` |
| `delete_lost_lead(int, boolean)` | `20261204132000_delete_lost_lead.sql` (**not applied anywhere yet**) | definer | `is_admin()` or the active owner, else P0002; lost only (PT409) | `tests/rls/delete-drafts-lost.test.ts` |
| `kpi_residual_months(uuid, text)` | `20261204140000_kpi_residual_months.sql` (**not applied anywhere yet**) | **invoker**, read-only | the caller's `rep_payout_rows` policy; both arguments only narrow | `tests/rls/dashboard-kpis.test.ts` |
| `kpi_pre_app_months(uuid, text)` | `20261204141000_kpi_pre_app_months.sql` (**not applied anywhere yet**) | **invoker**, read-only | the caller's `pre_apps` policy | `tests/rls/dashboard-kpis.test.ts` |
| `kpi_ticket_months(uuid)` | `20261204142000_kpi_ticket_months.sql` (**not applied anywhere yet**) | **invoker**, read-only | the caller's `support_tickets` policy | `tests/rls/dashboard-kpis.test.ts` |
| `ledger_baseline_month()` | `20261204150000_ledger_baseline_month.sql` (**not applied anywhere yet**) | definer, one date | `is_admin()` or `is_active_agent()`, else null | `tests/rls/dashboard-kpis.test.ts` |
| `acting_agent_id()` | `20261217163453_partner_login_delegates.sql` (**not applied anywhere yet**) | definer, `stable`, one uuid | none needed: it answers for the caller only (null for an inactive caller) | `tests/rls/partner-login-delegates.test.ts` |
| `my_acting_context()` | `20261217163453_partner_login_delegates.sql` (**not applied anywhere yet**) | definer, `stable`, jsonb | none needed: the caller's own delegation only; `principal` absent unless an active partner login | `tests/rls/partner-login-delegates.test.ts` |
| `add_agent_delegate(uuid, uuid, text)` | `20261217163453_partner_login_delegates.sql` (**not applied anywhere yet**) | definer | `is_admin()` first (PT403) | `tests/rls/partner-login-delegates.test.ts` |
| `revoke_agent_delegate(bigint, text)` | `20261217163453_partner_login_delegates.sql` (**not applied anywhere yet**) | definer | `is_admin()` first (PT403) | `tests/rls/partner-login-delegates.test.ts` |

The same migration re-creates `set_user_role`, `set_agent_number`, `move_merchants`,
`set_merchant_override` and `set_merchant_rep_share` with one partner-login guard each and restates
their privilege lines (`revoke … from public`, `from anon`, `grant execute … to authenticated,
service_role`); no privilege changes.

`leads` and `pre_apps` predate the cutoff. Since `20261204130000_leads_pre_apps_no_client_delete.sql`
`authenticated` holds SELECT, INSERT and UPDATE on both and **no DELETE** (the two "admin delete only"
policies were dropped with it); the two functions above are the only delete path.

## Does any table rely on an automatic grant?

**No.** Checked 4 Nov 2026 in three ways:
- Each of the four migrations above writes every grant the table needs. (Phase 14 added
  `20261106120000`, which does the same for its two tables.)
- The local stack's catalog matched this list before phase 13 changed anything.
- No migration since the cutoff creates a table any other way (no `create table … as`, and no
  `like … including all`, which would copy a privilege).

So no fix migration was needed.

## The query

Read-only, one result table. Run it in the SQL Editor on dev or prod. Every row should say
`matches = true`. On a project that has not had the migration yet, `table_exists` is false and the
row does not match. (As of 4 Nov 2026 that is all four tables on prod, which has no migration
from `20261014120000` on.)

<!-- grants-inventory-query:start -->
```sql
with expected (table_name, grantee, privileges, set_by) as (
  values
    ('agent_delegates',        'anon',          '',                                                              '20261217163453'),
    ('agent_delegates',        'authenticated', 'SELECT',                                                        '20261217163453'),
    ('agent_delegates',        'service_role',  'DELETE, SELECT',                                                '20261217163453'),
    ('merchant_import_batches', 'anon',         '',                                                              '20261106120000'),
    ('merchant_import_batches', 'authenticated', 'SELECT',                                                       '20261106120000'),
    ('merchant_import_batches', 'service_role',  'INSERT, SELECT, UPDATE',                                       '20261106120000'),
    ('merchant_import_rows',    'anon',          '',                                                              '20261106120000'),
    ('merchant_import_rows',    'authenticated', 'SELECT',                                                        '20261106120000'),
    ('merchant_import_rows',    'service_role',  'DELETE, INSERT, SELECT',                                        '20261106120000'),
    ('merchant_overrides',     'anon',          '',                                                              '20261102120000'),
    ('merchant_overrides',     'authenticated', 'SELECT',                                                        '20261102120000'),
    ('merchant_overrides',     'service_role',  'DELETE, SELECT',                                                '20261102120000'),
    ('payout_period_closures', 'anon',          '',                                                              '20261030120000'),
    ('payout_period_closures', 'authenticated', 'SELECT',                                                        '20261030120000'),
    ('payout_period_closures', 'service_role',  'SELECT',                                                        '20261030120000'),
    ('pre_app_tax_secrets',    'anon',          '',                                                              '20261026140000'),
    ('pre_app_tax_secrets',    'authenticated', '',                                                              '20261026140000'),
    ('pre_app_tax_secrets',    'service_role',  'DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE', '20261026140000'),
    ('processors',             'anon',          '',                                                              '20261023130000'),
    ('processors',             'authenticated', 'SELECT',                                                        '20261023130000'),
    ('processors',             'service_role',  'SELECT',                                                        '20261023130000')
),
actual as (
  select g.table_name::text as table_name,
         g.grantee::text as grantee,
         string_agg(g.privilege_type::text, ', ' order by g.privilege_type::text) as privileges
    from information_schema.role_table_grants g
   where g.table_schema = 'public'
     and g.grantee in ('anon', 'authenticated', 'service_role')
   group by g.table_name, g.grantee
)
select e.table_name,
       e.grantee,
       e.set_by,
       to_regclass('public.' || e.table_name) is not null as table_exists,
       coalesce(nullif(e.privileges, ''), 'none') as expected,
       coalesce(a.privileges, 'none') as actual,
       to_regclass('public.' || e.table_name) is not null
         and coalesce(a.privileges, '') = e.privileges as matches
  from expected e
  left join actual a on a.table_name = e.table_name and a.grantee = e.grantee
 order by e.table_name, e.grantee;
```
<!-- grants-inventory-query:end -->

## Adding a table

A migration that creates a table in `public` after the cutoff has to do four things:
- write its own `revoke all` and `grant` lines (the four-step checklist in CLAUDE.md);
- add the table to the table above;
- add a row per Data API role to the query's `expected` list;
- add the same rows to `EXPECTED` in `tests/helpers/grants-inventory.ts`.

The tests compare the tables the migrations create since the cutoff with the query's list, so a
missing table fails them. If you change the query, keep it one statement with one result table:
the tests run it exactly as it appears between the two markers.
