/**
 * Partner login, step 2 (20261218150714): EQUIVALENCE for everyone who is not
 * a partner.
 *
 * Two databases: one built from every migration BEFORE this one, one from all
 * of them. The same seed in both (no agent_delegates row anywhere, which is
 * prod until step 4). For each persona -- admin, rep, other rep, deactivated
 * rep -- and as `authenticated`, the snapshot is the sorted ids of every row
 * the persona can see in the fifteen owner tables and documents, plus the
 * results (or the exact error) of dashboard_counts, lead_board_counts,
 * search_crm, kpi_pre_app_months, kpi_ticket_months, check_duplicates and
 * pre_app_missing_fields. The two snapshots must be identical.
 *
 * The deactivated rep is the case that shaped acting_agent_id()'s fast path:
 * with null for an inactive non-delegate, pre_app_missing_fields answered
 * "not found" where it used to answer "account is deactivated".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_ID,
  AGENT_ID,
  OTHER_AGENT_ID,
  asPlatform,
  asUser,
  createTestDb,
  migrationsBefore,
  rows,
  seed,
  seedPayouts,
  type TestDb,
} from "../helpers/db";

const STEP_2 = "20261218150714_partner_login_core.sql";
const DEACT_ID = "66666666-6666-6666-6666-666666666666";

const TABLES = [
  "merchants",
  "leads",
  "ghost_sheets",
  "pre_apps",
  "pre_app_owners",
  "pre_app_terminal",
  "pre_app_business_profile",
  "support_tickets",
  "support_ticket_replies",
  "notes",
  "tasks",
  "quotes",
  "quote_line_items",
  "marketing_material_events",
  "rep_payout_rows",
  "documents",
];

const PERSONAS: [string, string][] = [
  ["admin", ADMIN_ID],
  ["rep", AGENT_ID],
  ["other rep", OTHER_AGENT_ID],
  ["deactivated rep", DEACT_ID],
];

/** The same rows in both databases, written as the platform. */
async function seedBoth(db: TestDb): Promise<void> {
  await seed(db);
  await seedPayouts(db);
  await asPlatform(db);
  await db.exec(`
    insert into auth.users (id, email) values ('${DEACT_ID}', 'deact@tapswipe.test');
    insert into profiles (id, full_name, email, role, is_active)
      values ('${DEACT_ID}', 'Deact Rep', 'deact@tapswipe.test', 'agent', true);
    insert into leads (agent_id, dba, contact_email, status) values
      ('${AGENT_ID}', 'Equiv Mine', 'mine@equiv.test', 'new'),
      ('${OTHER_AGENT_ID}', 'Equiv Theirs', 'theirs@equiv.test', 'contacted'),
      ('${DEACT_ID}', 'Equiv Gone', 'gone@equiv.test', 'new');
    insert into pre_apps (agent_id, dba_name, legal_business_name)
      values ('${DEACT_ID}', 'Equiv Gone App', 'Equiv Gone App LLC');
    insert into notes (agent_id, owner_type, owner_id, body)
      select '${DEACT_ID}', 'lead', id, 'gone note' from leads where dba = 'Equiv Gone';
    insert into brands (name) values ('Equivco') on conflict (name) do nothing;
    insert into products (name, sku, category, brand, kind, billing, list_price)
      values ('EQ Terminal', 'EQ-1', 'Accessories', 'Equivco', 'device', 'one_time', '10.00');
    insert into marketing_materials (category, title, file_name, mime_type, uploaded_by)
      values ('Rate cards', 'Equiv card', 'e.pdf', 'application/pdf', '${ADMIN_ID}');
  `);
  for (const o of [AGENT_ID, OTHER_AGENT_ID, DEACT_ID]) {
    await db.exec(`
      insert into quotes (agent_id, customer_name) values ('${o}', 'EQ quote ${o}');
      insert into quote_line_items (quote_id, product_id, quantity)
        select q.id, p.id, 1 from quotes q, products p where q.customer_name = 'EQ quote ${o}' and p.sku = 'EQ-1';
      insert into support_tickets (agent_id, subject) values ('${o}', 'EQ ticket ${o}');
      insert into support_ticket_replies (ticket_id, author_id, body)
        select id, '${o}', 'EQ reply' from support_tickets where subject = 'EQ ticket ${o}';
      insert into marketing_material_events (material_id, lead_id, agent_id, event_type)
        select m.id, null, '${o}', 'viewed' from marketing_materials m where m.title = 'Equiv card';
    `);
  }
  await db.exec(`update profiles set is_active = false where id = '${DEACT_ID}'; delete from audit_log;`);
}

async function attempt(db: TestDb, sql: string): Promise<unknown> {
  await db.exec("savepoint s");
  try {
    const r = await rows(db, sql);
    await db.exec("release savepoint s");
    return r;
  } catch (e) {
    await db.exec("rollback to savepoint s");
    const err = e as { code?: string; message?: string };
    return { error: `${err.code}: ${err.message}` };
  }
}

async function snapshot(db: TestDb): Promise<Record<string, unknown>> {
  await asPlatform(db);
  const [{ id: draft }] = await rows<{ id: number }>(db, `select id from pre_apps where dba_name = 'Agent Draft App'`);
  const [{ id: goneDraft }] = await rows<{ id: number }>(db, `select id from pre_apps where dba_name = 'Equiv Gone App'`);
  const out: Record<string, unknown> = {};
  for (const [name, who] of PERSONAS) {
    await db.exec("begin");
    try {
      await asUser(db, who);
      const s: Record<string, unknown> = {};
      for (const t of TABLES) {
        s[t] = (await rows<{ id: number }>(db, `select id from ${t} order by id`)).map((r) => r.id);
      }
      s.dashboard_counts = await attempt(db, `select * from dashboard_counts(null, null, null, null, null, null)`);
      s.lead_board_counts = await attempt(db, `select * from lead_board_counts(null)`);
      s.search_crm = await attempt(db, `select * from search_crm('Agent', 50, null)`);
      s.search_crm_equiv = await attempt(db, `select * from search_crm('Equiv', 50, null)`);
      s.kpi_pre_app_months = await attempt(db, `select * from kpi_pre_app_months(null, null)`);
      s.kpi_ticket_months = await attempt(db, `select * from kpi_ticket_months(null)`);
      s.check_duplicates_mine = await attempt(db, `select * from check_duplicates(contact_email_input => 'mine@equiv.test')`);
      s.check_duplicates_theirs = await attempt(db, `select * from check_duplicates(contact_email_input => 'theirs@equiv.test')`);
      s.check_duplicates_name = await attempt(db, `select * from check_duplicates(dba_input => 'Agent Active Co')`);
      s.pre_app_missing_fields = await attempt(db, `select pre_app_missing_fields(${draft}) as m`);
      s.pre_app_missing_fields_gone = await attempt(db, `select pre_app_missing_fields(${goneDraft}) as m`);
      s.pre_app_secrets_presence = await attempt(db, `select * from pre_app_secrets_presence(${draft})`);
      out[name] = s;
    } finally {
      await db.exec("rollback");
      await asPlatform(db);
    }
  }
  return out;
}

describe("with no delegation row, reps and admins see exactly what they saw before 20261218150714", () => {
  let before: TestDb;
  let after: TestDb;

  beforeAll(async () => {
    [before, after] = await Promise.all([createTestDb(await migrationsBefore(STEP_2)), createTestDb()]);
    await seedBoth(before);
    await seedBoth(after);
  });

  afterAll(async () => {
    await before.close();
    await after.close();
  });

  it("the two databases hold the same rows (so the comparison below means something)", async () => {
    for (const t of TABLES) {
      const q = `select count(*)::int as n from ${t}`;
      expect(await rows(after, q), t).toEqual(await rows(before, q));
    }
    const [{ n }] = await rows<{ n: number }>(after, `select count(*)::int as n from agent_delegates`);
    expect(n).toBe(0);
  });

  it("every persona's snapshot is identical", async () => {
    const a = await snapshot(before);
    const b = await snapshot(after);
    for (const [name] of PERSONAS) {
      expect(b[name], name).toEqual(a[name]);
    }
  });

  it("the snapshots are not trivially equal: the personas differ from one another", async () => {
    const s = (await snapshot(after)) as Record<string, Record<string, unknown>>;
    expect(s.rep.leads).not.toEqual(s["other rep"].leads);
    expect((s.admin.leads as number[]).length).toBeGreaterThan((s.rep.leads as number[]).length);
    expect(s["deactivated rep"].leads).toEqual([]);
    expect(s["deactivated rep"].pre_app_missing_fields_gone).toEqual({ error: "PT403: account is deactivated" });
    expect(JSON.stringify(s.rep.check_duplicates_theirs)).toContain("redacted");
    expect(JSON.stringify(s.rep.check_duplicates_mine)).toContain("own");
  });
});
