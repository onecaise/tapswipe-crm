// Privilege-layer tests: who may touch a table at all, independent of which
// rows RLS would then show them.
//
// The rest of tests/rls asserts row visibility. That is a different question
// from this one, and the two failed apart: the policies were correct for months
// while `permission denied for table profiles` was the real answer PostgREST
// gave, because no migration granted anything. So the grant surface gets its own
// assertions.
//
// The interesting case is not today's privileges but tomorrow's table. Supabase's
// older project init installed default privileges that auto-grant every new table
// to anon and authenticated at CREATE time, which is why the linked project has
// blanket grants nobody wrote. A plain revoke cannot reach that; the scenario
// below reproduces the legacy state and proves the revoke migration closes it.

import { describe, expect, it } from "vitest";

import {
  GRANTS_MIGRATION,
  NARROW_GRANTS_MIGRATION,
  REVOKE_MIGRATION,
  createTestDb,
  migrationsExcept,
  readMigration,
  rows,
  type TestDb,
} from "../helpers/db";

/** The four privileges, alphabetical — the order tablePrivileges() returns. */
const ALL_TABLE_PRIVILEGES = ["DELETE", "INSERT", "SELECT", "UPDATE"];

/**
 * Which of the four DML privileges `role` holds on `table`.
 *
 * Deliberately only four. The privileges RLS cannot filter are asserted
 * separately by nonDmlPrivileges() below, because mixing them into this list
 * would let a TRUNCATE grant hide inside an expected-set comparison.
 */
async function tablePrivileges(
  db: TestDb,
  role: string,
  table: string,
): Promise<string[]> {
  const result = await rows<{ privilege: string }>(
    db,
    `select p as privilege
       from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
      where has_table_privilege('${role}', '${table}', p)
      order by p`,
  );
  return result.map((r) => r.privilege);
}

/**
 * The privileges that `GRANT ALL` adds beyond DML, and that RLS says nothing
 * about.
 *
 * TRUNCATE is the one that matters: **RLS does not apply to it**, so a role
 * holding TRUNCATE can empty a table no matter how careful every policy on it
 * is. The audit found all 13 tables carrying `GRANT ALL` to `authenticated` on
 * both the local stack and the linked project — a plain `grant` only adds, and
 * the legacy blanket grant was only ever revoked from `anon`.
 */
async function nonDmlPrivileges(
  db: TestDb,
  role: string,
  table: string,
): Promise<string[]> {
  const result = await rows<{ privilege: string }>(
    db,
    `select p as privilege
       from unnest(array['TRUNCATE','REFERENCES','TRIGGER']) p
      where has_table_privilege('${role}', '${table}', p)
      order by p`,
  );
  return result.map((r) => r.privilege);
}

/** Which sequence privileges `role` holds. */
async function sequencePrivileges(
  db: TestDb,
  role: string,
  sequence: string,
): Promise<string[]> {
  const result = await rows<{ privilege: string }>(
    db,
    `select p as privilege
       from unnest(array['USAGE','SELECT','UPDATE']) p
      where has_sequence_privilege('${role}', '${sequence}', p)
      order by p`,
  );
  return result.map((r) => r.privilege);
}

async function canExecute(
  db: TestDb,
  role: string,
  signature: string,
): Promise<boolean> {
  const [row] = await rows<{ ok: boolean }>(
    db,
    `select has_function_privilege('${role}', '${signature}', 'execute') as ok`,
  );
  return row.ok;
}

describe("grant surface after all migrations", () => {
  it("gives authenticated the 13 non-secret tables and nothing on the secrets tables", async () => {
    const db = await createTestDb();

    // merchants lost its TABLE-wide UPDATE in 20261125160000: the edit form's
    // columns are granted one by one, and the owner and the processor are not
    // among them (move_merchants() / set_merchants_processor() are the path).
    expect(await tablePrivileges(db, "authenticated", "merchants")).toEqual([
      "DELETE",
      "INSERT",
      "SELECT",
    ]);
    {
      const [cols] = await rows<{ granted: string[]; withheld: string[] }>(
        db,
        `select array_agg(column_name::text order by column_name::text)
                  filter (where has_column_privilege('authenticated', 'public.merchants', column_name, 'UPDATE')) as granted,
                array_agg(column_name::text order by column_name::text)
                  filter (where not has_column_privilege('authenticated', 'public.merchants', column_name, 'UPDATE')) as withheld
           from information_schema.columns
          where table_schema = 'public' and table_name = 'merchants'`,
      );
      expect(cols.granted).toEqual([
        "city", "date_added", "dba", "legal_business_name", "mid", "state", "status", "street", "zip",
      ]);
      expect(cols.withheld).toEqual(expect.arrayContaining([
        "agent_id", "processor", "split_agent_pct", "split_company_pct", "pre_app_id", "updated_at", "created_at", "id",
      ]));
    }

    // tasks keeps all four verbs, and this pins why: unlike notes it has an
    // UPDATE policy (`completed` is a checkbox whose purpose is to be toggled),
    // and an admin-only DELETE policy still backs the DELETE verb. Audited
    // alongside the notes revoke in 20260812143407 and found clean.
    //
    // Since 20261218150714 (partner login, step 2) its UPDATE is column-level:
    // exactly the eight columns the table-wide grant covered before, and NOT
    // created_by, the real author, which no client may rewrite. (notes has no
    // UPDATE grant at all, so its created_by needed nothing.)
    expect(await tablePrivileges(db, "authenticated", "tasks")).toEqual([
      "DELETE",
      "INSERT",
      "SELECT",
    ]);
    for (const table of ["tasks", "notes"]) {
      const [cols] = await rows<{ granted: string[] | null; withheld: string[] | null }>(
        db,
        `select array_agg(column_name::text order by column_name::text)
                  filter (where has_column_privilege('authenticated', 'public.${table}', column_name, 'UPDATE')) as granted,
                array_agg(column_name::text order by column_name::text)
                  filter (where not has_column_privilege('authenticated', 'public.${table}', column_name, 'UPDATE')) as withheld
           from information_schema.columns
          where table_schema = 'public' and table_name = '${table}'`,
      );
      if (table === "tasks") {
        expect(cols.granted).toEqual([
          "agent_id", "completed", "created_at", "due_date", "id", "owner_id", "owner_type", "title",
        ]);
        expect(cols.withheld).toEqual(["created_by"]);
      } else {
        expect(cols.granted, "notes is append-only").toBeNull();
      }
    }

    // documents is SELECT-only since 20261013121000 closed the legacy
    // per-record upload path. It was SELECT, INSERT, DELETE (UPDATE went in
    // 20260811173000); the one policy left is admin SELECT, so a rep reads zero
    // rows and nobody signed in can write. tests/rls/documents.test.ts asserts
    // the behaviour; this pins the grant itself.
    expect(await tablePrivileges(db, "authenticated", "documents")).toEqual([
      "SELECT",
    ]);

    // notes is narrower for a different reason: append-only by design, so a
    // note can be added and removed by an admin but never rewritten. Same dead
    // UPDATE grant as documents, revoked one migration later by
    // 20260812143407 — it was the last verb in the schema that no policy
    // backed.
    expect(await tablePrivileges(db, "authenticated", "notes")).toEqual([
      "DELETE",
      "INSERT",
      "SELECT",
    ]);

    // support_ticket_replies is append-only like notes, and was created that way
    // rather than narrowed later — a new table gets the verbs its policies back
    // and no more, which is what keeps the rule above exception-free.
    expect(
      await tablePrivileges(db, "authenticated", "support_ticket_replies"),
    ).toEqual(["DELETE", "INSERT", "SELECT"]);

    // bug_reports has no DELETE and that is the design: a report is cleared by
    // setting status, so the row survives for review. The UPDATE is backed by
    // the admin-only "admin resolves" policy — granted, and unreachable for a
    // rep, which is the policy's job rather than the grant's.
    expect(await tablePrivileges(db, "authenticated", "bug_reports")).toEqual([
      "INSERT",
      "SELECT",
      "UPDATE",
    ]);

    // profiles is narrower still: SELECT alone, matching its single policy.
    // It is the table that decides who is an admin, so it gets the *_secrets
    // treatment — no client write path at all. Every writer is a security
    // definer RPC or a service-role Edge Function, both of which bypass grants.
    expect(await tablePrivileges(db, "authenticated", "profiles")).toEqual([
      "SELECT",
    ]);

    // rep_payout_rows: no INSERT. Rows are created only by
    // commit-residual-import under the service role, so an INSERT grant would be
    // backed by no policy — a ledger of what a processor reported must not be
    // writable a row at a time from a browser. No DELETE either since
    // 20261030190000: the period delete is delete_payout_period(), audited and
    // refused for a paid month, and the grant and its policy are gone. No
    // UPDATE either since 20261102140000 (it had been two COLUMNS, from
    // 20261014160000): a column grant is invisible to has_table_privilege, so
    // the per-column loop is what pins that none is left.
    expect(
      await tablePrivileges(db, "authenticated", "rep_payout_rows"),
    ).toEqual(["SELECT"]);
    const payoutUpdatable = await rows<{ column_name: string }>(
      db,
      `select attname as column_name from pg_attribute
        where attrelid = 'rep_payout_rows'::regclass and attnum > 0 and not attisdropped
          and has_column_privilege('authenticated', 'rep_payout_rows', attname, 'UPDATE')
        order by attname`,
    );
    expect(payoutUpdatable.map((r) => r.column_name)).toEqual([]);

    // rep_payout_batches: SELECT to list them, UPDATE to abandon one. No INSERT
    // because the Storage key contains the batch id, so the row is created
    // server-side before the upload exists; no DELETE because a batch is the
    // record that an import happened. UPDATE is on (status) only
    // (20261016140000), so an admin's PATCH cannot clear a skip record --
    // invisible to has_table_privilege, pinned by the per-column loop.
    expect(
      await tablePrivileges(db, "authenticated", "rep_payout_batches"),
    ).toEqual(["SELECT"]);
    const batchUpdatable = await rows<{ column_name: string }>(
      db,
      `select attname as column_name from pg_attribute
        where attrelid = 'rep_payout_batches'::regclass and attnum > 0 and not attisdropped
          and has_column_privilege('authenticated', 'rep_payout_batches', attname, 'UPDATE')
        order by attname`,
    );
    expect(batchUpdatable.map((r) => r.column_name)).toEqual(["status"]);

    // The staging table and the history table are read-only to every client.
    // Every write to either comes from a service-role Edge Function or from
    // log_payout_row_change(), which is security definer and bypasses grants
    // entirely — which is precisely what lets the history table have no client
    // write path at all.
    // payout_period_closures (20261030120000) joins them: it is written only
    // by phase 9's definer functions, never by a client, admin included.
    for (const table of ["rep_payout_import_rows", "rep_payout_row_history", "payout_period_closures"]) {
      expect(
        await tablePrivileges(db, "authenticated", table),
        `${table} should be SELECT-only for authenticated`,
      ).toEqual(["SELECT"]);
    }

    // marketing_materials: SELECT, INSERT, UPDATE and no DELETE. The first
    // three are held by every rep and usable only by an admin -- INSERT and
    // UPDATE are backed by admin-only policies, which is the arrangement
    // bug_reports already has, and the reason "a verb is granted only where a
    // policy backs it" does not mean "only where every caller can use it".
    // DELETE is absent from both layers on purpose: a material is archived,
    // never removed, so the events that name it stay readable.
    expect(
      await tablePrivileges(db, "authenticated", "marketing_materials"),
    ).toEqual(["INSERT", "SELECT", "UPDATE"]);

    // marketing_material_events: append-only, and stricter than notes or
    // support_ticket_replies -- those two allow a DELETE, this one does not.
    // It is an engagement log read back in front of a merchant disputing what
    // they were told, so there is no client path to edit or remove a row at
    // all. Leaving the grants off is what makes that answer "permission
    // denied" instead of a statement RLS filters to nothing while reporting a
    // save that did not happen.
    expect(
      await tablePrivileges(db, "authenticated", "marketing_material_events"),
    ).toEqual(["INSERT", "SELECT"]);

    // business_documents: marketing_materials' three verbs, for marketing's
    // reason. INSERT and UPDATE are admitted by policy for an admin only; the
    // UI's "Delete" is an UPDATE of archived_at, so DELETE is in neither layer.
    expect(
      await tablePrivileges(db, "authenticated", "business_documents"),
    ).toEqual(["INSERT", "SELECT", "UPDATE"]);

    // products: the same three verbs as marketing_materials, for the same
    // reason -- a rep holds INSERT and UPDATE and no policy admits their
    // write. No DELETE: a product is archived so the quote lines naming it
    // stay whole.
    expect(await tablePrivileges(db, "authenticated", "products")).toEqual([
      "INSERT",
      "SELECT",
      "UPDATE",
    ]);

    // product_compatibility: products' three verbs PLUS DELETE, which is the
    // one place the two catalog tables deliberately differ. A product is
    // archived rather than deleted because quote_line_items snapshots what it
    // said, so the row is history; a compatibility row is a current-state
    // claim nothing snapshots, so an admin unlinking an accessory a vendor
    // stopped supporting should remove it rather than leave a tombstone every
    // reader has to filter. Asserted so the difference stays a decision.
    expect(
      await tablePrivileges(db, "authenticated", "product_compatibility"),
    ).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);

    // brands: all four, like product_compatibility and unlike products. A
    // brand nothing names is not history; one that is named is refused by
    // products_brand_fkey's `on delete restrict`, which is the layer that
    // decides whether a delete would destroy anything.
    expect(await tablePrivileges(db, "authenticated", "brands")).toEqual([
      "DELETE",
      "INSERT",
      "SELECT",
      "UPDATE",
    ]);

    // quotes reports NO table-level UPDATE, which is the correct and
    // slightly surprising answer: has_table_privilege is false when the
    // privilege is held only on a column, so a column-level grant is
    // genuinely invisible here rather than indistinguishable from a
    // table-level one. (Measured -- the first draft of this assertion
    // expected UPDATE and was wrong.)
    //
    // Which cuts both ways, and is why the per-column loop below exists as
    // well. This line going from two verbs to three would catch a grant
    // widened to the whole table; only the loop catches the UPDATE surface
    // moving from status to some other single column.
    expect(await tablePrivileges(db, "authenticated", "quotes")).toEqual([
      "INSERT",
      "SELECT",
    ]);

    // The actual quotes UPDATE surface: status and nothing else. This is the
    // whole append-only mechanism, and it lives in a grant because a policy
    // cannot express it -- RLS decides which ROWS an update may touch, only a
    // column-level grant decides which COLUMNS.
    for (const [column, allowed] of [
      ["status", true],
      ["title", false],
      ["notes", false],
      ["version", false],
      ["quote_group_id", false],
      ["lead_id", false],
      ["agent_id", false],
    ] as [string, boolean][]) {
      const [row] = await rows<{ ok: boolean }>(
        db,
        `select has_column_privilege('authenticated','quotes','${column}','UPDATE') as ok`,
      );
      expect(
        row.ok,
        `authenticated ${allowed ? "needs" : "must not hold"} UPDATE on quotes.${column}`,
      ).toBe(allowed);
    }

    // quote_line_items is stricter than its parent: no mutable column at all.
    // A line is what the quote said when it was sent, and changing one is the
    // edit that is supposed to produce a new version.
    expect(
      await tablePrivileges(db, "authenticated", "quote_line_items"),
    ).toEqual(["INSERT", "SELECT"]);

    // merchant_rep_shares: SELECT alone, backed by an admin-only policy. Every
    // write goes through set_/end_/cancel_merchant_rep_share, which are
    // security definer and bypass grants -- so, like profiles, the table has
    // no client write path at all, and a direct write fails as "permission
    // denied" for an admin as much as a rep.
    expect(
      await tablePrivileges(db, "authenticated", "merchant_rep_shares"),
    ).toEqual(["SELECT"]);

    // Zero-policy RLS already denies these; the absent grant is the second
    // lock, so that a policy added by mistake still opens nothing.
    for (const secrets of [
      "pre_app_owner_secrets",
      "pre_app_banking_secrets",
      "pre_app_terminal_secrets",
      "pre_app_tax_secrets",
    ]) {
      expect(await tablePrivileges(db, "authenticated", secrets)).toEqual([]);
      expect(await tablePrivileges(db, "anon", secrets)).toEqual([]);
      // The privileges RLS cannot filter, too: a TRUNCATE grant would empty
      // ciphertext no policy could protect.
      expect(await nonDmlPrivileges(db, "authenticated", secrets)).toEqual([]);
      expect(await nonDmlPrivileges(db, "anon", secrets)).toEqual([]);
    }

    await db.close();
  });

  it("ends with no privilege RLS cannot filter, and audit_log read-only", async () => {
    // The end state. On its own this assertion is nearly vacuous — PGlite never
    // had Supabase's legacy default privileges, so nothing here would have
    // granted TRUNCATE even without the fix. The test that actually proves the
    // migration is the before/after one below; this one guards against a future
    // `grant all` being added by hand.
    const db = await createTestDb();

    for (const table of [
      "profiles",
      "merchants",
      "leads",
      "ghost_sheets",
      "pre_apps",
      "pre_app_owners",
      "pre_app_terminal",
      "pre_app_business_profile",
      "documents",
      "support_tickets",
      "support_ticket_replies",
      "notes",
      "tasks",
      "bug_reports",
      "audit_log",
      "rep_payout_batches",
      "rep_payout_import_rows",
      "rep_payout_rows",
      "rep_payout_row_history",
      "marketing_materials",
      "marketing_material_events",
      "business_documents",
      "products",
      "product_compatibility",
      "brands",
      "quotes",
      "quote_line_items",
      "merchant_rep_shares",
      "payout_period_closures",
    ]) {
      expect(
        await nonDmlPrivileges(db, "authenticated", table),
        `authenticated should hold no TRUNCATE/REFERENCES/TRIGGER on ${table}`,
      ).toEqual([]);
    }

    // audit_log is the tamper-evidence table. Its INSERT/UPDATE/DELETE grants
    // used to be held back only by the absence of a policy for those verbs, so
    // one permissive policy — or one `disable row level security` — would have
    // made the trail forgeable by any signed-in rep. Every legitimate writer is
    // a `security definer` function or a service-role Edge Function, both of
    // which bypass the grant entirely.
    expect(await tablePrivileges(db, "authenticated", "audit_log")).toEqual([
      "SELECT",
    ]);

    // SELECT on a sequence exposes last_value — a free row count of every other
    // agent's book, past RLS. UPDATE allows setval(), i.e. resetting an id
    // sequence into collisions. The legacy grant included UPDATE.
    for (const sequence of [
      "merchants_id_seq",
      "leads_id_seq",
      "pre_apps_id_seq",
      // Both marketing sequences ARE granted, unlike the four rep_payout ones
      // below, and the contrast is the point: these two tables grant INSERT to
      // authenticated (an admin creating a material, a rep logging an event),
      // so nextval() is reached on the ordinary path. The rep_payout omission
      // is a consequence of those tables having no INSERT grant, not a rule to
      // copy.
      "marketing_materials_id_seq",
      "marketing_material_events_id_seq",
      // An admin's INSERT into business_documents is admitted by policy.
      "business_documents_id_seq",
      "products_id_seq",
      "brands_id_seq",
      // Both quote sequences. create_quote_version() is security INVOKER, so
      // it consumes nextval() as the CALLER -- an invoker RPC is exactly the
      // case where a forgotten sequence grant produces "permission denied for
      // sequence" from inside a function whose own EXECUTE grant looks right.
      "quotes_id_seq",
      "quote_line_items_id_seq",
    ]) {
      expect(
        await sequencePrivileges(db, "authenticated", sequence),
        `authenticated should hold USAGE alone on ${sequence}`,
      ).toEqual(["USAGE"]);
    }

    // audit_log_id_seq holds nothing at all, and is asserted apart from the
    // loop above for that reason. It was granted USAGE alongside the others
    // even after audit_log itself dropped to SELECT-only seventeen lines
    // earlier in the same migration — nothing authenticated can do consumes it,
    // since every audit_log insert runs as the owner or as service_role. What
    // it left reachable was nextval() through a security invoker RPC: burning
    // ids to put gaps in the sequence of the one table whose job is tamper
    // evidence.
    expect(
      await sequencePrivileges(db, "authenticated", "audit_log_id_seq"),
      "authenticated should hold nothing on audit_log_id_seq",
    ).toEqual([]);

    // The four rep_payout sequences hold nothing either, for the same reason:
    // none of those tables grants INSERT to authenticated, so nothing it can do
    // consumes them. Granting USAGE anyway would leave nextval() reachable
    // through any security invoker RPC, burning ids and putting gaps in a ledger
    // of what a processor reported.
    // documents_id_seq holds nothing since 20261013121000: INSERT on documents
    // went with it, so nothing authenticated does consumes it.
    expect(
      await sequencePrivileges(db, "authenticated", "documents_id_seq"),
      "authenticated should hold nothing on documents_id_seq",
    ).toEqual([]);

    // merchant_rep_shares_id_seq joins them for the same reason: the table
    // grants authenticated no INSERT, and its RPCs run as the owner.
    for (const sequence of [
      "rep_payout_batches_id_seq",
      "rep_payout_import_rows_id_seq",
      "rep_payout_rows_id_seq",
      "rep_payout_row_history_id_seq",
      "merchant_rep_shares_id_seq",
    ]) {
      expect(
        await sequencePrivileges(db, "authenticated", sequence),
        `authenticated should hold nothing on ${sequence}`,
      ).toEqual([]);

      // service_role does hold it, because that is the role every insert to these
      // tables actually runs as. Asserted because the migration has to grant it
      // explicitly: 20260805200000's `grant all on all sequences` applied to the
      // sequences that existed then and is not a standing rule.
      expect(
        await sequencePrivileges(db, "service_role", sequence),
        `service_role must hold USAGE on ${sequence}`,
      ).toContain("USAGE");
    }

    await db.close();
  });

  it("takes TRUNCATE back off authenticated on tables that already existed", async () => {
    // This is the test that proves the audit fix, and it has to construct the
    // broken state by hand.
    //
    // PGlite has no legacy Supabase default privileges, so the suite could never
    // have caught the original bug: the four verbs in the grants migration are
    // all PGlite ever had, while the linked project and the local stack both
    // carried `GRANT ALL` because a plain `grant` only ADDS and the revoke
    // migration named only `anon`. So the fixture below reproduces production's
    // real state before asserting the migration corrects it.
    const db = await createTestDb(
      await migrationsExcept(NARROW_GRANTS_MIGRATION),
    );

    // Exactly what `supabase db dump` showed on both environments.
    await db.exec(`
      grant all on
        merchants, leads, pre_apps, documents, notes, tasks, audit_log
      to authenticated;
      grant all on merchants_id_seq, audit_log_id_seq to authenticated;
    `);

    // Baseline, so the assertions afterwards are not vacuous.
    expect(await nonDmlPrivileges(db, "authenticated", "merchants")).toEqual([
      "REFERENCES",
      "TRIGGER",
      "TRUNCATE",
    ]);
    expect(await tablePrivileges(db, "authenticated", "audit_log")).toEqual(
      ALL_TABLE_PRIVILEGES,
    );
    expect(
      await sequencePrivileges(db, "authenticated", "merchants_id_seq"),
    ).toEqual(["SELECT", "UPDATE", "USAGE"]);

    await db.exec(await readMigration(NARROW_GRANTS_MIGRATION));

    // TRUNCATE is the one that matters: RLS does not apply to it, so a role
    // holding it can empty a table however careful the policies are.
    expect(await nonDmlPrivileges(db, "authenticated", "merchants")).toEqual([]);
    expect(await nonDmlPrivileges(db, "authenticated", "audit_log")).toEqual([]);

    // The four verbs the app actually needs survive the revoke.
    expect(await tablePrivileges(db, "authenticated", "merchants")).toEqual(
      ALL_TABLE_PRIVILEGES,
    );
    // …and audit_log drops to read-only.
    expect(await tablePrivileges(db, "authenticated", "audit_log")).toEqual([
      "SELECT",
    ]);
    expect(
      await sequencePrivileges(db, "authenticated", "merchants_id_seq"),
    ).toEqual(["USAGE"]);

    // The secrets tables must come out of a blanket-grant scenario with nothing,
    // which is the other thing the revoke-then-regrant shape buys.
    await db.exec(`grant all on pre_app_owner_secrets to authenticated;`);
    await db.exec(await readMigration(NARROW_GRANTS_MIGRATION));
    expect(
      await tablePrivileges(db, "authenticated", "pre_app_owner_secrets"),
    ).toEqual([]);

    await db.close();
  });

  it("auto-enables RLS on a table a future migration forgets", async () => {
    // The `ensure_rls` backstop, adopted from the linked project into
    // 20260811150000 precisely so it can be asserted instead of described.
    //
    // Why it is worth having: a migration that forgets
    // `alter table ... enable row level security` used to fail two opposite ways
    // — RLS-on-with-no-policies in production (denies everyone, looks like a
    // broken feature) and wide open everywhere else (a leak) — with the
    // environment that looked fine being the one nobody tested. Now both
    // environments behave the same way, and this test is what says so.
    const db = await createTestDb();

    await db.exec(`create table forgot_to_enable_rls (id serial primary key);`);

    const [row] = await rows<{ relrowsecurity: boolean }>(
      db,
      `select relrowsecurity from pg_class
        where oid = 'public.forgot_to_enable_rls'::regclass`,
    );

    expect(
      row.relrowsecurity,
      "the event trigger should have enabled RLS on a table that did not ask for it",
    ).toBe(true);

    // And it is a net, not a policy: the table denies everyone until someone
    // writes policies, which is the safe direction to fail.
    expect(
      await tablePrivileges(db, "authenticated", "forgot_to_enable_rls"),
    ).toEqual([]);

    await db.close();
  });

  it("grants no trigger function to authenticated", async () => {
    // A trigger fires whether or not the querying role holds EXECUTE, so a grant
    // adds surface for nothing. The linked project had set_updated_at() granted
    // to `authenticated` from the same legacy default.
    const db = await createTestDb();

    for (const signature of [
      "set_updated_at()",
      "pre_apps_guard_transitions()",
      "log_cross_agent_change()",
      "log_payout_row_change()",
      // 20261014140000: the shared-pair guard and the partner-rate copy.
      "guard_shared_line()",
      "copy_signer_rate_to_partner()",
      // 20261030120000: the import-month window, the closure guard and its audit.
      "guard_payout_batch_period()",
      "guard_payout_period_closure()",
      "log_payout_period_closure()",
    ]) {
      expect(
        await canExecute(db, "authenticated", signature),
        `${signature} is a trigger function and needs no grant`,
      ).toBe(false);
      expect(await canExecute(db, "anon", signature)).toBe(false);
    }

    await db.close();
  });

  it("leaves anon with no table, sequence or function access", async () => {
    const db = await createTestDb();

    expect(await tablePrivileges(db, "anon", "merchants")).toEqual([]);
    expect(await tablePrivileges(db, "anon", "profiles")).toEqual([]);
    expect(await canExecute(db, "anon", "public.is_admin()")).toBe(false);
    expect(await canExecute(db, "anon", "public.approve_pre_app(int)")).toBe(
      false,
    );

    // The payout tables enumerated rather than sampled, for the reason this whole
    // file enumerates: the failure mode is an omission, and these four are the
    // newest tables in the schema — the ones most likely to have been added
    // without their grant lines.
    for (const table of [
      "rep_payout_batches",
      "rep_payout_import_rows",
      "rep_payout_rows",
      "rep_payout_row_history",
      // Which reps share which account, and in what ratio -- payroll terms.
      "merchant_rep_shares",
      // Which processor-months were marked paid (20261030120000).
      "payout_period_closures",
      // Which login works which rep's book (20261217163453).
      "agent_delegates",
    ]) {
      expect(
        await tablePrivileges(db, "anon", table),
        `anon must hold nothing on ${table}`,
      ).toEqual([]);
    }

    // The three share RPCs write merchant_rep_shares and audit_log as the
    // owner, so an anon EXECUTE would be an unauthenticated path into how an
    // account's residual is divided. Each guards itself with is_admin(), but
    // that is a second lock, not a reason to leave the first one open.
    for (const signature of [
      "public.set_merchant_rep_share(int, uuid, uuid, numeric, numeric, date)",
      "public.end_merchant_rep_share(int, date)",
      "public.cancel_merchant_rep_share(int)",
      "public.shared_part(numeric, numeric, numeric)",
      // The commit (20261030160000): writes the ledger, deletes staging and
      // writes audit_log as the owner.
      "public.commit_residual_import_v3(int, text[])",
      // The only write path to a merchant's rate, audited as the owner.
      "public.set_merchant_split(int, numeric)",
      // Reads merchant_rep_shares and other reps' names past RLS. Its guard
      // refuses a caller with no uid, but that is a second lock.
      "public.my_share_partners(int)",
      // Reads every rep's ledger month past RLS to compute it.
      "public.share_correction_posting_period()",
      // Re-created with a seventh argument by 20261019130000.
      "public.post_share_correction(int, date, uuid, numeric, numeric, text, date)",
      // The merchants list's admin bulk actions (20261125130000-150000):
      // definer writes of merchants and audit_log.
      "public.set_merchants_status(int[], text)",
      "public.move_merchants(int[], uuid, text, jsonb, boolean)",
      "public.set_merchants_processor(int[], text, text, jsonb, boolean)",
      // The dashboard's lead board (20261125170000, 20261125180000): both
      // invoker, so RLS is their authorization -- still no anon EXECUTE.
      "public.lead_board_counts(uuid)",
      "public.move_lead_to_lost(int, text, text)",
      // The payouts index's month totals (20261201120000): invoker, read-only,
      // the ledger policy is its authorization -- still no anon EXECUTE.
      "public.payout_period_summary()",
      // Part A, admins who own accounts (20261204120000-122000): all three
      // invoker; search_users also returns nothing to a non-admin.
      "public.search_crm(text, int, uuid)",
      "public.search_users(text, int)",
      "public.agent_payout_summary(uuid)",
      // Part B (20261204131000, 20261204132000): definer deletes of a draft
      // pre-app / a lost lead, writing audit_log as the owner.
      "public.delete_draft_pre_app(int, boolean)",
      "public.delete_lost_lead(int, boolean)",
      // Part C (20261204140000-142000): the dashboard's KPI aggregates, all
      // invoker -- RLS is their scope.
      "public.kpi_residual_months(uuid, text)",
      "public.kpi_pre_app_months(uuid, text)",
      "public.kpi_ticket_months(uuid)",
      // Part C follow-up (20261204150000): definer, one date, guarded.
      "public.ledger_baseline_month()",
      // Partner login, step 1 (20261217163453): the helper and the context
      // read agent_delegates and another profile past RLS; add/revoke write
      // agent_delegates and audit_log as the owner.
      "public.acting_agent_id()",
      "public.my_acting_context()",
      "public.add_agent_delegate(uuid, uuid, text)",
      "public.revoke_agent_delegate(bigint, text)",
    ]) {
      expect(
        await canExecute(db, "anon", signature),
        `anon must not execute ${signature}`,
      ).toBe(false);
    }

    // set_agent_number writes profiles and audit_log as the owner, so an anon
    // EXECUTE would be a straight privilege escalation on the column that decides
    // who gets paid.
    expect(
      await canExecute(db, "anon", "public.set_agent_number(uuid, text)"),
    ).toBe(false);

    // set_territory is the newer of the two and writes a label rather than a
    // commission key, which is exactly why it is enumerated here: the one most
    // likely to be waved through as harmless is the one whose revoke line gets
    // forgotten. It is `security definer` over profiles either way, so an anon
    // EXECUTE writes the table that decides who is an admin.
    expect(
      await canExecute(db, "anon", "public.set_territory(uuid, text)"),
    ).toBe(false);
    // Phase 2 of the intake memo: writes the rep's legal names, which gate
    // pre-app submit and print on the processor's paperwork.
    expect(
      await canExecute(db, "anon", "public.set_rep_identity(uuid, text, text)"),
    ).toBe(false);

    const [seq] = await rows<{ ok: boolean }>(
      db,
      `select has_sequence_privilege('anon', 'merchants_id_seq', 'usage') as ok`,
    );
    expect(seq.ok).toBe(false);

    // Schema usage is kept on purpose: anon can reach nothing through it, and
    // dropping it would turn an empty result into a schema-level error on any
    // unauthenticated query that slips past the proxy redirect.
    const [schema] = await rows<{ ok: boolean }>(
      db,
      `select has_schema_privilege('anon', 'public', 'usage') as ok`,
    );
    expect(schema.ok).toBe(true);

    await db.close();
  });

  it("keeps the policy helpers executable by authenticated", async () => {
    const db = await createTestDb();

    // Not cosmetic: the policies call these during RLS evaluation, which runs
    // as the querying role. Without EXECUTE every policy check errors instead
    // of returning false, and the whole app 500s.
    expect(await canExecute(db, "authenticated", "public.is_admin()")).toBe(
      true,
    );
    expect(
      await canExecute(db, "authenticated", "public.is_active_agent()"),
    ).toBe(true);

    await db.close();
  });
});

describe("future tables do not silently inherit grants", () => {
  it("closes the default-privilege auto-grant that created the legacy surface", async () => {
    // Everything up to and including the grants migration, but not the revoke.
    const db = await createTestDb(await migrationsExcept(REVOKE_MIGRATION));

    // Reproduce what Supabase's older project init left on the linked project.
    // This is the mechanism behind blanket grants nobody wrote: it applies at
    // CREATE time, so it cannot be found by auditing migrations.
    await db.exec(`
      alter default privileges in schema public
        grant all on tables to anon, authenticated;
    `);

    await db.exec(`create table legacy_era_table (id serial primary key);`);

    // Baseline: the auto-grant is real, so the test below isn't vacuous.
    expect(await tablePrivileges(db, "anon", "legacy_era_table")).toEqual([
      ...ALL_TABLE_PRIVILEGES,
    ]);
    expect(
      await tablePrivileges(db, "authenticated", "legacy_era_table"),
    ).toEqual([...ALL_TABLE_PRIVILEGES]);

    await db.exec(await readMigration(REVOKE_MIGRATION));

    // Existing objects are stripped, including the table created above.
    expect(await tablePrivileges(db, "anon", "legacy_era_table")).toEqual([]);

    // And the door is shut: a table created AFTER the migration inherits
    // nothing. This is the assertion that a plain revoke could not satisfy.
    await db.exec(`create table post_revoke_table (id serial primary key);`);
    expect(await tablePrivileges(db, "anon", "post_revoke_table")).toEqual([]);
    expect(
      await tablePrivileges(db, "authenticated", "post_revoke_table"),
    ).toEqual([]);

    await db.close();
  });

  it("does NOT protect a new function — the PUBLIC execute default survives", async () => {
    const db = await createTestDb();

    await db.exec(`
      create function public.some_future_rpc()
      returns int language sql as $$ select 1 $$;
    `);

    // Asserting the gap, not a guarantee. Postgres grants EXECUTE to PUBLIC on
    // function creation and `alter default privileges ... revoke execute on
    // functions from public` does not stop it: the new function comes out with
    // proacl = NULL, the built-in default, on both Postgres 17 and PGlite.
    // Verified before writing the migration, which is why no such statement is
    // in it. PUBLIC includes anon, so a new RPC is callable unauthenticated
    // from the moment it exists.
    expect(await canExecute(db, "anon", "public.some_future_rpc()")).toBe(true);

    const [acl] = await rows<{ acl: string | null }>(
      db,
      `select proacl::text as acl from pg_proc where proname = 'some_future_rpc'`,
    );
    expect(acl.acl).toBeNull();

    await db.close();
  });

  it("is closed instead by the per-function revoke each new RPC must carry", async () => {
    const db = await createTestDb();

    await db.exec(`
      create function public.some_future_rpc()
      returns int language sql as $$ select 1 $$;
    `);
    expect(await canExecute(db, "anon", "public.some_future_rpc()")).toBe(true);

    // The pattern 20260805200000 uses for the five existing RPCs, and the only
    // thing that works. Anything adding a function has to include this or it
    // ships open.
    await db.exec(`
      revoke all on function public.some_future_rpc() from public;
      grant execute on function public.some_future_rpc() to authenticated, service_role;
    `);

    expect(await canExecute(db, "anon", "public.some_future_rpc()")).toBe(false);
    expect(
      await canExecute(db, "authenticated", "public.some_future_rpc()"),
    ).toBe(true);

    await db.close();
  });

  it("would catch the revoke migration being dropped", async () => {
    // The load-bearing check: without the revoke migration, and with the
    // legacy defaults in place, a new table is wide open. If someone deletes
    // the migration this fails loudly rather than quietly regressing.
    const db = await createTestDb(await migrationsExcept(REVOKE_MIGRATION));
    await db.exec(`
      alter default privileges in schema public
        grant all on tables to anon, authenticated;
      create table unprotected (id serial primary key);
    `);

    expect(await tablePrivileges(db, "anon", "unprotected")).toEqual([
      ...ALL_TABLE_PRIVILEGES,
    ]);

    await db.close();
  });
});

describe("the grants migration is still load-bearing", () => {
  it("leaves authenticated unable to read anything when dropped", async () => {
    const db = await createTestDb(
      await migrationsExcept(GRANTS_MIGRATION, REVOKE_MIGRATION),
    );

    // createTestDb only applies its subset stand-in grants when GRANTS_MIGRATION
    // is absent, so this is the real no-grants state: policies intact, schema
    // unreachable. Exactly what PostgREST reported before it was fixed.
    await db.exec(`revoke all on all tables in schema public from authenticated;`);
    expect(await tablePrivileges(db, "authenticated", "merchants")).toEqual([]);

    await db.close();
  });
});
