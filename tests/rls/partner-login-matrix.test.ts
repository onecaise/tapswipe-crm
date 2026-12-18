/**
 * Partner login, step 2 (20261218150714): the RLS matrix.
 *
 * Seven personas x the fifteen owner tables (plus documents, the closed
 * legacy table whose only owner comparison is the file_key CHECK) x eight
 * operations. Every cell is computed from one model and asserted, so a gap
 * shows as a named cell, not as a missing test:
 *
 *   - each persona has a BOOK: the partner and the principal both work
 *     AGENT_ID's; the other rep works OTHER_AGENT_ID's; the admin sees all;
 *     the deactivated partner and the partner whose principal is off have
 *     none. The revoked partner is an ordinary active rep again, with an
 *     empty book of its own (acting_agent_id() is its own id; step 1's
 *     choice): it reaches nothing of the principal's or anyone else's, but,
 *     like any active rep, may add rows to its own book.
 *   - each table has what an agent may do in their own book, and what an
 *     admin may do, as the grants and policies say today.
 *
 * Expected: a cell is allowed when the persona's book is the row's book and
 * the agent capability allows it, or the persona is an admin and the admin
 * capability allows it. So the partner equals the principal on the
 * principal's rows and gets nothing on the other rep's; the disabled
 * partners get nothing; admin-only and no-client-path writes (merchants
 * writes, rep_payout_rows, notes UPDATE, every client DELETE but the
 * pre-app children's) stay refused for the partner exactly as for the rep.
 *
 * Every operation runs in its own transaction and is rolled back, so the
 * cells cannot interact.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  ADMIN_ID,
  AGENT_ID,
  OTHER_AGENT_ID,
  PARTNER_ID,
  asPlatform,
  createTestDb,
  resetData,
  rows,
  seedPayouts,
  seedPartner,
  type TestDb,
} from "../helpers/db";

const DEACT_PARTNER_ID = "55555555-5555-5555-5555-555555555556";
const OFF_PARTNER_ID = "55555555-5555-5555-5555-555555555557";
const REVOKED_PARTNER_ID = "55555555-5555-5555-5555-555555555558";

type Book = "agent" | "other" | "all" | "none" | "self";
type Persona = { name: string; id: string; book: Book };

const PERSONAS: Persona[] = [
  { name: "partner", id: PARTNER_ID, book: "agent" },
  { name: "principal", id: AGENT_ID, book: "agent" },
  { name: "other rep", id: OTHER_AGENT_ID, book: "other" },
  { name: "admin", id: ADMIN_ID, book: "all" },
  { name: "deactivated partner", id: DEACT_PARTNER_ID, book: "none" },
  { name: "partner with deactivated principal", id: OFF_PARTNER_ID, book: "none" },
  { name: "revoked partner", id: REVOKED_PARTNER_ID, book: "self" },
];

type Caps = { select: boolean; insert: boolean; update: boolean; delete: boolean };
const caps = (s: string): Caps => ({
  select: s.includes("S"),
  insert: s.includes("I"),
  update: s.includes("U"),
  delete: s.includes("D"),
});

/** Which book a target row belongs to, and the persona-relative names. */
type Target = "principal" | "other" | "self";

type Table = {
  name: string;
  agent: Caps;
  admin: Caps;
  /** ids of the rows of `owner` this table holds (as the platform). */
  ids: (db: TestDb, owner: string) => Promise<number[]>;
  /** An insert into `owner`'s book, run as the persona. */
  insert: (db: TestDb, owner: string, persona: string) => Promise<string>;
  /** An update of one row; returns the statement (it must say `returning id`). */
  update?: (id: number) => string;
  /** A delete of one row; returns the statement (it must say `returning id`). */
  delete?: (id: number) => string;
  /** The row of `owner`'s that update and delete aim at, when not simply the first. */
  pick?: (owner: string) => string;
};

let mid = 0;
const nextMid = () => `MTRX${String(100000 + ++mid)}`;

async function one<T>(db: TestDb, sql: string): Promise<T> {
  const [r] = await rows<T>(db, sql);
  return r;
}

/** Ids of a parent table's rows owned by `owner`. */
const byAgent = (table: string) => async (db: TestDb, owner: string) =>
  (await rows<{ id: number }>(db, `select id from ${table} where agent_id = '${owner}' order by id`)).map((r) => r.id);

/** The matrix fixtures: per owner, an empty draft pre-app (for child inserts) and one with children, a lead, a ticket, a quote. */
async function fixtures(db: TestDb, owners: string[]): Promise<void> {
  await asPlatform(db);
  await db.exec(`insert into brands (name) values ('Matrixco') on conflict (name) do nothing;
    insert into products (name, sku, category, brand, kind, billing, list_price)
    values ('MATRIX Terminal', 'MX-1', 'Accessories', 'Matrixco', 'device', 'one_time', '10.00')
    on conflict do nothing;
    insert into marketing_materials (category, title, file_name, mime_type, uploaded_by)
    values ('Rate cards', 'Matrix card', 'm.pdf', 'application/pdf', '${ADMIN_ID}');`);
  for (const o of owners) {
    await db.exec(`
      insert into pre_apps (agent_id, status, dba_name, legal_business_name)
        values ('${o}', 'draft', 'MX empty ${o}', 'MX empty ${o} LLC'),
               ('${o}', 'draft', 'MX full ${o}', 'MX full ${o} LLC');
      insert into pre_app_owners (pre_app_id, owner_name)
        select id, 'MX Owner' from pre_apps where dba_name = 'MX full ${o}';
      insert into pre_app_terminal (pre_app_id, terminal_type)
        select id, 'MX' from pre_apps where dba_name = 'MX full ${o}';
      insert into pre_app_business_profile (pre_app_id, card_swiped_pct)
        select id, 50 from pre_apps where dba_name = 'MX full ${o}';
      insert into leads (agent_id, dba) values ('${o}', 'MX lead ${o}');
      insert into merchants (agent_id, mid, dba, status, processor, city, state)
        values ('${o}', '${nextMid()}', 'MX merchant ${o}', 'active', 'TSYS', 'Nashville', 'TN');
      insert into support_tickets (agent_id, subject) values ('${o}', 'MX ticket ${o}');
      insert into quotes (agent_id, customer_name) values ('${o}', 'MX quote ${o}');
      insert into quote_line_items (quote_id, product_id, quantity)
        select q.id, p.id, 1 from quotes q, products p
         where q.customer_name = 'MX quote ${o}' and p.sku = 'MX-1';
      insert into support_ticket_replies (ticket_id, author_id, body)
        select id, '${o}', 'MX reply' from support_tickets where subject = 'MX ticket ${o}';
      insert into marketing_material_events (material_id, lead_id, agent_id, event_type)
        select m.id, l.id, '${o}', 'viewed' from marketing_materials m, leads l
         where m.title = 'Matrix card' and l.dba = 'MX lead ${o}';
    `);
  }
}

const childIds = (table: string) => async (db: TestDb, owner: string) =>
  (
    await rows<{ id: number }>(
      db,
      `select c.id from ${table} c join pre_apps p on p.id = c.pre_app_id
        where p.agent_id = '${owner}' order by c.id`,
    )
  ).map((r) => r.id);

const emptyDraft = (owner: string) =>
  `(select id from pre_apps where dba_name = 'MX empty ${owner}')`;
const leadOf = (owner: string) => `(select id from leads where dba = 'MX lead ${owner}')`;

const TABLES: Table[] = [
  {
    name: "merchants",
    agent: caps("S"),
    admin: caps("SIUD"),
    ids: byAgent("merchants"),
    insert: async (_db, owner) =>
      `insert into merchants (agent_id, mid, dba, status, processor, city, state)
       values ('${owner}', '${nextMid()}', 'MX merchant', 'active', 'TSYS', 'Nashville', 'TN') returning id`,
    update: (id) => `update merchants set dba = dba where id = ${id} returning id`,
    delete: (id) => `delete from merchants where id = ${id} returning id`,
    // Unreferenced, so an admin delete is refused only by a rule, not by an FK.
    pick: (owner) => `select id from merchants where dba = 'MX merchant ${owner}'`,
  },
  {
    name: "leads",
    agent: caps("SIU"),
    admin: caps("SIU"),
    ids: byAgent("leads"),
    insert: async (_db, owner) => `insert into leads (agent_id, dba) values ('${owner}', 'MX new lead') returning id`,
    update: (id) => `update leads set dba = dba where id = ${id} returning id`,
    delete: (id) => `delete from leads where id = ${id} returning id`,
  },
  {
    name: "ghost_sheets",
    agent: caps("SIU"),
    admin: caps("SIUD"),
    ids: byAgent("ghost_sheets"),
    insert: async (_db, owner) => `insert into ghost_sheets (agent_id, dba) values ('${owner}', 'MX sheet') returning id`,
    update: (id) => `update ghost_sheets set contact_name = contact_name where id = ${id} returning id`,
    delete: (id) => `delete from ghost_sheets where id = ${id} and status <> 'converted' returning id`,
  },
  {
    name: "pre_apps",
    agent: caps("SIU"),
    admin: caps("SIU"),
    ids: byAgent("pre_apps"),
    insert: async (_db, owner) =>
      `insert into pre_apps (agent_id, dba_name, legal_business_name) values ('${owner}', 'MX app', 'MX app LLC') returning id`,
    update: (id) => `update pre_apps set dba_name = dba_name where id = ${id} returning id`,
    delete: (id) => `delete from pre_apps where id = ${id} returning id`,
  },
  {
    name: "pre_app_owners",
    agent: caps("SIUD"),
    admin: caps("SIUD"),
    ids: childIds("pre_app_owners"),
    insert: async (_db, owner) =>
      `insert into pre_app_owners (pre_app_id, owner_name) values (${emptyDraft(owner)}, 'MX new owner') returning id`,
    update: (id) => `update pre_app_owners set owner_name = owner_name where id = ${id} returning id`,
    delete: (id) => `delete from pre_app_owners where id = ${id} returning id`,
  },
  {
    name: "pre_app_terminal",
    agent: caps("SIUD"),
    admin: caps("SIUD"),
    ids: childIds("pre_app_terminal"),
    insert: async (_db, owner) =>
      `insert into pre_app_terminal (pre_app_id, terminal_type) values (${emptyDraft(owner)}, 'MX new') returning id`,
    update: (id) => `update pre_app_terminal set terminal_type = terminal_type where id = ${id} returning id`,
    delete: (id) => `delete from pre_app_terminal where id = ${id} returning id`,
  },
  {
    name: "pre_app_business_profile",
    agent: caps("SIUD"),
    admin: caps("SIUD"),
    ids: childIds("pre_app_business_profile"),
    insert: async (_db, owner) =>
      `insert into pre_app_business_profile (pre_app_id, card_swiped_pct) values (${emptyDraft(owner)}, 10) returning id`,
    update: (id) => `update pre_app_business_profile set card_swiped_pct = card_swiped_pct where id = ${id} returning id`,
    delete: (id) => `delete from pre_app_business_profile where id = ${id} returning id`,
  },
  {
    name: "support_tickets",
    agent: caps("SIU"),
    admin: caps("SIUD"),
    ids: byAgent("support_tickets"),
    insert: async (_db, owner) => `insert into support_tickets (agent_id, subject) values ('${owner}', 'MX new ticket') returning id`,
    update: (id) => `update support_tickets set subject = subject where id = ${id} returning id`,
    delete: (id) => `delete from support_tickets where id = ${id} and not exists (select 1 from support_ticket_replies r where r.ticket_id = ${id}) returning id`,
  },
  {
    // "Insert into X's book" = a reply on X's ticket, authored (as the policy
    // requires) by the persona itself.
    name: "support_ticket_replies",
    agent: caps("SI"),
    admin: caps("SID"),
    ids: async (db, owner) =>
      (
        await rows<{ id: number }>(
          db,
          `select r.id from support_ticket_replies r join support_tickets t on t.id = r.ticket_id
            where t.agent_id = '${owner}' order by r.id`,
        )
      ).map((r) => r.id),
    insert: async (_db, owner, persona) =>
      `insert into support_ticket_replies (ticket_id, author_id, body)
       values ((select id from support_tickets where subject = 'MX ticket ${owner}'), '${persona}', 'MX new reply') returning id`,
    update: (id) => `update support_ticket_replies set body = body where id = ${id} returning id`,
    delete: (id) => `delete from support_ticket_replies where id = ${id} returning id`,
  },
  {
    name: "notes",
    agent: caps("SI"),
    admin: caps("SID"),
    ids: byAgent("notes"),
    insert: async (_db, owner) =>
      `insert into notes (agent_id, owner_type, owner_id, body) values ('${owner}', 'lead', ${leadOf(owner)}, 'MX note') returning id`,
    update: (id) => `update notes set body = body where id = ${id} returning id`,
    delete: (id) => `delete from notes where id = ${id} returning id`,
  },
  {
    name: "tasks",
    agent: caps("SIU"),
    admin: caps("SIUD"),
    ids: byAgent("tasks"),
    insert: async (_db, owner) =>
      `insert into tasks (agent_id, owner_type, owner_id, title) values ('${owner}', 'lead', ${leadOf(owner)}, 'MX task') returning id`,
    update: (id) => `update tasks set title = title where id = ${id} returning id`,
    delete: (id) => `delete from tasks where id = ${id} returning id`,
  },
  {
    name: "quotes",
    agent: caps("SIU"),
    admin: caps("SIU"),
    ids: byAgent("quotes"),
    insert: async (_db, owner) => `insert into quotes (agent_id, customer_name) values ('${owner}', 'MX new quote') returning id`,
    update: (id) => `update quotes set status = status where id = ${id} returning id`,
    delete: (id) => `delete from quotes where id = ${id} returning id`,
  },
  {
    name: "quote_line_items",
    agent: caps("SI"),
    admin: caps("SI"),
    ids: async (db, owner) =>
      (
        await rows<{ id: number }>(
          db,
          `select i.id from quote_line_items i join quotes q on q.id = i.quote_id
            where q.agent_id = '${owner}' order by i.id`,
        )
      ).map((r) => r.id),
    insert: async (_db, owner) =>
      `insert into quote_line_items (quote_id, product_id, quantity)
       values ((select id from quotes where customer_name = 'MX quote ${owner}'),
               (select id from products where sku = 'MX-1'), 2) returning id`,
    update: (id) => `update quote_line_items set quantity = quantity where id = ${id} returning id`,
    delete: (id) => `delete from quote_line_items where id = ${id} returning id`,
  },
  {
    // With the owner's own lead, so the policy's lead subquery is exercised too.
    name: "marketing_material_events",
    agent: caps("SI"),
    admin: caps("SI"),
    ids: byAgent("marketing_material_events"),
    insert: async (_db, owner) =>
      `insert into marketing_material_events (material_id, lead_id, agent_id, event_type)
       values ((select id from marketing_materials where title = 'Matrix card'), ${leadOf(owner)}, '${owner}', 'downloaded') returning id`,
    update: (id) => `update marketing_material_events set event_type = event_type where id = ${id} returning id`,
    delete: (id) => `delete from marketing_material_events where id = ${id} returning id`,
  },
  {
    name: "rep_payout_rows",
    agent: caps("S"),
    admin: caps("S"),
    ids: byAgent("rep_payout_rows"),
    insert: async (_db, owner) =>
      `insert into rep_payout_rows (agent_id, period, mid) values ('${owner}', '2026-07-01', 'MXLEDGER1') returning id`,
    update: (id) => `update rep_payout_rows set volume = volume where id = ${id} returning id`,
    delete: (id) => `delete from rep_payout_rows where id = ${id} returning id`,
  },
  {
    // Closed since 20261013121000: admin SELECT only, no client write. Its one
    // owner comparison is the documents_file_key_matches_owner CHECK (the key's
    // prefix against the row's own agent_id), which reads no caller at all.
    name: "documents",
    agent: caps(""),
    admin: caps("S"),
    ids: byAgent("documents"),
    insert: async (_db, owner) =>
      `insert into documents (agent_id, owner_type, owner_id, doc_type, file_key, file_name, mime_type)
       values ('${owner}', 'lead', ${leadOf(owner)}, 'Statement', '${owner}/lead/' || ${leadOf(owner)} || '/mx', 'mx.pdf', 'application/pdf') returning id`,
    update: (id) => `update documents set file_name = file_name where id = ${id} returning id`,
    delete: (id) => `delete from documents where id = ${id} returning id`,
  },
];

const OPS = [
  "select principal's rows",
  "select other rep's rows",
  "insert as principal",
  "insert as self",
  "insert as other rep",
  "update principal's row",
  "update other rep's row",
  "delete principal's row",
] as const;
type Op = (typeof OPS)[number];

/** The row book an op targets, persona-relative ("self" = the persona's own id). */
const TARGET: Record<Op, Target> = {
  "select principal's rows": "principal",
  "select other rep's rows": "other",
  "insert as principal": "principal",
  "insert as self": "self",
  "insert as other rep": "other",
  "update principal's row": "principal",
  "update other rep's row": "other",
  "delete principal's row": "principal",
};
const VERB: Record<Op, keyof Caps> = {
  "select principal's rows": "select",
  "select other rep's rows": "select",
  "insert as principal": "insert",
  "insert as self": "insert",
  "insert as other rep": "insert",
  "update principal's row": "update",
  "update other rep's row": "update",
  "delete principal's row": "delete",
};

function ownerOf(target: Target, p: Persona): string {
  return target === "principal" ? AGENT_ID : target === "other" ? OTHER_AGENT_ID : p.id;
}

/** The model. */
function expected(t: Table, p: Persona, op: Op): boolean {
  const verb = VERB[op];
  if (p.book === "all") return t.admin[verb];
  const owner = ownerOf(TARGET[op], p);
  const book =
    p.book === "agent" ? AGENT_ID : p.book === "other" ? OTHER_AGENT_ID : p.book === "self" ? p.id : null;
  return book !== null && owner === book && t.agent[verb];
}

async function asPersona(db: TestDb, id: string): Promise<void> {
  await db.exec(`reset role;`);
  await db.exec(`set request.jwt.claims = '${JSON.stringify({ sub: id, role: "authenticated" })}';`);
  await db.exec(`set role authenticated;`);
}

/** Runs `sql` as the persona in a rolled-back transaction; true when it returned a row. */
async function attempt(db: TestDb, persona: string, sql: string): Promise<boolean> {
  await db.exec("begin");
  try {
    await asPersona(db, persona);
    const result = await db.query(sql);
    return result.rows.length > 0;
  } catch {
    return false;
  } finally {
    await db.exec("rollback");
    await asPlatform(db);
  }
}

/** true = every row of the set visible, false = none; anything else is a failure. */
async function sees(db: TestDb, persona: string, table: string, ids: number[]): Promise<boolean | string> {
  if (ids.length === 0) throw new Error(`${table}: no fixture rows to look for`);
  await db.exec("begin");
  try {
    await asPersona(db, persona);
    const { n } = await one<{ n: number }>(
      db,
      `select count(*)::int as n from ${table} where id = any(array[${ids.join(",")}]::bigint[])`,
    );
    return n === ids.length ? true : n === 0 ? false : `partial ${n}/${ids.length}`;
  } finally {
    await db.exec("rollback");
    await asPlatform(db);
  }
}

describe("partner login RLS matrix: 7 personas x 16 tables x 8 operations", () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await createTestDb();
  });

  afterAll(async () => {
    await db.close();
  });

  for (const p of PERSONAS) {
    describe(p.name, () => {
      beforeEach(async () => {
        await resetData(db);
        await seedPayouts(db);
        await seedPartner(db, AGENT_ID, PARTNER_ID);
        await seedPartner(db, AGENT_ID, DEACT_PARTNER_ID);
        await seedPartner(db, AGENT_ID, OFF_PARTNER_ID);
        const revoked = await seedPartner(db, AGENT_ID, REVOKED_PARTNER_ID);
        await asPlatform(db);
        await db.exec(`update agent_delegates set revoked_at = now() where id = ${revoked};
                       update profiles set is_active = false where id = '${DEACT_PARTNER_ID}';`);
        // Rows in every book an op can target, the persona's own included.
        await fixtures(db, [AGENT_ID, OTHER_AGENT_ID, ADMIN_ID, PARTNER_ID, DEACT_PARTNER_ID, OFF_PARTNER_ID, REVOKED_PARTNER_ID]);
        if (p.id === OFF_PARTNER_ID) {
          await db.exec(`update profiles set is_active = false where id = '${AGENT_ID}'`);
        }
        await db.exec(`delete from audit_log`);
      });

      for (const t of TABLES) {
        it(t.name, async () => {
          const got: Record<string, boolean | string> = {};
          const want: Record<string, boolean> = {};
          for (const op of OPS) {
            want[op] = expected(t, p, op);
            const owner = ownerOf(TARGET[op], p);
            const verb = VERB[op];
            if (verb === "select") {
              got[op] = await sees(db, p.id, t.name, await t.ids(db, owner));
            } else if (verb === "insert") {
              got[op] = await attempt(db, p.id, await t.insert(db, owner, p.id));
            } else {
              const [id] = t.pick
                ? (await rows<{ id: number }>(db, t.pick(owner))).map((r) => r.id)
                : await t.ids(db, owner);
              const sql = verb === "update" ? t.update!(id) : t.delete!(id);
              got[op] = await attempt(db, p.id, sql);
            }
          }
          expect(got, `${p.name} on ${t.name}`).toEqual(want);
        });
      }
    });
  }

  it("the fixtures can write every insert as the platform (so a refusal above is the policy's, not a bad statement)", async () => {
    await resetData(db);
    await seedPayouts(db);
    await fixtures(db, [AGENT_ID]);
    for (const t of TABLES) {
      await db.exec("begin");
      try {
        const r = await rows(db, await t.insert(db, AGENT_ID, AGENT_ID));
        expect(r.length, t.name).toBe(1);
        const [id] = await t.ids(db, AGENT_ID);
        if (t.update) expect((await rows(db, t.update(id))).length, `${t.name} update`).toBe(1);
      } finally {
        await db.exec("rollback");
      }
    }
  });
});
