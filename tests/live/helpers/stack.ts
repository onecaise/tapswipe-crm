// Fixtures for tests that run against a REAL local Supabase stack
// (`supabase start` + `supabase functions serve`), not PGlite.
//
// The RLS tests under tests/rls prove what Postgres enforces. They cannot prove
// anything about the Edge Functions: those are Deno, they authenticate the JWT
// themselves, they call PostgREST rather than Postgres directly, and they talk
// to Storage. Every one of those layers is a place the deployed behaviour can
// diverge from what the policies alone imply, so these tests drive the real
// HTTP endpoints with real access tokens.
//
// Everything here is namespaced with a `live-` prefix and torn down afterwards,
// so a developer's own local data survives a run.

import { execSync } from "node:child_process";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, inject } from "vitest";

import {
  FUNCTIONS_DOWN_MESSAGE,
  functionsRuntimeHealthy,
  isRuntimeDownResponse,
} from "./functions-runtime";

export type StackConfig = {
  apiUrl: string;
  anonKey: string;
  serviceRoleKey: string;
};

let cachedConfig: StackConfig | null = null;

/**
 * Local stack credentials.
 *
 * Read from `supabase status -o env` rather than hardcoded, so this keeps
 * working when the CLI rotates the demo keys (it did once already — the old
 * long-lived `super-secret-jwt-token...` anon key is gone in recent versions).
 * Env vars win, so the same suite can be pointed at a branch/preview stack.
 */
export function getStackConfig(): StackConfig {
  if (cachedConfig) return cachedConfig;

  const fromEnv = {
    apiUrl: process.env.SUPABASE_URL,
    anonKey: process.env.SUPABASE_ANON_KEY,
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };

  if (fromEnv.apiUrl && fromEnv.anonKey && fromEnv.serviceRoleKey) {
    cachedConfig = fromEnv as StackConfig;
    return cachedConfig;
  }

  const raw = execSync("npx supabase status -o env", {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  const values = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const match = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
    if (match) values.set(match[1], match[2]);
  }

  const apiUrl = fromEnv.apiUrl ?? values.get("API_URL");
  const anonKey = fromEnv.anonKey ?? values.get("ANON_KEY");
  const serviceRoleKey =
    fromEnv.serviceRoleKey ?? values.get("SERVICE_ROLE_KEY");

  if (!apiUrl || !anonKey || !serviceRoleKey) {
    throw new Error(
      "Could not read API_URL / ANON_KEY / SERVICE_ROLE_KEY from `supabase status`. " +
        "Is the local stack running?",
    );
  }

  cachedConfig = { apiUrl, anonKey, serviceRoleKey };
  return cachedConfig;
}

/**
 * True when EVERY registered function answers with its own 401.
 *
 * It used to accept any HTTP status from one (since removed) function, so a
 * dead runtime behind a live Kong -- 503 "name resolution failed" -- counted as
 * served. See tests/live/helpers/functions-runtime.ts. The run-level gate is
 * global-setup.ts; this stays for anything that wants to ask mid-run.
 */
export async function functionsAreServed(): Promise<boolean> {
  const { apiUrl } = getStackConfig();
  return (await functionsRuntimeHealthy(apiUrl, { deadlineMs: 0 })).ok;
}

/**
 * Call at the TOP LEVEL of a test file that needs Edge Functions.
 *
 * Returns true only when the runtime is down AND ALLOW_SKIPPED_FUNCTION_TESTS=1
 * was set -- without the opt-in, global-setup.ts has already failed the run
 * with FUNCTIONS_DOWN_MESSAGE and no file gets this far. In the opt-in case it
 * registers a root beforeEach that skips every test in the file (counted by
 * skip-reporter.ts), and the file's beforeAll should return early on true.
 */
export function skipWhenFunctionsDown(): boolean {
  const down = inject("functionsDown") === true;
  if (down) {
    beforeEach((ctx) => {
      ctx.skip(`${FUNCTIONS_DOWN_MESSAGE} (ALLOW_SKIPPED_FUNCTION_TESTS=1)`);
    });
  }
  return down;
}

/**
 * Invokes each function once and waits for it to stop 502-ing.
 *
 * Call this before asserting on status codes. The CLI writes a `.npmrc` into a
 * function's directory the first time that function is invoked, its own file
 * watcher sees the write, and the whole runtime restarts — so the *first*
 * request to each new function tends to come back 502 "invalid response from the
 * upstream server", and so does anything else in flight during the restart.
 *
 * Without this the failure is thoroughly misleading: a correct function looks
 * like it returns 502 instead of 403, and only the functions that happened to be
 * warmed earlier pass.
 */
export async function warmFunctions(names: readonly string[]): Promise<void> {
  for (const name of names) {
    for (let attempt = 0; attempt < 15; attempt++) {
      // Unauthenticated and empty-bodied: the point is to boot the isolate, and
      // whatever it answers is fine as long as it is not a restart.
      const { status } = await invoke(name, {});
      if (status !== 502) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

export function adminClient(): SupabaseClient {
  const { apiUrl, serviceRoleKey } = getStackConfig();
  return createClient(apiUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function anonClient(): SupabaseClient {
  const { apiUrl, anonKey } = getStackConfig();
  return createClient(apiUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** A client that acts as a specific signed-in user, RLS and all. */
export function userClient(accessToken: string): SupabaseClient {
  const { apiUrl, anonKey } = getStackConfig();
  return createClient(apiUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

/**
 * Exported because the Manage Users suite has to sign a persona in by password
 * — proving a deactivated account is refused needs the *correct* password to be
 * the thing that gets refused, or the test proves nothing.
 */
export const PASSWORD = "live-test-password-123";

type Persona = {
  key: "admin" | "owner" | "intruder" | "deactivated";
  email: string;
  fullName: string;
  role: "admin" | "agent";
  isActive: boolean;
};

const PERSONAS: Persona[] = [
  {
    key: "admin",
    email: "live-admin@tapswipe.test",
    fullName: "Live Admin",
    role: "admin",
    isActive: true,
  },
  {
    key: "owner",
    email: "live-owner@tapswipe.test",
    fullName: "Live Owner Agent",
    role: "agent",
    isActive: true,
  },
  {
    key: "intruder",
    email: "live-intruder@tapswipe.test",
    fullName: "Live Intruder Agent",
    role: "agent",
    isActive: true,
  },
  {
    key: "deactivated",
    email: "live-deactivated@tapswipe.test",
    fullName: "Live Deactivated Agent",
    role: "agent",
    isActive: false,
  },
];

export type PersonaKey = Persona["key"];

/** Persona key -> the email they sign in with. */
export const PERSONA_EMAILS = Object.fromEntries(
  PERSONAS.map((persona) => [persona.key, persona.email]),
) as Record<PersonaKey, string>;

/**
 * The four values documents.owner_type allows, and the table each one's
 * agent_id comes from.
 *
 * Mirrors OWNER_TABLES in supabase/functions/_shared/documents.ts. Every one of
 * them is provisioned per persona, because "works for merchants" was true of the
 * document panel for months while three of the four were untested — and one of
 * them (support_ticket) had no UI at all.
 */
export const OWNER_TABLES = {
  merchant: "merchants",
  lead: "leads",
  pre_app: "pre_apps",
  support_ticket: "support_tickets",
} as const;

export type OwnerType = keyof typeof OWNER_TABLES;

export const OWNER_TYPES = Object.keys(OWNER_TABLES) as OwnerType[];

export type Fixtures = {
  userIds: Record<PersonaKey, string>;
  tokens: Record<PersonaKey, string>;
  /** merchants.id owned by each persona. */
  merchantIds: Record<PersonaKey, number>;
  /** One record of each of the four owner types, per persona. */
  ownerIds: Record<PersonaKey, Record<OwnerType, number>>;
  /** A record id that has never existed. */
  missingId: number;
};

export const MISSING_ID = 987654;
/**
 * The LEGACY per-record documents bucket. No function signs into it since
 * 20261013121000 closed that path, and no fixture writes to it any more; it is
 * still limited and still swept by teardownFixtures(), because the bucket and
 * any old objects in it exist until scripts/purge-legacy-documents.mjs runs.
 */
export const BUCKET = "documents";

/**
 * The per-bucket upload ceiling every private bucket carries (52428800, set by
 * the bucket migrations), re-asserted on each run by provisionFixtures().
 * Redeclared rather than imported from lib/, which would make this helper
 * depend on the `@/` alias.
 */
export const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;

/**
 * The second private bucket, holding uploaded residual reports.
 *
 * Like `documents` it is created out-of-band — neither is in any migration — so a
 * freshly started local stack has neither and every signing call 404s until
 * provisionFixtures() creates them.
 */
export const RESIDUAL_BUCKET = "residual-imports";

/**
 * The third private bucket, holding the marketing material library.
 *
 * Created out-of-band like the other two, and the one whose two directions
 * have different answers: marketing-material-file-url requires an admin to
 * upload and any active user to download, so a test that only ever signs in as
 * an admin would not notice the download branch losing its rep access.
 */
export const MARKETING_BUCKET = "marketing";

/**
 * The fourth private bucket, holding the business document library behind
 * /documents. Created by migration 20261013120500. Same two-direction shape as
 * marketing: business-document-file-url requires an admin to upload and any
 * active user to download.
 */
export const BUSINESS_DOCUMENTS_BUCKET = "business-documents";

/**
 * Agent numbers given to the personas, so an import file can name them.
 *
 * Only the two active agents get one. The admin and the deactivated agent are
 * deliberately left without: an unrecognised number has to be reachable in a test
 * without inventing a fifth persona, and a resolved-but-deactivated rep is its own
 * case that a test opts into by assigning one.
 */
export const PERSONA_AGENT_NUMBERS: Partial<Record<PersonaKey, string>> = {
  owner: "LIVE-4471",
  intruder: "LIVE-9902",
};

/** An agent number no persona holds, for the unknown_agent path. */
export const UNKNOWN_AGENT_NUMBER = "LIVE-0000";

/**
 * Creates four users, and for each one record of every owner type, and signs
 * everyone in.
 *
 * Four personas rather than two: with only an owner and an intruder, a
 * deactivated caller and a stranger produce the same rejection and neither
 * assertion means much. Each persona owns their *own* merchant, so the
 * deactivated case is testing deactivation and not ownership — if the
 * deactivated agent pointed at someone else's merchant, a 404 would look like a
 * pass for entirely the wrong reason.
 */
export async function provisionFixtures(): Promise<Fixtures> {
  const admin = adminClient();

  await teardownFixtures();

  // The three buckets are created by a MIGRATION (20261009170000) and are
  // deliberately NOT created here. This helper used to create them, which is
  // how a bucket missing on dev went unnoticed: every suite provisioned its own
  // and stayed green. updateBucket below errors on a bucket that does not
  // exist, so a missing one now fails provisioning loudly, naming the bucket.
  //
  // fileSizeLimit is still re-applied on every run: a bucket that predates the
  // limit keeps accepting unbounded uploads and nothing says so.
  // It is also the ONLY thing that limits an upload — config.toml's
  // `[storage] file_size_limit` does not apply to a signed PUT (measured: 120 MiB
  // accepted with it set to 50MiB), and the buckets came back from listBuckets()
  // with file_size_limit = null.
  for (const bucket of [
    BUCKET,
    RESIDUAL_BUCKET,
    MARKETING_BUCKET,
    BUSINESS_DOCUMENTS_BUCKET,
  ]) {
    const { error: limitError } = await admin.storage.updateBucket(bucket, {
      public: false,
      fileSizeLimit: MAX_DOCUMENT_BYTES,
    });
    if (limitError) {
      throw new Error(
        `Bucket ${bucket} is missing or could not be limited (it should come from migration 20261009170000): ${limitError.message}`,
      );
    }
  }

  const userIds = {} as Record<PersonaKey, string>;
  const tokens = {} as Record<PersonaKey, string>;
  const merchantIds = {} as Record<PersonaKey, number>;
  const ownerIds = {} as Record<PersonaKey, Record<OwnerType, number>>;

  for (const persona of PERSONAS) {
    const { data: created, error: createError } =
      await admin.auth.admin.createUser({
        email: persona.email,
        password: PASSWORD,
        email_confirm: true,
      });
    if (createError || !created.user) {
      throw new Error(
        `Could not create ${persona.email}: ${createError?.message}`,
      );
    }
    userIds[persona.key] = created.user.id;

    // profiles has no insert policy by design — rows are written by the
    // service role, exactly as the create-user function does it.
    const { error: profileError } = await admin.from("profiles").insert({
      id: created.user.id,
      full_name: persona.fullName,
      // The denormalised copy of auth.users.email, which create-user also
      // writes. It was missing here, and that made these personas
      // unrepresentative of any real account: stage-user-import detects an
      // address that already exists by reading profiles.email, so a persona
      // with a null copy looked like a brand-new person to the importer. Any
      // feature that resolves a profile BY EMAIL is invisible to a fixture that
      // does not set one.
      email: persona.email,
      role: persona.role,
      is_active: persona.isActive,
      // Only the two active agents get one, so an import file can name them and
      // an unrecognised number is still reachable without a fifth persona.
      agent_number: PERSONA_AGENT_NUMBERS[persona.key] ?? null,
    });
    if (profileError) {
      throw new Error(
        `Could not insert profile for ${persona.email}: ${profileError.message}`,
      );
    }

    const { data: merchant, error: merchantError } = await admin
      .from("merchants")
      .insert({
        agent_id: created.user.id,
        mid: `LIVE-MID-${persona.key.toUpperCase()}`,
        dba: `Live ${persona.fullName} Co`,
        city: "Nashville",
        state: "TN",
        legal_business_name: `Live ${persona.fullName} Co LLC`,
        status: "active",
        processor: "TSYS",
        // A rate, as an approved merchant has: commit v3 refuses a merchant
        // with none (20261030160000).
        split_agent_pct: 50,
        split_company_pct: 50,
      })
      .select("id")
      .single();
    if (merchantError || !merchant) {
      throw new Error(
        `Could not insert merchant for ${persona.email}: ${merchantError?.message}`,
      );
    }
    merchantIds[persona.key] = merchant.id;

    // The other three document-owning types. Each function resolves the parent
    // record's agent_id through a per-owner_type table lookup, so "an agent
    // cannot upload against a record that isn't theirs" is four separate code
    // paths through OWNER_TABLES, not one — and only the merchant one was ever
    // exercised.
    const { data: lead, error: leadError } = await admin
      .from("leads")
      .insert({
        agent_id: created.user.id,
        dba: `Live ${persona.key} Lead`,
        merchant_legal_name: `Live ${persona.fullName} Lead LLC`,
        status: "new",
      })
      .select("id")
      .single();
    if (leadError || !lead) {
      throw new Error(`Could not insert lead for ${persona.email}: ${leadError?.message}`);
    }

    const { data: preApp, error: preAppError } = await admin
      .from("pre_apps")
      .insert({
        agent_id: created.user.id,
        dba_name: `Live ${persona.key} Pre-App`,
        legal_business_name: `Live ${persona.fullName} Pre-App LLC`,
        status: "draft",
      })
      .select("id")
      .single();
    if (preAppError || !preApp) {
      throw new Error(
        `Could not insert pre-app for ${persona.email}: ${preAppError?.message}`,
      );
    }

    const { data: ticket, error: ticketError } = await admin
      .from("support_tickets")
      .insert({
        agent_id: created.user.id,
        subject: `Live ${persona.key} Ticket`,
        message: "Document fixture.",
        status: "open",
      })
      .select("id")
      .single();
    if (ticketError || !ticket) {
      throw new Error(
        `Could not insert ticket for ${persona.email}: ${ticketError?.message}`,
      );
    }

    ownerIds[persona.key] = {
      merchant: merchant.id,
      lead: lead.id,
      pre_app: preApp.id,
      support_ticket: ticket.id,
    };

    // Sign in as the persona. A deactivated profile is not a banned auth.users
    // row, so this succeeds for all four — which is the whole point of the
    // is_active_agent() check inside the functions: a deactivated agent walks
    // in holding a perfectly valid token.
    const { data: session, error: signInError } = await anonClient()
      .auth.signInWithPassword({ email: persona.email, password: PASSWORD });
    if (signInError || !session.session) {
      throw new Error(
        `Could not sign in ${persona.email}: ${signInError?.message}`,
      );
    }
    tokens[persona.key] = session.session.access_token;
  }

  return {
    userIds,
    tokens,
    merchantIds,
    ownerIds,
    missingId: MISSING_ID,
  };
}

/**
 * Clears every payout row that references `userId`, in FK order.
 *
 * FIVE references to profiles, all NO ACTION: rep_payout_rows.agent_id,
 * rep_payout_import_rows.agent_id, rep_payout_batches.imported_by, and both
 * rep_payout_row_history.agent_id and .changed_by. Any one of them still present
 * makes deleteUser fail on the FK — and this is not hypothetical: it has already
 * happened once. A probe script's teardown deleted the profile without clearing
 * staging rows, did not check the error, and the surviving rep then resolved an
 * agent number the next run expected to be unknown. It presented as a parser bug.
 *
 * Order matters: history and staging first (they reference profiles directly),
 * then ledger rows, then batches — a batch cannot go while ledger rows point at it
 * either, since rep_payout_rows.batch_id is `set null` but the delete would still
 * have to run.
 *
 * Called by both teardownFixtures and deleteUserCompletely, so ad-hoc accounts
 * created inside a test get the same treatment.
 */
async function clearPayoutRows(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  await admin.from("rep_payout_row_history").delete().eq("agent_id", userId);
  await admin.from("rep_payout_row_history").delete().eq("changed_by", userId);
  await admin.from("rep_payout_import_rows").delete().eq("agent_id", userId);
  await admin.from("rep_payout_rows").delete().eq("agent_id", userId);

  // Ledger rows belonging to OTHER reps can still point at a batch this user
  // imported (batch_id), so those have to be detached before the batch goes.
  // `set null` on the FK means an update, not a cascade.
  const { data: batches } = await admin
    .from("rep_payout_batches")
    .select("id")
    .eq("imported_by", userId);
  const batchIds = (batches ?? []).map((batch) => batch.id as number);

  if (batchIds.length > 0) {
    // Except an override line, which must carry its batch
    // (rep_payout_rows_adjustment_no_figures, 20261102120000): detaching one
    // is refused, and so would be the batch delete's own SET NULL. It is
    // derived from the batch's lines, so it goes with the batch.
    const { error: overrideLinesError } = await admin
      .from("rep_payout_rows")
      .delete()
      .eq("line_kind", "override")
      .in("batch_id", batchIds);
    if (overrideLinesError) {
      throw new Error(`Could not delete override lines: ${overrideLinesError.message}`);
    }
    await admin
      .from("rep_payout_rows")
      .update({ batch_id: null })
      .in("batch_id", batchIds);
    await admin
      .from("rep_payout_import_rows")
      .delete()
      .in("batch_id", batchIds);
    await admin.from("rep_payout_batches").delete().eq("imported_by", userId);
  }
}

/**
 * Clears every user-import batch imported by `userId`.
 *
 * user_import_batches.imported_by is the EIGHTEENTH reference to profiles, and
 * like the other seventeen it is NO ACTION — so a batch left behind makes
 * deleteUser fail on the FK, the persona survives teardown, and the next run
 * dies on "user already registered". Exactly the trap clearPayoutRows documents,
 * with one more door.
 *
 * Only the batch needs deleting: user_import_rows.batch_id is `on delete
 * cascade`, and its user_id carries no FK at all (deliberately — an import row
 * is provenance and must outlive the account it names).
 */
async function clearUserImports(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  await admin.from("user_import_batches").delete().eq("imported_by", userId);
}

/**
 * Clears this user's marketing library rows — the TWENTIETH and TWENTY-FIRST
 * references to profiles(id), both NO ACTION, both able to block deleteUser.
 *
 * Shaped like clearPayoutRows rather than like clearUserImports, and for the
 * identical reason: a material this admin uploaded can carry events logged by a
 * DIFFERENT rep, and marketing_material_events.material_id is NO ACTION. So
 * deleting the materials by uploaded_by is not enough on its own — somebody
 * else's events would block it, and the FK that failed would name
 * marketing_materials while the row actually in the way belongs to a rep this
 * teardown was never asked about.
 *
 * Events first, by material and then by actor; materials last. The two event
 * deletes overlap (this user's events on their own material are caught twice)
 * and that is fine — the alternative is one cleverer query that stops being
 * obviously correct.
 *
 * Unlike documents, there is no storage object to tidy up here: the bucket
 * holds company collateral, not per-user uploads, and a test that uploads one
 * removes it itself.
 */
/**
 * Deletes a user's quotes, which takes their quote line items with them.
 *
 * ONE delete, unlike clearMarketingMaterials below, and the difference is the
 * ON DELETE clause rather than an oversight: quote_line_items.quote_id is
 * CASCADE, so the lines cannot outlive the quote and cannot belong to anybody
 * but the quote's owner. A marketing event can belong to a different rep from
 * the material it names, which is why that one needs two passes.
 *
 * But note what the cascade does NOT cover, because it is the reason this
 * function exists at all. quotes.lead_id is ON DELETE CASCADE too, so an
 * ordinary quote — built by a rep on their own lead — would go when their
 * leads go. An ADMIN may file a quote FOR one rep ON another rep's lead
 * (is_admin() satisfies both halves of the insert policy), and that row
 * carries this user's agent_id while hanging off somebody else's lead, where
 * no cascade of theirs can reach it.
 *
 * quotes.agent_id is the twenty-second reference to profiles(id) and NO
 * ACTION, so a leftover row blocks deleteUser — the trap the four teardown
 * lists exist for, and the one that presents as "user already registered" on
 * the NEXT run rather than as a foreign key on this one.
 */
async function clearQuotes(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  await admin.from("quotes").delete().eq("agent_id", userId);
}

/**
 * merchant_rep_shares (20261014130000): primary_agent_id and
 * secondary_agent_id are the twenty-fourth and twenty-fifth references to
 * profiles(id), both NO ACTION.
 *
 * Every share this user is part of OR that sits on their merchant, which is
 * the part a flat by-rep list cannot express: merchant_id is ON DELETE
 * RESTRICT, and a share on this user's merchant can name two OTHER reps -- so
 * deleting by rep alone leaves it standing, and the merchants delete then
 * fails naming merchant_rep_shares for a row this teardown never looked at.
 *
 * Ledger lines naming those shares go FIRST: rep_payout_rows.rep_share_id is
 * ON DELETE RESTRICT too (20261014140000), and a shared pair includes the
 * OTHER rep's line, which clearPayoutRows (by agent) never reaches. Must run
 * before the owner tables are deleted. Errors are thrown, not swallowed: an
 * unchecked failure here resurfaces as "user already registered" next run.
 */
export async function clearRepShares(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  const { data: merchants } = await admin
    .from("merchants")
    .select("id")
    .eq("agent_id", userId);
  const merchantIds = (merchants ?? []).map((merchant) => merchant.id as number);

  const filters = [`primary_agent_id.eq.${userId}`, `secondary_agent_id.eq.${userId}`];
  if (merchantIds.length > 0) filters.push(`merchant_id.in.(${merchantIds.join(",")})`);
  const { data: shares, error: readError } = await admin
    .from("merchant_rep_shares")
    .select("id")
    .or(filters.join(","));
  if (readError) throw new Error(`Could not read shares for ${userId}: ${readError.message}`);

  const shareIds = (shares ?? []).map((share) => share.id as number);
  if (shareIds.length === 0) return;

  const { error: linesError } = await admin
    .from("rep_payout_rows")
    .delete()
    .in("rep_share_id", shareIds);
  if (linesError) throw new Error(`Could not delete shared lines: ${linesError.message}`);

  const { error: sharesError } = await admin
    .from("merchant_rep_shares")
    .delete()
    .in("id", shareIds);
  if (sharesError) throw new Error(`Could not delete shares: ${sharesError.message}`);
}

/**
 * merchant_overrides (20261102120000): recipient_id is the TWENTY-SIXTH
 * reference to profiles(id), NO ACTION -- the shares' shape exactly.
 *
 * Every override this user receives OR that sits on their merchant (an
 * override on this user's merchant names somebody else, and merchant_id is ON
 * DELETE RESTRICT). The override lines naming them go first:
 * rep_payout_rows.override_id is ON DELETE RESTRICT, and a pair includes the
 * OTHER person's line, which clearPayoutRows (by agent) never reaches. Must
 * run before the owner tables are deleted. Errors are thrown, not swallowed.
 */
export async function clearOverrides(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  const { data: merchants } = await admin
    .from("merchants")
    .select("id")
    .eq("agent_id", userId);
  const merchantIds = (merchants ?? []).map((merchant) => merchant.id as number);

  const filters = [`recipient_id.eq.${userId}`];
  if (merchantIds.length > 0) filters.push(`merchant_id.in.(${merchantIds.join(",")})`);
  const { data: overrides, error: readError } = await admin
    .from("merchant_overrides")
    .select("id")
    .or(filters.join(","));
  if (readError) throw new Error(`Could not read overrides for ${userId}: ${readError.message}`);

  const overrideIds = (overrides ?? []).map((override) => override.id as number);
  if (overrideIds.length === 0) return;

  const { error: linesError } = await admin
    .from("rep_payout_rows")
    .delete()
    .in("override_id", overrideIds);
  if (linesError) throw new Error(`Could not delete override lines: ${linesError.message}`);

  const { error: overridesError } = await admin
    .from("merchant_overrides")
    .delete()
    .in("id", overrideIds);
  if (overridesError) throw new Error(`Could not delete overrides: ${overridesError.message}`);
}

/**
 * agent_delegates (20261217163453, partner login): delegate_id and
 * principal_id are the TWENTY-SEVENTH and TWENTY-EIGHTH references to
 * profiles(id), both NO ACTION. A delegation row -- live, or revoked history
 * -- naming this user from either side blocks deleteUser, so every one goes
 * first, before any other teardown step. Errors are thrown, not swallowed.
 */
export async function clearAgentDelegates(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  const { error } = await admin
    .from("agent_delegates")
    .delete()
    .or(`delegate_id.eq.${userId},principal_id.eq.${userId}`);
  if (error) throw new Error(`Could not delete partner logins for ${userId}: ${error.message}`);
}

/**
 * notes.created_by and tasks.created_by (20261218150714, partner login step
 * 2) are the TWENTY-NINTH and THIRTIETH references to profiles(id), both NO
 * ACTION: the real author. An admin's or a partner login's note on someone
 * else's record carries THAT rep's agent_id and this user's created_by, so
 * nothing keyed on agent_id reaches it, and it blocks deleteUser. Removes
 * every note and task this user wrote or owns, then the cross_agent_delete
 * rows the service-role deletes leave behind (no auth.uid() here). Errors
 * are thrown, not swallowed.
 */
export async function clearNotesAndTasks(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  for (const table of ["notes", "tasks"] as const) {
    const { data, error: readError } = await admin
      .from(table)
      .select("id")
      .or(`created_by.eq.${userId},agent_id.eq.${userId}`);
    if (readError) throw new Error(`Could not read ${table} for ${userId}: ${readError.message}`);
    const ids = (data ?? []).map((row) => row.id as number);
    if (ids.length === 0) continue;
    const { error } = await admin.from(table).delete().in("id", ids);
    if (error) throw new Error(`Could not delete ${table} for ${userId}: ${error.message}`);
    await admin
      .from("audit_log")
      .delete()
      .eq("table_name", table)
      .in("row_id", ids.map(String));
  }
}

async function clearMarketingMaterials(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  const { data: materials } = await admin
    .from("marketing_materials")
    .select("id")
    .eq("uploaded_by", userId);
  const materialIds = (materials ?? []).map((material) => material.id as number);

  if (materialIds.length > 0) {
    await admin
      .from("marketing_material_events")
      .delete()
      .in("material_id", materialIds);
  }

  await admin.from("marketing_material_events").delete().eq("agent_id", userId);
  await admin.from("marketing_materials").delete().eq("uploaded_by", userId);
}

/**
 * Clears this user's business documents -- business_documents.uploaded_by, the
 * TWENTY-THIRD reference to profiles(id), NO ACTION, able to block deleteUser.
 *
 * One pass, unlike clearMarketingMaterials: nothing references a business
 * document (there is no event table), so the rows cannot be held in place by
 * somebody else's. The objects go first, by the keys the rows name, because the
 * bucket is private and an orphaned object is invisible.
 */
async function clearBusinessDocuments(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  const { data: docs } = await admin
    .from("business_documents")
    .select("file_key")
    .eq("uploaded_by", userId);
  const keys = (docs ?? [])
    .map((doc) => doc.file_key as string | null)
    .filter((key): key is string => typeof key === "string" && key !== "");
  if (keys.length > 0) {
    await admin.storage.from(BUSINESS_DOCUMENTS_BUCKET).remove(keys);
  }
  await admin.from("business_documents").delete().eq("uploaded_by", userId);
}

/**
 * Clears any reporting line pointing at `userId`.
 *
 * profiles.manager_id is one of twenty-one references to profiles(id) and the only
 * one that is not NO ACTION — `on delete set null`, because a manager leaving
 * should not block deleting their profile the way an unresolved payout row
 * correctly does. So unlike clearPayoutRows and clearUserImports, this one is
 * NOT here to stop deleteUser failing: Postgres would null the column by
 * itself.
 *
 * It is here because of the other failure mode, which is quieter and therefore
 * worse. A fixture that names a manager and a teardown that removes that
 * manager leave a surviving persona whose reporting line vanished with no
 * error anywhere — and the next test that asserts anything about the structure
 * is reading state this file created by accident. Clearing it on purpose, with
 * an UPDATE rather than a DELETE (the row belongs to the OTHER rep), keeps the
 * teardown's effect equal to what it looks like.
 */
async function clearManagerReferences(
  admin: SupabaseClient,
  userId: string,
): Promise<void> {
  await admin
    .from("profiles")
    .update({ manager_id: null })
    .eq("manager_id", userId);
}

/**
 * Removes everything provisionFixtures created, in FK order.
 *
 * merchants.agent_id and documents.agent_id reference profiles with no ON
 * DELETE clause, so deleting the auth user first would fail on the profiles
 * cascade. The five rep_payout references are the same trap with five doors —
 * see clearPayoutRows, and clearUserImports for the eighteenth. The
 * nineteenth, profiles.manager_id, is the one reference that cannot block a
 * delete — clearManagerReferences explains why it is cleared anyway. Storage
 * objects are removed by prefix, keyed on the user id.
 */
export async function teardownFixtures(): Promise<void> {
  const admin = adminClient();
  const emails = new Set(PERSONAS.map((p) => p.email));

  const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const stale = (list?.users ?? []).filter(
    (u) => u.email && emails.has(u.email),
  );

  for (const user of stale) {
    // Partner logins first: both columns are NO ACTION references to profiles.
    await clearAgentDelegates(admin, user.id);
    // Then every note and task this user wrote or owns (created_by, NO ACTION).
    await clearNotesAndTasks(admin, user.id);

    // All four owner types, not just merchant. The key is
    // {agent_id}/{owner_type}/{owner_id}/{uuid}, so anything filed against a
    // lead, pre-app or ticket used to survive teardown — invisible, since the
    // bucket is private, and cumulative across runs.
    for (const ownerType of OWNER_TYPES) {
      const { data: objects } = await admin.storage
        .from(BUCKET)
        .list(`${user.id}/${ownerType}`, { limit: 1000 });
      // list() is one level deep, so walk {owner_type}/<id>/ to reach the files.
      for (const dir of objects ?? []) {
        const { data: files } = await admin.storage
          .from(BUCKET)
          .list(`${user.id}/${ownerType}/${dir.name}`, { limit: 1000 });
        const paths = (files ?? []).map(
          (f) => `${user.id}/${ownerType}/${dir.name}/${f.name}`,
        );
        if (paths.length > 0) await admin.storage.from(BUCKET).remove(paths);
      }
    }

    // Collected before the delete, because the delete is what makes them
    // unfindable — and the cross-agent audit trigger keys its rows on the owner
    // record's id, not the agent.
    //
    // All four document-owning tables, in FK order: pre_apps.lead_id references
    // leads (`on delete set null`, so it does not block, but the pre-app has to
    // be reachable) and support_tickets.merchant_id references merchants, so
    // tickets and pre-apps go before the records they point at.
    const ownerRowIds = new Map<string, string[]>();
    for (const table of [
      "support_tickets",
      "pre_apps",
      "merchants",
      "leads",
    ] as const) {
      const { data: found } = await admin
        .from(table)
        .select("id")
        .eq("agent_id", user.id);
      ownerRowIds.set(table, (found ?? []).map((row) => String(row.id)));
    }

    // Before the owner deletes below: a share's merchant_id is ON DELETE
    // RESTRICT, so a leftover share fails the merchants delete.
    await clearRepShares(admin, user.id);
    await clearOverrides(admin, user.id);
    await admin.from("documents").delete().eq("agent_id", user.id);
    for (const table of ownerRowIds.keys()) {
      const { error: ownerDeleteError } = await admin
        .from(table)
        .delete()
        .eq("agent_id", user.id);
      // Checked for the same reason deleteUser's error is: a silent FK failure
      // here leaves the record behind, deleteUser then fails on the profiles
      // reference, and the persona survives into the next run.
      if (ownerDeleteError) {
        throw new Error(
          `Could not delete ${table} for ${user.email}: ${ownerDeleteError.message}`,
        );
      }
    }

    // The deletes above fire log_cross_agent_change() — a service-role
    // connection has no auth.uid(), so every removed row counts as cross-agent
    // and leaves a cross_agent_delete behind. Cleared here, after the delete
    // rather than before, or the rows this generates would outlive it.
    for (const [table, ids] of ownerRowIds) {
      if (ids.length > 0) {
        await admin
          .from("audit_log")
          .delete()
          .eq("table_name", table)
          .in("row_id", ids);
      }
    }

    // Before deleteUser, not after, and not optional: audit_log.actor_id
    // references profiles(id) with no ON DELETE clause, so a persona who has
    // performed an audited admin action cannot be deleted while those rows
    // exist. deleteUser would fail on the FK, the persona would survive, and
    // the next run would collide with a "user already registered" error that
    // says nothing about the real cause.
    //
    // Both sides: as the actor of an action, and as the target of one.
    await admin.from("audit_log").delete().eq("actor_id", user.id);
    await admin.from("audit_log").delete().eq("row_id", user.id);

    await clearPayoutRows(admin, user.id);
    await clearUserImports(admin, user.id);
    await clearQuotes(admin, user.id);
    await clearMarketingMaterials(admin, user.id);
    await clearBusinessDocuments(admin, user.id);
    await clearManagerReferences(admin, user.id);

    // Residual import files, removed by the {batch_id}/ prefix. Listed rather
    // than guessed at, because the filename is whatever was uploaded.
    const { data: batchDirs } = await admin.storage
      .from(RESIDUAL_BUCKET)
      .list("", { limit: 1000 });
    for (const dir of batchDirs ?? []) {
      const { data: files } = await admin.storage
        .from(RESIDUAL_BUCKET)
        .list(dir.name, { limit: 1000 });
      const paths = (files ?? []).map((f) => `${dir.name}/${f.name}`);
      if (paths.length > 0) {
        await admin.storage.from(RESIDUAL_BUCKET).remove(paths);
      }
    }

    const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
    // Checked, not ignored. A silent FK failure here leaves the persona behind and
    // the next run dies on "user already registered", which says nothing about the
    // real cause — and a surviving persona can make a later assertion pass or fail
    // for reasons unrelated to the code under test.
    if (deleteError) {
      throw new Error(
        `Could not delete ${user.email}: ${deleteError.message}. ` +
          "Something still references their profiles row — check the five " +
          "rep_payout FKs and audit_log.",
      );
    }
  }
}

/**
 * Deletes an ad-hoc user created inside a test, with the same FK ordering.
 *
 * Tests that create accounts through the create-user function own the cleanup:
 * teardownFixtures only knows about the four named personas.
 */
export async function deleteUserCompletely(userId: string): Promise<void> {
  const admin = adminClient();
  await clearAgentDelegates(admin, userId);
  await clearNotesAndTasks(admin, userId);
  await admin.from("audit_log").delete().eq("actor_id", userId);
  await admin.from("audit_log").delete().eq("row_id", userId);
  await clearRepShares(admin, userId);
  await clearOverrides(admin, userId);
  await clearPayoutRows(admin, userId);
  await clearUserImports(admin, userId);
  await clearQuotes(admin, userId);
  await clearMarketingMaterials(admin, userId);
  await clearBusinessDocuments(admin, userId);
  await clearManagerReferences(admin, userId);

  const { error } = await admin.auth.admin.deleteUser(userId);
  if (error) {
    throw new Error(`Could not delete ${userId}: ${error.message}`);
  }
}

export type FunctionResponse = {
  status: number;
  body: Record<string, unknown>;
  /** Verbatim text, for reporting when the body isn't JSON (e.g. a 500 page). */
  raw: string;
};

/** POSTs to a served Edge Function as `accessToken`, or unauthenticated. */
export async function invoke(
  name: string,
  body: unknown,
  accessToken?: string,
): Promise<FunctionResponse> {
  const { apiUrl, anonKey } = getStackConfig();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    apikey: anonKey,
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  // The runtime can die MID-RUN (the CLI's hot reload sometimes fails to
  // reboot it), after global-setup.ts has already passed. Kong then answers
  // every function with a 502 or 503 of its own, and without this each test
  // would fail on "expected 503 to be 200", naming a function rather than the
  // runtime. A restart also 502s, but for seconds -- so retry for a while and
  // only then call it an outage, with one clear message.
  const RUNTIME_GRACE_MS = 20_000;
  const startedAt = Date.now();
  let response: Response;
  let raw: string;
  for (;;) {
    try {
      response = await fetch(`${apiUrl}/functions/v1/${name}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    } catch (err) {
      // Nothing answered at all.
      throw new Error(`${FUNCTIONS_DOWN_MESSAGE} (calling ${name}: ${err instanceof Error ? err.message : err})`);
    }
    raw = await response.text();
    if (!isRuntimeDownResponse(response.status, raw)) break;
    if (Date.now() - startedAt > RUNTIME_GRACE_MS) {
      throw new Error(
        `${FUNCTIONS_DOWN_MESSAGE} (calling ${name}: ${response.status} ${raw.replace(/\s+/g, " ").slice(0, 80)})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // Left empty; `raw` carries the detail.
  }

  return { status: response.status, body: parsed, raw };
}

/**
 * Rewrites a signed URL's origin to the host-reachable one.
 *
 * Inside the containers SUPABASE_URL is `http://kong:8000`, so that's the
 * origin supabase-js stamps onto the URLs it signs. The path and token are what
 * matter; only the hostname is unreachable from the test process. This is a
 * local-stack artifact — in production the function's SUPABASE_URL is already
 * the public one.
 */
export function toReachableUrl(signedUrl: string): string {
  const { apiUrl } = getStackConfig();
  const signed = new URL(signedUrl);
  const target = new URL(apiUrl);
  signed.protocol = target.protocol;
  signed.host = target.host;
  return signed.toString();
}
