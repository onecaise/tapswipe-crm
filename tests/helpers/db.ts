import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const MIGRATIONS_DIR = path.join(process.cwd(), "supabase", "migrations");

/**
 * Minimal stand-in for the parts of Supabase's hosted platform that the
 * migrations depend on but don't create themselves.
 *
 * Kept as small as possible on purpose — every line here is a place where the
 * test environment could diverge from production. It provides exactly three
 * things:
 *
 *   1. the three Data API roles, so queries can run as a non-owner. This is
 *      what makes RLS apply at all: Postgres bypasses RLS for a table's owner,
 *      so running as the default superuser would silently pass every test.
 *      All three exist because the grants migration names all three.
 *   2. `auth.users`, which `profiles.id` references.
 *   3. `auth.uid()`, reading the `request.jwt.claims` GUC. This is how the real
 *      Supabase API layer exposes the caller's JWT to Postgres, so setting that
 *      GUC is a faithful stand-in for arriving with a valid access token.
 *
 * It does NOT grant table privileges. It used to, on the assumption that
 * Supabase grants them during project setup — but that auto-exposure is
 * deprecated and off by default now, so the grant block here was hiding the fact
 * that no migration granted anything: any project built from these migrations
 * alone is unreachable through PostgREST. (The currently linked project predates
 * the change and carries legacy blanket grants, which is why it kept working —
 * that is platform history, not something this repo can rely on.) Privileges now
 * come from 20260805200000_grant_data_api_roles.sql like everything else, which
 * means these tests would fail if that migration were dropped.
 */
const AUTH_SHIM = `
  do $$
  declare
    r text;
  begin
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
      if not exists (select 1 from pg_roles where rolname = r) then
        execute format('create role %I nologin', r);
      end if;
    end loop;
  end
  $$;

  create schema if not exists auth;

  create table if not exists auth.users (
    id uuid primary key,
    email text unique
  );

  create or replace function auth.uid()
  returns uuid
  language sql
  stable
  as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'sub')::uuid;
  $$;

  -- The platform's schema privilege, mirrored (checked on the local stack,
  -- 25 Nov 2026: has_schema_privilege('authenticated', 'auth', 'usage') is
  -- true, and for anon). A policy never needed it here -- its auth.uid() is
  -- resolved when the policy is created -- but a plpgsql INVOKER function
  -- resolves auth.uid() when it runs, as the caller (move_lead_to_lost,
  -- 20261125180000). No table in auth is granted to anyone.
  grant usage on schema auth to anon, authenticated, service_role;
`;

export const GRANTS_MIGRATION = "20260805200000_grant_data_api_roles.sql";
export const REVOKE_MIGRATION = "20260805210000_revoke_legacy_anon_grants.sql";
/** The audit fix: takes back what a plain `grant` could not remove. */
export const NARROW_GRANTS_MIGRATION =
  "20260811143000_narrow_grants_and_audit_trigger.sql";

/**
 * Every migration filename in apply order, minus the ones named.
 *
 * Only safe for a migration NOTHING LATER DEPENDS ON — it drops the named file
 * out of the middle and still applies everything after it. That is what the
 * grant regression tests want (they remove a grant migration to prove a later
 * one restores it). For "what did the schema look like before X" use
 * migrationsBefore, or a later migration referencing X's columns fails on a
 * missing relation and points nowhere near the test.
 */
export async function migrationsExcept(
  ...exclude: string[]
): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  return files.filter((f) => !exclude.includes(f));
}

/**
 * Every migration strictly BEFORE the named one, in apply order.
 *
 * The honest way to reconstruct a point in history, and the one a test wants
 * when it is about to apply that migration by hand and assert on what it did.
 * migrationsExcept cannot do this: it leaves the later files in, so anything
 * added after the excluded one is applied against a schema missing the columns
 * it was written for. 20261002161500 referencing leads.website is what first
 * made that concrete — the leads-status backfill test died on "column website
 * does not exist", in a migration the test is not about.
 */
export async function migrationsBefore(file: string): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const index = files.indexOf(file);
  if (index === -1) {
    throw new Error(`No such migration: ${file}`);
  }
  return files.slice(0, index);
}

/**
 * The named migration and every one AFTER it, in apply order: the other half of
 * migrationsBefore. Together they let a test seed rows that predate a
 * migration -- legacy merchants with no location, which merchants_location_
 * required now refuses to insert -- and then bring the schema up to date
 * around them, the way a real project got there.
 */
export async function migrationsFrom(file: string): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const index = files.indexOf(file);
  if (index === -1) {
    throw new Error(`No such migration: ${file}`);
  }
  return files.slice(index);
}

/**
 * Every migration up to AND INCLUDING the named one. For a test whose claim is
 * about the schema as one migration left it: "nothing that existed before
 * 20261014140000 differs after it" must not start failing because a later
 * migration deliberately changed a privilege.
 */
export async function migrationsThrough(file: string): Promise<string[]> {
  return [...(await migrationsBefore(file)), file];
}

/** Raw SQL of one migration, for tests that apply it mid-scenario. */
export async function readMigration(file: string): Promise<string> {
  return readFile(path.join(MIGRATIONS_DIR, file), "utf8");
}

/**
 * Stand-in grants for the regression tests only.
 *
 * Those tests apply a deliberate *subset* of migrations to prove a later
 * migration is load-bearing, and the grants migration can't go into an
 * arbitrary subset — it revokes on functions (is_active_agent,
 * convert_ghost_sheet_to_lead) that the earlier migrations haven't created yet.
 * Without any grants they'd fail on "permission denied" instead of on the
 * behaviour they're actually probing, which is a false pass waiting to happen.
 *
 * Applied ONLY when an explicit subset was requested. The normal path — every
 * migration, which is what all the real assertions run on — gets its privileges
 * from GRANTS_MIGRATION and nothing else.
 */
const SUBSET_GRANTS = `
  grant usage on schema public to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant usage on all sequences in schema public to authenticated;
`;

export type TestDb = PGlite;

/**
 * A fresh in-memory Postgres with the auth shim and migrations applied.
 *
 * @param migrationFiles Explicit migration filenames, in order. Defaults to
 *   every .sql file in supabase/migrations sorted by name (which is the same
 *   order the Supabase CLI applies them in). Passing a subset lets a test prove
 *   a migration actually changes behavior — see the regression test.
 */
export async function createTestDb(migrationFiles?: string[]): Promise<TestDb> {
  // pg_trgm has to be handed to the CONSTRUCTOR, unlike on a real server where
  // `create extension` is enough on its own. PGlite ships contrib extensions as
  // separate wasm bundles that are not loaded unless named here, so without
  // this line 20261002161500 fails with "could not open extension control file"
  // — and because every suite applies every migration, that is not one red test
  // but all of them, pointing at a file none of them are about.
  //
  // btree_gist, for exactly the same reason: 20261014130000's exclusion
  // constraint on merchant_rep_shares (no two shares on one merchant may
  // overlap) needs it for the `merchant_id with =` half.
  const db = new PGlite({ extensions: { btree_gist, pg_trgm } });

  await db.exec(AUTH_SHIM);

  const files =
    migrationFiles ??
    (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort();

  if (files.length === 0) {
    throw new Error(`No migrations found in ${MIGRATIONS_DIR}`);
  }

  for (const file of files) {
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
    try {
      await db.exec(sql);
    } catch (cause) {
      throw new Error(`Migration ${file} failed to apply: ${cause}`, { cause });
    }
  }

  if (migrationFiles && !migrationFiles.includes(GRANTS_MIGRATION)) {
    await db.exec(SUBSET_GRANTS);
  }

  return db;
}

/**
 * Run subsequent queries as the platform owner, bypassing RLS. Stands in for a
 * service-role Edge Function — used only to seed fixtures and to make
 * out-of-band changes (like deactivating an account) that an agent could never
 * make themselves.
 */
export async function asPlatform(db: TestDb): Promise<void> {
  await db.exec(`reset role; set request.jwt.claims = '';`);
}

/**
 * Run subsequent queries as `userId` would through the Supabase API — i.e. as
 * the `authenticated` role with that user's id in the JWT claims. Pass null for
 * an unauthenticated caller.
 */
export async function asUser(db: TestDb, userId: string | null): Promise<void> {
  await db.exec(`reset role;`);
  const claims = userId
    ? JSON.stringify({ sub: userId, role: "authenticated" })
    : "";
  await db.exec(`set request.jwt.claims = '${claims}';`);
  await db.exec(`set role authenticated;`);
}

export const ADMIN_ID = "11111111-1111-1111-1111-111111111111";
export const AGENT_ID = "22222222-2222-2222-2222-222222222222";
export const OTHER_AGENT_ID = "33333333-3333-3333-3333-333333333333";

/**
 * Seeds one admin and two agents, plus leads, ghost sheets, merchants,
 * documents, pre-apps (with owners, terminal, business profile and stand-in
 * ciphertext), support tickets and their replies, notes and tasks owned by each
 * agent.
 *
 * Two agents rather than one on purpose: with a single agent, a policy bug that
 * returned "all rows belonging to any agent" would be indistinguishable from
 * one that correctly returned "only my rows".
 *
 * Each agent gets one active and one inactive merchant, so the status filter can
 * be tested without it coinciding with the ownership filter — if every one of an
 * agent's merchants were active, "filtered by status" and "filtered by owner"
 * would produce the same rows and neither assertion would mean much.
 */
export async function seed(db: TestDb): Promise<void> {
  await asPlatform(db);
  // merchants_location_guard (20261013130000) refuses a new merchant with
  // no city or state, but seed() also runs against migration prefixes that
  // predate the columns -- so it asks the catalog which schema it is seeding.
  // Against a prefix the merchants are legacy-shaped (no location), which is
  // also exactly the shape the missing-location tests need.
  const hasLocation =
    (
      await rows(
        db,
        `select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'merchants'
            and column_name = 'city'`,
      )
    ).length > 0;
  const loc = (city: string, state: string) =>
    hasLocation ? `, '${city}', '${state}'` : "";
  // pre_app_tax_secrets (20261026140000) does not exist on older prefixes
  // either, so the agent draft's tax-ID stand-in is written only when it does.
  const hasTaxSecrets =
    (
      await rows(
        db,
        `select 1 from information_schema.tables
          where table_schema = 'public' and table_name = 'pre_app_tax_secrets'`,
      )
    ).length > 0;
  await db.exec(`
    insert into auth.users (id, email) values
      ('${ADMIN_ID}', 'admin@tapswipe.test'),
      ('${AGENT_ID}', 'agent@tapswipe.test'),
      ('${OTHER_AGENT_ID}', 'other@tapswipe.test');

    insert into profiles (id, full_name, role, is_active) values
      ('${ADMIN_ID}', 'Admin User', 'admin', true),
      ('${AGENT_ID}', 'Agent User', 'agent', true),
      ('${OTHER_AGENT_ID}', 'Other Agent', 'agent', true);

    -- Follow-up dates are relative to current_date so the leads list's
    -- date-window filter can be tested without hardcoding a calendar date.
    -- One of each bucket, and the only lead inside the other agent's 7-day
    -- window belongs to the *other* agent, so "filtered by date" and
    -- "filtered by owner" can't be mistaken for each other.
    insert into leads (agent_id, dba, next_followup_date) values
      ('${AGENT_ID}',       'Agent Lead A',     current_date - 3),
      ('${AGENT_ID}',       'Agent Lead B',     current_date),
      ('${AGENT_ID}',       'Agent Lead C',     null),
      ('${OTHER_AGENT_ID}', 'Other Agent Lead', current_date + 2);

    -- Ghost sheets: two open and one already-converted for the agent, one open
    -- for the other agent. The converted one lets the "already converted" path
    -- be tested without converting first, and the notes-less one covers the
    -- branch where conversion must NOT create a notes row.
    -- lead_id is resolved by dba rather than a hardcoded serial, so the fixture
    -- doesn't silently break if seed order changes.
    insert into ghost_sheets (agent_id, lead_id, dba, contact_name, contact_phone, notes, status)
    values
      ('${AGENT_ID}',       null, 'Agent Sheet Open',     'Ann Agent',  '555-0101', 'Met at the diner. Wants terminal pricing.', 'open'),
      ('${AGENT_ID}',       null, 'Agent Sheet No Notes', 'Ned Nonote', '555-0102', null,   'open'),
      -- Points at 'Agent Lead C', deliberately not 'Agent Lead A'.
      -- ghost_sheets.lead_id has no ON DELETE clause, so it defaults to
      -- NO ACTION: a referenced lead cannot be deleted. 'Agent Lead A' is kept
      -- unreferenced so the lead delete tests have a row they can actually
      -- remove. (The FK behaviour itself is asserted in leads.test.ts.)
      ('${AGENT_ID}',
        (select id from leads where dba = 'Agent Lead C'),
                                 'Agent Sheet Converted', 'Cal Convert', '555-0103', 'Already promoted.', 'converted'),
      ('${OTHER_AGENT_ID}', null, 'Other Sheet Open',     'Oli Other',  '555-0201', 'Other agent notes.', 'open');

    -- Every agent rate is 50 (they were 60, 55, 50 and 70): 20261030160000's
    -- merchants_split_zero_to_fifty refuses anything over 50, and refuses to
    -- run over a merchant outside it. 50 because the share suites divide these
    -- merchants 40 + 10, 30 + 20 and 25 + 25, and a share must total its
    -- merchant's rate; tests about another rate make their own merchant.
    insert into merchants (agent_id, mid, dba, legal_business_name, status, processor, split_agent_pct, split_company_pct${hasLocation ? ", city, state" : ""})
    values
      ('${AGENT_ID}',       'MID-AGENT-1', 'Agent Active Co',   'Agent Active Co LLC',   'active',   'TSYS',  50.00, 50.00${loc("Nashville", "TN")}),
      ('${AGENT_ID}',       'MID-AGENT-2', 'Agent Inactive Co', 'Agent Inactive Co LLC', 'inactive', 'Square', 50.00, 50.00${loc("Nashville", "TN")}),
      ('${OTHER_AGENT_ID}', 'MID-OTHER-1', 'Other Active Co',   'Other Active Co LLC',   'active',   'TSYS',  50.00, 50.00${loc("Nashville", "TN")}),
      ('${OTHER_AGENT_ID}', 'MID-OTHER-2', 'Other Other Co',    'Other Other Co LLC',    'other',    'PayBright', 50.00, 50.00${loc("Memphis", "TN")});

    -- Documents. owner_id is resolved by lookup rather than a hardcoded serial.
    -- One per agent against a merchant, plus one against a lead, so the
    -- owner_type/owner_id pair is exercised with more than a single shape.
    insert into documents (agent_id, owner_type, owner_id, doc_type, file_key, file_name, mime_type)
    values
      ('${AGENT_ID}', 'merchant',
        (select id from merchants where dba = 'Agent Active Co'),
        'Voided check',
        '${AGENT_ID}/merchant/1/11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'agent-voided-check.pdf', 'application/pdf'),
      ('${AGENT_ID}', 'lead',
        (select id from leads where dba = 'Agent Lead A'),
        'Statement',
        '${AGENT_ID}/lead/1/22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        'agent-statement.pdf', 'application/pdf'),
      ('${OTHER_AGENT_ID}', 'merchant',
        (select id from merchants where dba = 'Other Active Co'),
        'Driver''s license',
        '${OTHER_AGENT_ID}/merchant/3/33333333-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        'other-dl.jpg', 'image/jpeg');
  `);

  // Second exec on purpose, not for tidiness. PGlite's `exec` runs a script
  // through the simple query protocol and accumulates one result per
  // statement; past roughly this many statements in a single call it fails
  // with a bare "invalid message format" from the protocol parser, with no
  // indication of which statement is at fault. Splitting the script keeps
  // each call comfortably under that and makes a future failure point at
  // real SQL instead of at the transport.
  await db.exec(`
    -- Pre-apps: a draft and a submitted one for the agent, one draft for the
    -- other agent. Two statuses for the same agent for the same reason the
    -- merchants fixture has two — otherwise "filtered by status" and
    -- "filtered by owner" select the same rows and neither assertion means
    -- much.
    --
    -- Deliberately names only columns that exist in the INITIAL schema. The
    -- regression tests in merchants/deactivation/ghost-sheet-conversion build
    -- explicit migration *prefixes* and then call this function, so naming a
    -- column added by a later migration (split_agent_pct, decline_reason)
    -- breaks those suites with an error that looks nothing like their subject.
    -- Tests that care about the split set it themselves.
    --
    -- The transition flag is what lets the 'submitted' row exist at all:
    -- pre_apps_guard_transitions is BEFORE INSERT OR UPDATE as of
    -- 20260916104500, so every pre-app is born a draft and the four RPCs are
    -- the only route to any other status — including for the table owner this
    -- runs as. Setting the flag is the escape hatch that migration documents,
    -- and it is the fixture's to use because seeding a submitted pre-app the
    -- honest way would mean an SSN ciphertext per owner and an RPC call as a
    -- specific user, which is a whole Edge Function away from a PGlite helper.
    --
    -- Set and cleared around this one statement rather than left on for the
    -- block, mirroring the RPCs. The third argument, is_local, is true, which
    -- scopes it to the implicit transaction this multi-statement exec runs in,
    -- so even the explicit reset below is belt-and-braces: a throw mid-block
    -- cannot leave the guard disarmed for whatever runs next.
    --
    -- (No backticks in this comment on purpose. It lives inside a JS template
    -- literal, so a backtick here ends the string and the parse error lands
    -- nowhere near the cause -- the same trap as a literal backslash-x escape,
    -- which the note at the top of this file covers.)
    --
    -- A migration prefix that predates the trigger still works — set_config is
    -- core Postgres and a GUC nobody reads is inert.
    select set_config('tapswipe.pre_app_transition', 'on', true);

    -- A business address on each, because approve_pre_app() carries it onto
    -- the merchant and refuses a pre-app without a city and state
    -- (20261013130000). The columns are in the initial schema, so this is safe
    -- against every migration prefix. The agent's draft also says EIN type
    -- 'EIN', the kind of the tax-ID stand-in below (submit_pre_app() requires
    -- the two to match, 20261026140000); ein_type is in the initial schema too.
    insert into pre_apps (agent_id, status, dba_name, legal_business_name,
                          physical_address, city, state, zip, ein_type)
    values
      ('${AGENT_ID}',       'draft',     'Agent Draft App',     'Agent Draft App LLC',     '100 Main St',  'Nashville', 'TN', '37201', 'EIN'),
      ('${AGENT_ID}',       'submitted', 'Agent Submitted App', 'Agent Submitted App LLC', '200 Broadway', 'Nashville', 'TN', '37203', null),
      ('${OTHER_AGENT_ID}', 'draft',     'Other Draft App',     'Other Draft App LLC',     '9 Beale St',   'Memphis',   'TN', '38103', null);

    select set_config('tapswipe.pre_app_transition', '', true);

    -- Owners on the agent's draft: one controlling (51%) and one minority, so
    -- the "at least one owner at 51%+" submit rule has both a passing and a
    -- failing shape available without rewriting rows mid-test.
    insert into pre_app_owners (pre_app_id, owner_name, percent_owned)
    values
      ((select id from pre_apps where dba_name = 'Agent Draft App'), 'Ada Owner',  51.00),
      ((select id from pre_apps where dba_name = 'Agent Draft App'), 'Ben Minor',  49.00),
      ((select id from pre_apps where dba_name = 'Other Draft App'), 'Ozzy Other', 100.00);

    -- One row each, which is now all the unique constraint allows.
    insert into pre_app_terminal (pre_app_id, terminal_type, auto_batch)
    values ((select id from pre_apps where dba_name = 'Agent Draft App'), 'Ingenico', true);

    insert into pre_app_business_profile (pre_app_id, card_swiped_pct, card_keyed_pct)
    values ((select id from pre_apps where dba_name = 'Agent Draft App'), 60.00, 40.00);

    -- Ciphertext stand-ins, deliberately not real AES output: nothing in the
    -- PGlite suite decrypts anything. They exist so the tests can assert that
    -- these tables stay unreachable to every client role, and that deleting a
    -- parent cascades the ciphertext away. Inserted as the owner because no
    -- role holds a grant here — which is the point of the tables.
    --
    -- decode(..., 'hex') rather than a hex-escaped bytea literal on purpose.
    -- This SQL lives in a JS template literal, so a backslash-x escape is
    -- consumed by JavaScript before Postgres ever sees it: it becomes a real
    -- control byte in the query string and the connection dies with "invalid
    -- message format" from the protocol parser, naming no statement. decode()
    -- has no backslash to get wrong. (Do not write such an escape even in a
    -- comment on this line — JS does not care that it is a SQL comment.)
    insert into pre_app_owner_secrets (pre_app_owner_id, ssn_encrypted)
    values ((select id from pre_app_owners where owner_name = 'Ada Owner'),
            decode('0011', 'hex'));

    insert into pre_app_banking_secrets (pre_app_id, aba_routing_encrypted, account_number_encrypted)
    values ((select id from pre_apps where dba_name = 'Agent Draft App'),
            decode('0022', 'hex'), decode('0033', 'hex'));
  `);

  if (hasTaxSecrets) {
    await db.exec(`
      insert into pre_app_tax_secrets (pre_app_id, tax_id_type, tax_id_encrypted)
      values ((select id from pre_apps where dba_name = 'Agent Draft App'),
              'EIN', decode('0055', 'hex'));
    `);
  }

  // Third exec, same protocol-limit reason as the second.
  await db.exec(`
    -- Support tickets: the agent gets one of each status so "filtered by
    -- status" and "filtered by owner" cannot select the same rows, and the
    -- other agent's ticket is 'open' — the status the agent also has — so a
    -- filter that lost its ownership half would visibly pick it up.
    --
    -- merchant_id deliberately points at 'Agent Inactive Co', NOT
    -- 'Agent Active Co'. support_tickets.merchant_id has no ON DELETE clause,
    -- so it defaults to NO ACTION and a referenced merchant cannot be deleted —
    -- and 'Agent Active Co' is the row merchants.test.ts deletes. Pointing here
    -- broke that test with a bare FK error naming a table it has never heard
    -- of. Same reasoning as 'Agent Lead A' being kept unreferenced above.
    insert into support_tickets (agent_id, merchant_id, subject, message, status, category, priority)
    values
      ('${AGENT_ID}',
        (select id from merchants where dba = 'Agent Inactive Co'),
        'Terminal will not batch', 'Batches at 11pm, times out.', 'open',    'Hardware', 'High'),
      ('${AGENT_ID}',       null, 'Statement copy request', 'Needs June PDF.',  'pending', 'Billing',  'Normal'),
      ('${AGENT_ID}',       null, 'Old chargeback question', 'Resolved by ops.', 'closed',  'Billing',  'Low'),
      ('${OTHER_AGENT_ID}',
        (select id from merchants where dba = 'Other Active Co'),
        'Reprint receipts', 'Wants footer changed.', 'open', 'Hardware', 'Normal');

    -- Notes and tasks across THREE different owner_types, so a query that
    -- ignored owner_type would visibly over-collect. 'Agent Lead A' is id 1 in
    -- leads and 'Agent Active Co' is id 1 in merchants, which is the collision
    -- the composite index comment describes — a note on lead 1 must not appear
    -- against merchant 1.
    insert into notes (agent_id, owner_type, owner_id, body)
    values
      ('${AGENT_ID}', 'lead',
        (select id from leads where dba = 'Agent Lead A'),
        'Left voicemail Tuesday.'),
      ('${AGENT_ID}', 'lead',
        (select id from leads where dba = 'Agent Lead A'),
        'Called back, wants pricing by Friday.'),
      ('${AGENT_ID}', 'merchant',
        (select id from merchants where dba = 'Agent Active Co'),
        'Owner prefers texts.'),
      ('${AGENT_ID}', 'pre_app',
        (select id from pre_apps where dba_name = 'Agent Draft App'),
        'Waiting on the voided check.'),
      ('${OTHER_AGENT_ID}', 'lead',
        (select id from leads where dba = 'Other Agent Lead'),
        'Other agent note.');

    -- One overdue, one due today, one undated and one already completed, so the
    -- panel's ordering and the "open" count have distinct rows to prove.
    insert into tasks (agent_id, owner_type, owner_id, title, due_date, completed)
    values
      ('${AGENT_ID}', 'lead',
        (select id from leads where dba = 'Agent Lead A'),
        'Send pricing sheet', current_date - 2, false),
      ('${AGENT_ID}', 'lead',
        (select id from leads where dba = 'Agent Lead A'),
        'Confirm terminal count', current_date, false),
      ('${AGENT_ID}', 'merchant',
        (select id from merchants where dba = 'Agent Active Co'),
        'Order paper rolls', null, false),
      ('${AGENT_ID}', 'merchant',
        (select id from merchants where dba = 'Agent Active Co'),
        'Emailed statement', current_date - 5, true),
      ('${OTHER_AGENT_ID}', 'lead',
        (select id from leads where dba = 'Other Agent Lead'),
        'Other agent task', current_date, false);
  `);

  // NOT seeded here: support_ticket_replies. It arrived in 20260812154523, and
  // the regression suites build a database from a PREFIX of the migrations and
  // then call this function — so anything named here that a prefix has not
  // created yet fails those tests with "relation does not exist", pointing
  // nowhere near the cause. Same constraint as the column rule above.
  // tests/rls/support-ticket-replies.test.ts seeds its own thread instead.

  // Everything above is inserted by the platform owner, which has no auth.uid(),
  // so log_cross_agent_change() sees actor NULL against a real agent_id and
  // records a cross_agent_insert for every seeded merchant, lead, ghost sheet,
  // pre-app, ticket, note and task.
  //
  // Fixture setup is not application activity. Left in place it would put ~25
  // rows in audit_log before any test had done anything, and every assertion of
  // the form "no audit row was written" would be false for reasons having nothing
  // to do with the code under test. Cleared here rather than in resetData() so
  // that callers which seed directly (the live-stack suites do) get the same
  // clean slate.
  await db.exec(`delete from audit_log;`);
}

/**
 * Wipes and re-seeds the data without touching the schema.
 *
 * Spinning up a fresh PGlite per test gives clean isolation but costs ~2s each
 * in WASM init plus migration replay, which doesn't scale as tables are added.
 * Creating the database once per file and calling this in `beforeEach` keeps the
 * same isolation for a fraction of the time.
 *
 * `restart identity` resets the serial sequences, so row ids are stable across
 * tests. `cascade` picks up every table referencing profiles.
 *
 * The pre-app tables are named explicitly even though `cascade` would reach
 * them anyway: `restart identity` only resets the sequences of the tables
 * actually listed, so leaving them to the cascade would let their ids drift
 * upward test after test — and an assertion about a specific id would then
 * pass or fail depending on what ran before it.
 *
 * support_ticket_replies is the deliberate exception: naming it here would break
 * the regression suites, which truncate against a migration prefix that predates
 * the table. The cascade from support_tickets still removes its rows; only its
 * sequence drifts, and no test asserts a literal reply id.
 */
export async function resetData(db: TestDb): Promise<void> {
  await asPlatform(db);
  await db.exec(
    `truncate auth.users, profiles, merchants, leads, ghost_sheets, notes, tasks,
              support_tickets, documents,
              pre_apps, pre_app_owners, pre_app_terminal, pre_app_business_profile,
              pre_app_owner_secrets, pre_app_banking_secrets, pre_app_terminal_secrets
     restart identity cascade;`,
  );
  await seed(db);
}

/**
 * A partner login (docs/design/partner-login.md): its own auth user and
 * profile (role 'agent', active, no agent number, no records) plus one live
 * agent_delegates row to `principalId`. Written as the platform owner,
 * straight into the table, because the tests that use it are about what a
 * live delegation does to OTHER functions, not about add_agent_delegate()'s
 * rules (tests/rls/partner-login-delegates.test.ts covers those). Not part of
 * seed(): seed() also runs against migration prefixes that predate the table.
 * Returns the delegation id.
 */
export const PARTNER_ID = "55555555-5555-5555-5555-555555555555";

export async function seedPartner(
  db: TestDb,
  principalId: string = AGENT_ID,
  partnerId: string = PARTNER_ID,
): Promise<number> {
  await asPlatform(db);
  await db.exec(
    `insert into auth.users (id, email) values ('${partnerId}', 'partner-${partnerId.slice(0, 4)}@tapswipe.test')
       on conflict (id) do nothing;
     insert into profiles (id, full_name, email, role, is_active)
       values ('${partnerId}', 'Partner User', 'partner-${partnerId.slice(0, 4)}@tapswipe.test', 'agent', true)
       on conflict (id) do nothing;`,
  );
  const [row] = await rows<{ id: number }>(
    db,
    `insert into agent_delegates (delegate_id, principal_id)
       values ('${partnerId}', '${principalId}')
       returning id::int as id;`,
  );
  return row.id;
}

/** Convenience: run a query and return typed rows. */
export async function rows<T>(db: TestDb, sql: string): Promise<T[]> {
  const result = await db.query<T>(sql);
  return result.rows;
}

/** The two periods seedPayouts() writes, as PostgREST would send them. */
export const PAYOUT_PERIOD = "2026-07-01";
export const PAYOUT_PERIOD_PRIOR = "2026-06-01";

/**
 * The processor seedPayouts() gives its two batches, on a database new enough
 * to have rep_payout_batches.processor (20261030120000). Their months are
 * relative to now -- the review batch last month, the committed one the month
 * before -- because a batch month must sit inside the import window
 * (guard_payout_batch_period), which moves; a fixed month would start failing
 * in two years. The LEDGER rows keep PAYOUT_PERIOD and PAYOUT_PERIOD_PRIOR,
 * the fixed months the payout suites read. The review batch's STAGED rows
 * take the batch's own month wherever the batch has one, as the parser stages
 * them; until phase 13 they kept PAYOUT_PERIOD for the old
 * commit_residual_import(int), which filed a row by its own month and is
 * dropped by 20261104140000. (Its blocked row means no commit takes this batch
 * as seeded: every v3 caller stages its own rows with stageForCommit().)
 */
export const SEED_BATCH_PROCESSOR = "TSYS";

/**
 * The processor a test's own batches use: the seeded one, so a line a test
 * commits lands on the same merge key as the seeded line it re-imports
 * (the key has carried the processor since 20261030120000). freeBatchMonth
 * keeps them clear of seedPayouts' two months under the one-committed rule.
 */
export const FIXTURE_BATCH_PROCESSOR = SEED_BATCH_PROCESSOR;

/**
 * SQL for a month a new test batch can take: inside the import window (this UTC
 * month and the 24 before it, guard_payout_batch_period) and not yet used by
 * any batch of `processor`, newest first. Since 20261030140000 every new batch
 * needs a processor and month, and a committed one must be the only committed
 * batch for its pair; a fixture that inserts several batches gets a different
 * month for each this way, and none goes stale as the window moves.
 */
export function freeBatchMonth(processor = FIXTURE_BATCH_PROCESSOR): string {
  return `(select m::date
     from generate_series(date_trunc('month', now() at time zone 'UTC') - interval '24 months',
                          date_trunc('month', now() at time zone 'UTC'),
                          interval '1 month') as m
    where not exists (select 1 from rep_payout_batches b
                       where b.processor = '${processor}' and b.period = m::date)
    order by m desc limit 1)`;
}

/** Agent numbers seedPayouts() assigns -- a display code since phase 7. */
export const AGENT_NUMBER = "4471";
export const OTHER_AGENT_NUMBER = "9902";

export type PayoutFixtures = {
  /** Ledger row ids, by the shape each one is there to exercise. */
  rowIds: {
    /** AGENT_ID, current period, both money figures filled, MID matches a merchant. */
    filled: number;
    /** AGENT_ID, current period, figures null, MID matches nothing in merchants. */
    blank: number;
    /** AGENT_ID, prior period. */
    prior: number;
    /** OTHER_AGENT_ID, current period. */
    other: number;
  };
  batchIds: {
    /**
     * status 'review', with one clean row and one blocked row: unknown_mid on a
     * database with 20261030140000, unknown_agent on one from before it.
     */
    review: number;
    /** status 'committed'. */
    committed: number;
  };
};

/**
 * Seeds the rep_payout tables, and returns the ids it created.
 *
 * A separate helper rather than part of seed(), for the same reason seed() sets no
 * agent_number: seed() is also run against a migration SUBSET that predates these
 * tables (see tests/rls/deactivation.test.ts, which calls it with
 * `createTestDb([INITIAL_MIGRATION])`). Anything it touched that a prefix has not
 * created yet fails those suites with "relation does not exist", pointing nowhere
 * near the cause.
 *
 * Ids are returned rather than assumed. resetData() does clear these tables — the
 * `cascade` from profiles reaches them — but it does not name them, so their
 * sequences are not restarted and the ids drift upward test after test. Same
 * arrangement, and the same reason, as support_ticket_replies.
 *
 * Shape of the fixture, and why each part is there:
 *
 *   - Both agents have rows in the current period, so a policy bug returning
 *     "every row belonging to any agent" is distinguishable from one correctly
 *     returning "only mine".
 *   - AGENT_ID has a row in a SECOND period, so "filtered by period" and
 *     "filtered by owner" cannot be mistaken for one another.
 *   - One row has both money figures and one has neither, because null is a
 *     first-class state here ("not worked out yet") and the generated rep_payout
 *     column must be null for it.
 *   - One MID matches a seeded merchant and one matches nothing, since an
 *     unmatched MID is ordinary rather than an error.
 *   - The review batch carries one clean row and one blocked row, so "this batch
 *     cannot commit" is not the same thing as "this batch is empty".
 */
/**
 * Inserts a residual import batch the way this database version accepts one,
 * as whatever role is current, and returns its id. Where
 * rep_payout_batches.processor exists (20261030120000 on) it gets
 * FIXTURE_BATCH_PROCESSOR and a free month (freeBatchMonth): required on every
 * new batch since 20261030140000. On a database replayed to before that, the
 * batch it always got. `extra` adds columns as raw SQL values.
 */
export async function insertBatch(
  db: TestDb,
  fields: {
    status?: string;
    fileName?: string;
    extra?: Record<string, string>;
  } = {},
): Promise<number> {
  const fileName = fields.fileName ?? "file.xlsx";
  const columns: Record<string, string> = {
    imported_by: `'${ADMIN_ID}'`,
    file_key: `'test/${fileName}'`,
    file_name: `'${fileName}'`,
    status: `'${fields.status ?? "review"}'`,
    ...fields.extra,
  };
  if (await hasColumn(db, "rep_payout_batches", "processor")) {
    columns.processor ??= `'${FIXTURE_BATCH_PROCESSOR}'`;
    columns.period ??= freeBatchMonth(FIXTURE_BATCH_PROCESSOR);
  }
  const [{ id }] = await rows<{ id: number }>(
    db,
    `insert into rep_payout_batches (${Object.keys(columns).join(", ")})
     values (${Object.values(columns).join(", ")}) returning id`,
  );
  return id;
}

/**
 * Stages rows on a batch the way parse-residual-import leaves them for
 * commit_residual_import_v3 (20261030160000): at the BATCH's month, the file's
 * Processor cell the batch's processor, Income Type "Residuals", and the payee
 * and merchant resolved from merchants by MID as they stand now. As the owner.
 * Volume and residual default to 1000.00 and 100.00 (no warning).
 */
export async function stageForCommit(
  db: TestDb,
  batchId: number,
  staged: { mid: string; volume?: string; residual?: string }[],
): Promise<void> {
  await asPlatform(db);
  for (const [i, row] of staged.entries()) {
    await db.exec(`
      insert into rep_payout_import_rows
        (batch_id, row_number, mid_raw, merchant_name_raw, processor_raw, income_type_raw,
         period, agent_id, merchant_id, volume, residual_income)
      select b.id, ${i + 2}, '${row.mid}', 'File name', b.processor, 'Residuals',
             b.period, m.agent_id, m.id, ${row.volume ?? "1000.00"}, ${row.residual ?? "100.00"}
        from rep_payout_batches b
        left join merchants m on m.mid = '${row.mid}'
       where b.id = ${batchId}`);
  }
}

/** commit_residual_import_v3 as the admin; returns its jsonb. */
export async function commitV3(
  db: TestDb,
  batchId: number,
  confirmed: string[] = [],
): Promise<Record<string, number>> {
  await asUser(db, ADMIN_ID);
  try {
    const list = confirmed.length === 0
      ? "'{}'::text[]"
      : `array[${confirmed.map((c) => `'${c}'`).join(", ")}]`;
    const [{ result }] = await rows<{ result: Record<string, number> }>(
      db,
      `select commit_residual_import_v3(${batchId}, ${list}) as result`,
    );
    return result;
  } finally {
    await asPlatform(db);
  }
}

/** Whether a column exists, for a fixture that runs at more than one schema version. */
export async function hasColumn(db: TestDb, table: string, column: string): Promise<boolean> {
  const [{ n }] = await rows<{ n: number }>(
    db,
    `select count(*)::int as n from information_schema.columns
      where table_schema = 'public' and table_name = '${table}' and column_name = '${column}'`,
  );
  return n > 0;
}

export async function seedPayouts(db: TestDb): Promise<PayoutFixtures> {
  await asPlatform(db);

  await db.exec(`
    update profiles set agent_number = '${AGENT_NUMBER}' where id = '${AGENT_ID}';
    update profiles set agent_number = '${OTHER_AGENT_NUMBER}' where id = '${OTHER_AGENT_ID}';
  `);

  // merchant_id is resolved by MID lookup rather than a hardcoded serial, exactly
  // as the importer resolves it.
  await db.exec(`
    insert into rep_payout_rows
      (agent_id, period, mid, merchant_name, merchant_id,
       volume, average_ticket, total_cost, residual_income, rep_split_pct)
    values
      ('${AGENT_ID}', '${PAYOUT_PERIOD}', 'MID-AGENT-1', 'Agent Active Co',
        (select id from merchants where mid = 'MID-AGENT-1'),
        12400.00, 62.00, 310.00, 88.40, 60.00),
      ('${AGENT_ID}', '${PAYOUT_PERIOD}', 'MID-UNMATCHED', 'Corner Mart',
        null, 4200.00, 21.00, 105.00, null, null),
      ('${AGENT_ID}', '${PAYOUT_PERIOD_PRIOR}', 'MID-AGENT-1', 'Agent Active Co',
        (select id from merchants where mid = 'MID-AGENT-1'),
        11800.00, 59.00, 295.00, 84.10, 60.00),
      ('${OTHER_AGENT_ID}', '${PAYOUT_PERIOD}', 'MID-OTHER-1', 'Other Active Co',
        (select id from merchants where mid = 'MID-OTHER-1'),
        9900.00, 45.00, 250.00, 71.20, 50.00);

  `);

  // The seeded ledger lines are TSYS imports wherever the ledger has the
  // column, so a test batch (FIXTURE_BATCH_PROCESSOR) re-importing one merges
  // into it, as every re-import did before the processor joined the key.
  if (await hasColumn(db, "rep_payout_rows", "processor")) {
    await db.exec(`update rep_payout_rows set processor = '${SEED_BATCH_PROCESSOR}'`);
  }

  // Processor and month on the batches wherever the columns exist: required on
  // every new batch since 20261030140000. A database replayed to a point before
  // 20261030120000 has neither column, and gets the batches it always got.
  const hasBatchMonth = await hasColumn(db, "rep_payout_batches", "processor");
  const month = (back: number) =>
    `(date_trunc('month', now() at time zone 'UTC') - interval '${back} month')::date`;
  await db.exec(
    hasBatchMonth
      ? `
    insert into rep_payout_batches
      (imported_by, file_key, file_name, status, row_count, committed_at,
       processor, period)
    values
      ('${ADMIN_ID}', 'seed-review/July-2026.xlsx', 'July-2026.xlsx',
        'review', 2, null, '${SEED_BATCH_PROCESSOR}', ${month(1)}),
      ('${ADMIN_ID}', 'seed-done/June-2026.xlsx', 'June-2026.xlsx',
        'committed', 1, now(), '${SEED_BATCH_PROCESSOR}', ${month(2)});`
      : `
    insert into rep_payout_batches
      (imported_by, file_key, file_name, status, row_count, committed_at)
    values
      ('${ADMIN_ID}', 'seed-review/July-2026.xlsx', 'July-2026.xlsx',
        'review', 2, null),
      ('${ADMIN_ID}', 'seed-done/June-2026.xlsx', 'June-2026.xlsx',
        'committed', 1, now());`,
  );

  const hasBlockers = await hasColumn(db, "rep_payout_import_rows", "blockers");

  const [{ id: reviewBatch }] = await rows<{ id: number }>(
    db,
    `select id from rep_payout_batches where status = 'review' order by id desc limit 1`,
  );
  const [{ id: committedBatch }] = await rows<{ id: number }>(
    db,
    `select id from rep_payout_batches where status = 'committed' order by id desc limit 1`,
  );

  await db.exec(`
    insert into rep_payout_import_rows
      (batch_id, row_number,
       period_raw, agent_number_raw, mid_raw, merchant_name_raw,
       volume_raw, average_ticket_raw, total_cost_raw,
       period, agent_id, merchant_id, volume, average_ticket, total_cost,
       blocker, error)
    values
      -- Clean: resolves to a real rep, ready to commit.
      (${reviewBatch}, 2, 'Jul-26', '${AGENT_NUMBER}', 'MID-AGENT-2',
        'Agent Inactive Co', '5,100.00', '34.00', '$128.00',
        '${PAYOUT_PERIOD}', '${AGENT_ID}',
        (select id from merchants where mid = 'MID-AGENT-2'),
        5100.00, 34.00, 128.00,
        null, null),
      -- Blocked: a MID no merchant has (an agent number nobody holds, on a
      -- database from before 20261030140000). The one refusal fixed in the
      -- CRM rather than by re-uploading the file.
      (${reviewBatch}, 3, 'Jul-26', '7788', 'MID-STRANGER', 'Bayside Auto',
        '2,300.00', '18.00', '$61.00',
        '${PAYOUT_PERIOD}', null, null, 2300.00, 18.00, 61.00,
        ${
          hasBlockers
            ? "'unknown_mid', 'MID MID-STRANGER is not a merchant in the CRM.'"
            : "'unknown_agent', 'No rep has agent # 7788.'"
        });
  `);
  if (hasBlockers) {
    await db.exec(
      `update rep_payout_import_rows set blockers = array['unknown_mid']
        where batch_id = ${reviewBatch} and blocker = 'unknown_mid'`,
    );
  }
  // Staged at the batch's month, as the parser stages a row (phase 13; see
  // SEED_BATCH_PROCESSOR). A database from before the batch month has none.
  if (hasBatchMonth) {
    await db.exec(
      `update rep_payout_import_rows r set period = b.period
         from rep_payout_batches b
        where b.id = r.batch_id and r.batch_id = ${reviewBatch}`,
    );
  }

  const ledger = await rows<{ id: number; agent_id: string; period: string; mid: string }>(
    db,
    `select id, agent_id, period::text as period, mid
       from rep_payout_rows order by id asc`,
  );

  const find = (agentId: string, period: string, mid: string): number => {
    const row = ledger.find(
      (r) => r.agent_id === agentId && r.period === period && r.mid === mid,
    );
    if (!row) {
      throw new Error(
        `seedPayouts: no ledger row for ${agentId} / ${period} / ${mid}`,
      );
    }
    return row.id;
  };

  // Owner writes have no auth.uid(), so anything the fixture triggers would be
  // attributed to nobody. Nothing above fires log_payout_row_change (it is an
  // AFTER UPDATE trigger and these are inserts), but audit_log and the history
  // table are both cleared for the same reason seed() clears audit_log: fixture
  // setup is not application activity, and an assertion of the form "no history
  // row was written" must not already be false.
  await db.exec(`delete from audit_log; delete from rep_payout_row_history;`);

  return {
    rowIds: {
      filled: find(AGENT_ID, PAYOUT_PERIOD, "MID-AGENT-1"),
      blank: find(AGENT_ID, PAYOUT_PERIOD, "MID-UNMATCHED"),
      prior: find(AGENT_ID, PAYOUT_PERIOD_PRIOR, "MID-AGENT-1"),
      other: find(OTHER_AGENT_ID, PAYOUT_PERIOD, "MID-OTHER-1"),
    },
    batchIds: { review: reviewBatch, committed: committedBatch },
  };
}
