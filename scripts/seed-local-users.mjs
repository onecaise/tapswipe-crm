/**
 * Creates the local development accounts: one agent, one admin.
 *
 *   npm run seed:local
 *
 * Why this is a script and not documentation: `supabase db reset` drops
 * `auth.users` along with everything else, so these accounts vanish every time
 * the schema is rebuilt — which is often while migrations are being written.
 * Re-running this is faster than rediscovering what the credentials were.
 *
 * Why not `supabase/seed.sql`, which would run automatically on reset: seeding
 * an account in SQL means hand-writing a bcrypt hash into `auth.users` and
 * hoping GoTrue's expectations don't shift. Going through the Auth admin API
 * uses the same path production does, so a password that works here works in
 * the app.
 *
 * Local stack only. It reads the URL and keys from `supabase status` and
 * refuses to run against anything that isn't localhost — a service-role key is
 * involved, and this creates accounts.
 */

import { execSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

const ACCOUNTS = [
  {
    email: "agent@tapswipe.test",
    password: "local-dev-agent-123",
    full_name: "Avery Agent",
    role: "agent",
  },
  {
    email: "admin@tapswipe.test",
    password: "local-dev-admin-123",
    full_name: "Adrian Admin",
    role: "admin",
  },
];

function statusValue(raw, key) {
  const match = raw.match(new RegExp(`"?${key}"?\\s*[:=]\\s*"([^"]+)"`));
  if (!match) throw new Error(`supabase status did not report ${key}`);
  return match[1];
}

const raw = execSync("npx supabase status -o env", { encoding: "utf8" });
const url = statusValue(raw, "API_URL");
const secretKey = statusValue(raw, "SECRET_KEY");
const publishableKey = statusValue(raw, "PUBLISHABLE_KEY");

const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost", "0.0.0.0"].includes(host)) {
  throw new Error(
    `Refusing to run: ${url} is not a local stack. This uses a service-role ` +
      `key and creates accounts, so it is local-only by design.`,
  );
}

const admin = createClient(url, secretKey, { auth: { persistSession: false } });
const anon = createClient(url, publishableKey, {
  auth: { persistSession: false },
});

// Recreate rather than skip-if-exists, so a half-seeded state (a user with no
// profile row, say) resolves itself instead of persisting as a puzzle.
const { data: existing } = await admin.auth.admin.listUsers();
const wanted = new Set(ACCOUNTS.map((account) => account.email));
/**
 * Every column that references profiles(id), in an order that satisfies the
 * FKs between the tables themselves — replies before tickets, history before
 * rows, rows before batches, children before leads.
 *
 * ALL EIGHTEEN in this list are `ON DELETE NO ACTION`, so any single leftover row
 * blocks the delete. This list used to be two entries (audit_log, pre_apps),
 * which was fine only because nothing else had been seeded yet. Once
 * seed-dev-payouts.mjs had run, the rep owned rep_payout_rows, the delete below
 * failed on the FK, the user survived, and createUser then reported
 * `email_exists` (422) — an error naming the one thing that was not the
 * problem. That is the trap CLAUDE.md records a teardown walking into once
 * already, and a partial list is how you walk into it again.
 *
 * Regenerate after adding any table with an agent_id:
 *
 *   select c.conrelid::regclass, a.attname
 *   from pg_constraint c
 *   join unnest(c.conkey) with ordinality k(attnum, ord) on true
 *   join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
 *   where c.contype = 'f' and c.confrelid = 'public.profiles'::regclass;
 */
const PROFILE_REFERENCES = [
  // user_import_rows is deliberately absent: its user_id carries no FK, and its
  // rows go with the batch by cascade. Only the batch references profiles.
  ["user_import_batches", "imported_by"],
  ["rep_payout_row_history", "agent_id"],
  ["rep_payout_row_history", "changed_by"],
  ["rep_payout_rows", "agent_id"],
  ["rep_payout_import_rows", "agent_id"],
  ["rep_payout_batches", "imported_by"],
  ["support_ticket_replies", "author_id"],
  ["support_tickets", "agent_id"],
  ["documents", "agent_id"],
  // business_documents.uploaded_by, the twenty-third reference (20261013120000),
  // NO ACTION. No child table points at it, so one entry is enough; the
  // objects behind the rows stay in the local bucket, invisible and harmless.
  ["business_documents", "uploaded_by"],
  ["notes", "agent_id"],
  ["tasks", "agent_id"],
  // notes.created_by and tasks.created_by, the twenty-ninth and thirtieth
  // references (20261218150714, partner login step 2), NO ACTION: the real
  // author. An admin's or a partner login's note on SOMEONE ELSE'S record
  // carries that rep's agent_id and this user's created_by, so the agent_id
  // entries above cannot reach it.
  ["notes", "created_by"],
  ["tasks", "created_by"],
  ["bug_reports", "agent_id"],
  ["bug_reports", "resolved_by"],
  // quotes, and only quotes: quote_line_items.quote_id is ON DELETE CASCADE,
  // so a rep's lines go with their quotes and the child table needs no entry.
  // The deliberate contrast with the marketing pair handled by hand below,
  // where material_id is NO ACTION and the events must be cleared first.
  //
  // DO NOT DELETE THIS ENTRY on the grounds that quotes.lead_id is also ON
  // DELETE CASCADE. That cascade is real, and for an ordinary quote — one a
  // rep built on their own lead — deleting their leads would indeed take it.
  // It is not enough, because an ADMIN may file a quote FOR one rep ON
  // another rep's lead: is_admin() satisfies both halves of the insert
  // policy, so the row carries rep X's agent_id while hanging off rep Y's
  // lead, and deleting X's own leads cannot reach it. quotes.agent_id is NO
  // ACTION, so that row then blocks deleting X — surfacing on the NEXT run as
  // "user already registered", which names the one thing that is not wrong.
  //
  // Measured against the local stack, not reasoned about: deleteUser stayed
  // blocked until this delete ran. tests/rls/quotes.test.ts pins the
  // cross-owner insert that makes it possible.
  ["quotes", "agent_id"],
  // merchant_rep_shares, the twenty-fourth and twenty-fifth references
  // (20261014130000), both NO ACTION. Before "merchants" below, because
  // merchant_id is ON DELETE RESTRICT; and shares on this user's OWN merchants
  // that name two other reps are cleared by merchant before this loop runs.
  ["merchant_rep_shares", "primary_agent_id"],
  ["merchant_rep_shares", "secondary_agent_id"],
  // merchant_overrides.recipient_id, the twenty-sixth reference
  // (20261102120000), NO ACTION. Same shape as the shares: overrides on this
  // user's OWN merchants, and the override lines of both, are cleared by hand
  // before this loop runs.
  ["merchant_overrides", "recipient_id"],
  ["ghost_sheets", "agent_id"],
  ["pre_apps", "agent_id"],
  ["merchants", "agent_id"],
  ["leads", "agent_id"],
  ["audit_log", "actor_id"],
];

for (const user of existing.users.filter((user) => wanted.has(user.email))) {
  // agent_delegates (20261217163453, partner login): delegate_id and
  // principal_id, the twenty-seventh and twenty-eighth references to
  // profiles(id), both NO ACTION. Any delegation row naming this user from
  // either side -- live or revoked history -- goes first, before any other
  // step. Checked: an unchecked failure resurfaces as email_exists next run.
  const { error: delegatesError } = await admin
    .from("agent_delegates")
    .delete()
    .or(`delegate_id.eq.${user.id},principal_id.eq.${user.id}`);
  if (delegatesError) {
    throw new Error(`Could not delete partner logins: ${delegatesError.message}`);
  }

  // profiles.manager_id -- one of twenty-one references to profiles(id) and the one
  // that is NOT in PROFILE_REFERENCES above, deliberately. That list DELETES
  // rows, and the row carrying a manager_id is another rep's whole profile.
  //
  // It also cannot block this delete the way the other eighteen can: it is the
  // single `on delete set null` reference, so Postgres would clear it on its
  // own. Done explicitly anyway, because the thing to avoid here is not a
  // failed delete but a silent one -- a seeded reporting line quietly
  // disappearing from a surviving rep's row, with nothing in this script
  // admitting it happened.
  await admin
    .from("profiles")
    .update({ manager_id: null })
    .eq("manager_id", user.id);


  // marketing_materials and marketing_material_events — the TWENTIETH and
  // TWENTY-FIRST references to profiles(id), handled here rather than as two
  // more entries in PROFILE_REFERENCES for the reason that list cannot express:
  // a material this admin uploaded can carry events logged by a DIFFERENT rep,
  // and marketing_material_events.material_id is NO ACTION. Deleting by
  // uploaded_by alone fails on somebody else's row, naming marketing_materials
  // while the row in the way belongs to a rep this teardown was never asked
  // about. Events first, by material and then by actor; materials last.
  const { data: ownMaterials } = await admin
    .from("marketing_materials")
    .select("id")
    .eq("uploaded_by", user.id);
  const materialIds = (ownMaterials ?? []).map((material) => material.id);
  if (materialIds.length > 0) {
    await admin
      .from("marketing_material_events")
      .delete()
      .in("material_id", materialIds);
  }
  await admin
    .from("marketing_material_events")
    .delete()
    .eq("agent_id", user.id);
  await admin
    .from("marketing_materials")
    .delete()
    .eq("uploaded_by", user.id);

  // merchant_rep_shares: every share this user is part of OR that sits on
  // their merchant -- a share on this rep's merchant between two OTHER reps is
  // the case the by-rep entries in PROFILE_REFERENCES cannot reach, and its
  // merchant_id is ON DELETE RESTRICT. Ledger lines naming those shares go
  // first: rep_payout_rows.rep_share_id is ON DELETE RESTRICT too
  // (20261014140000), and a shared pair includes the OTHER rep's line. Checked,
  // because an unchecked failure here resurfaces as email_exists next run.
  const { data: ownMerchants } = await admin
    .from("merchants")
    .select("id")
    .eq("agent_id", user.id);
  const merchantIds = (ownMerchants ?? []).map((merchant) => merchant.id);
  const shareFilters = [
    `primary_agent_id.eq.${user.id}`,
    `secondary_agent_id.eq.${user.id}`,
  ];
  if (merchantIds.length > 0) {
    shareFilters.push(`merchant_id.in.(${merchantIds.join(",")})`);
  }
  const { data: shares, error: sharesReadError } = await admin
    .from("merchant_rep_shares")
    .select("id")
    .or(shareFilters.join(","));
  if (sharesReadError) {
    throw new Error(`Could not read shares: ${sharesReadError.message}`);
  }
  const shareIds = (shares ?? []).map((share) => share.id);
  if (shareIds.length > 0) {
    const { error: linesError } = await admin
      .from("rep_payout_rows")
      .delete()
      .in("rep_share_id", shareIds);
    if (linesError) {
      throw new Error(`Could not delete shared lines: ${linesError.message}`);
    }
    const { error: sharesError } = await admin
      .from("merchant_rep_shares")
      .delete()
      .in("id", shareIds);
    if (sharesError) {
      throw new Error(`Could not delete shares: ${sharesError.message}`);
    }
  }

  // merchant_overrides: every override this user receives OR that sits on
  // their merchant (merchant_id is ON DELETE RESTRICT, and one on this rep's
  // merchant names somebody else). Its lines first: rep_payout_rows.override_id
  // is ON DELETE RESTRICT, and a pair includes the other person's line.
  const overrideFilters = [`recipient_id.eq.${user.id}`];
  if (merchantIds.length > 0) {
    overrideFilters.push(`merchant_id.in.(${merchantIds.join(",")})`);
  }
  const { data: overrides, error: overridesReadError } = await admin
    .from("merchant_overrides")
    .select("id")
    .or(overrideFilters.join(","));
  if (overridesReadError) {
    throw new Error(`Could not read overrides: ${overridesReadError.message}`);
  }
  const overrideIds = (overrides ?? []).map((override) => override.id);
  if (overrideIds.length > 0) {
    const { error: overrideLinesError } = await admin
      .from("rep_payout_rows")
      .delete()
      .in("override_id", overrideIds);
    if (overrideLinesError) {
      throw new Error(`Could not delete override lines: ${overrideLinesError.message}`);
    }
    const { error: overridesError } = await admin
      .from("merchant_overrides")
      .delete()
      .in("id", overrideIds);
    if (overridesError) {
      throw new Error(`Could not delete overrides: ${overridesError.message}`);
    }
  }

  // An override line must carry its batch (20261102120000), so the batch
  // delete in the loop below (its FK sets batch_id NULL) would be refused
  // while another person's override line still points at it. Those lines
  // are derived from the batch, so they go first.
  const { data: ownBatches } = await admin
    .from("rep_payout_batches")
    .select("id")
    .eq("imported_by", user.id);
  const ownBatchIds = (ownBatches ?? []).map((batch) => batch.id);
  if (ownBatchIds.length > 0) {
    const { error: batchOverrideLinesError } = await admin
      .from("rep_payout_rows")
      .delete()
      .eq("line_kind", "override")
      .in("batch_id", ownBatchIds);
    if (batchOverrideLinesError) {
      throw new Error(`Could not delete override lines: ${batchOverrideLinesError.message}`);
    }
  }
  for (const [table, column] of PROFILE_REFERENCES) {
    await admin.from(table).delete().eq(column, user.id);
  }

  // Checked, rather than fired and forgotten. An unchecked delete that fails is
  // exactly how the above presented as a puzzle instead of as a foreign key.
  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  if (deleteError) {
    throw new Error(
      `Could not delete the existing ${user.email}: ` +
        `${deleteError.message || JSON.stringify(deleteError)}\n` +
        `Something still references this profile — most likely a new table ` +
        `with an agent_id that is missing from PROFILE_REFERENCES above. ` +
        `Re-run the query in that comment to find it.`,
    );
  }
}

const results = [];
for (const account of ACCOUNTS) {
  const { data: created, error: createError } =
    await admin.auth.admin.createUser({
      email: account.email,
      password: account.password,
      email_confirm: true,
    });
  if (createError) throw createError;

  // profiles has no insert policy by design — rows are created by the
  // service role, which is what the create-user Edge Function does too.
  const { error: profileError } = await admin.from("profiles").insert({
    id: created.user.id,
    full_name: account.full_name,
    // Mirrors create-user, which copies it from the created auth user. Taken
    // from `created.user` rather than `account` so it matches what GoTrue
    // actually stored, normalisation included.
    //
    // Omitting it made these accounts unrepresentative of any real one, and not
    // only cosmetically: anything that resolves a profile BY EMAIL cannot see a
    // row whose copy is null. stage-user-import detects an address that already
    // has an account exactly that way, so locally-seeded users looked like
    // brand-new people to a bulk import. The identical omission in
    // tests/live/helpers/stack.ts failed two tests before it was found; this
    // one had nothing asserting against it at all.
    email: created.user.email,
    role: account.role,
    is_active: true,
  });
  if (profileError) throw profileError;

  // Prove the credentials actually work rather than assuming the create
  // succeeded — this is the exact call the login form makes.
  const { error: signInError } = await anon.auth.signInWithPassword({
    email: account.email,
    password: account.password,
  });

  results.push({
    email: account.email,
    password: account.password,
    role: account.role,
    signIn: signInError ? `FAILED: ${signInError.message}` : "ok",
  });
}

console.log(`\nLocal accounts on ${url}\n`);
for (const row of results) {
  console.log(`  ${row.role.padEnd(6)} ${row.email.padEnd(24)} ${row.password}`);
  console.log(`         sign-in check: ${row.signIn}`);
}
console.log(
  `\nThese live only in the local stack and are dropped by ` +
    `\`supabase db reset\`. Re-run \`npm run seed:local\` after a reset.\n`,
);
