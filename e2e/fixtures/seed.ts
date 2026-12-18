import { execSync } from "node:child_process";
import fs from "node:fs";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Fixtures for the e2e suite: three personas and five period states.
 *
 * **This suite provisions its own data and does not depend on the seed-dev-*
 * scripts.** That is the difference between a suite and a script that works on
 * one machine: those scripts are throwaway bootstraps an operator runs by hand,
 * and a spec that assumed their output would pass or fail according to what
 * somebody last clicked. Everything the specs assert on is created here.
 *
 * Runs against the LOCAL stack only, and refuses anything else — it holds the
 * service-role key and creates accounts with a known password. Same guard, and
 * same reason, as tests/live/helpers/stack.ts.
 *
 * Idempotent by construction: personas are looked up before being created, and
 * the payout rows for the periods below are deleted and rewritten on every run.
 * So `npm run test:e2e` twice in a row is the same as once, which matters
 * because a failed run leaves whatever it had done behind.
 */

/** Known, throwaway, local-only. Mirrors PASSWORD in tests/live/helpers. */
export const E2E_PASSWORD = "e2e-test-password-123";

/**
 * The two territory labels, and who carries which.
 *
 * profiles.territory is free text with no vocabulary, so these are just
 * strings — prefixed like everything else here so they cannot collide with a
 * real label somebody set by hand in the dev database.
 *
 * The split is what makes the territory filter falsifiable from a browser: the
 * agent is alone in North, and the OTHER agent is alone in South, so filtering
 * an admin's dashboard by South has to produce the other agent's numbers and
 * not the agent's, and not the company's.
 */
export const TERRITORIES = { agent: "E2E North", agent2: "E2E South" } as const;

export const PERSONAS = {
  admin: { email: "e2e-admin@tapswipe.test", fullName: "E2E Admin", role: "admin", agentNumber: "9001", territory: null },
  agent: { email: "e2e-agent@tapswipe.test", fullName: "E2E Agent", role: "agent", agentNumber: "9002", territory: TERRITORIES.agent },
  agent2: { email: "e2e-agent2@tapswipe.test", fullName: "E2E Agent Two", role: "agent", agentNumber: "9003", territory: TERRITORIES.agent2 },
  /**
   * Exists to be signed out, and is shared with nothing.
   *
   * `supabase.auth.signOut()` defaults to `scope: "global"`, which revokes the
   * user's refresh tokens on the server for every device at once. The stored
   * access token in e2e/.auth/*.json stays cryptographically valid — JWTs are
   * not checked against a revocation list — so most specs never notice. The one
   * that does is root-redirect.spec.ts's rotated-cookie test, which deliberately
   * backdates `expires_at` to force a refresh, and that refresh is exactly what
   * a global sign-out kills.
   *
   * So logging out as `agent` in one spec reds an unrelated spec two files
   * later, with a failure that points at the proxy rather than at the cause.
   * Hence a persona whose session nothing else depends on. Do not reuse it.
   */
  logout: { email: "e2e-logout@tapswipe.test", fullName: "E2E Logout", role: "agent", agentNumber: "9004", territory: null },
  /**
   * The THIRD rep of the shared-account specs: party to no share, paid on
   * an ordinary line in the shared period. Exists so "a rep outside the pair
   * sees nothing of it" is asserted with a real session that has a statement
   * of its own, rather than with agent or agent2, who are the pair. Owns no
   * other records, like `logout`.
   */
  agent3: { email: "e2e-agent3@tapswipe.test", fullName: "E2E Agent Three", role: "agent", agentNumber: "9005", territory: null },
} as const;

export type PersonaKey = keyof typeof PERSONAS;

/**
 * Where auth.setup.ts saves each persona's cookies, and where every spec reads
 * them from. Repo-root-relative: Playwright resolves storageState from the cwd,
 * and npm run test:e2e runs from the root.
 *
 * Lives here rather than in auth.setup.ts because Playwright forbids a spec
 * importing a test file — so anything shared between setup and the specs has to
 * sit in a plain module.
 */
export const storageStateFor = (persona: PersonaKey): string =>
  `e2e/.auth/${persona}.json`;

/**
 * The period states the specs exercise. Kept here rather than inline in the
 * specs so a spec names the state it is about ("EMPTY_PERIOD") instead of a
 * bare date whose significance is invisible.
 */
export const PERIODS = {
  /** Many rows, three reps — the scoping and grouping case. */
  many: "2027-04",
  /** Exactly one row, for the singular/plural and one-group case. */
  single: "2027-05",
  /** The value edge cases: null, zero, negative, huge, long text. */
  edge: "2027-03",
  /** Valid format, deliberately no rows — the empty-state case. */
  empty: "2027-09",
} as const;

/** The long merchant name whose nowrap once pushed six money columns off screen. */
export const LONG_MERCHANT_NAME =
  "Extremely Long Merchant Trading Name That Will Not Fit In A Table Cell Without Being Truncated Somehow";

/** The largest value numeric(14,2) holds, and the one StatCard used to clip. */
export const HUGE_FIGURE = 999999999999.99;

/**
 * The API URL and PUBLISHABLE key, for specs that forge a request the way
 * someone with devtools open would.
 *
 * Read from `supabase status` rather than scraped from the page: Next inlines
 * NEXT_PUBLIC_* at build time, so `process.env` does not exist in the browser
 * and `page.evaluate(() => process.env.X)` throws a ReferenceError rather than
 * returning undefined. The service-role key is deliberately NOT exposed here —
 * a spec that could bypass RLS could not prove anything about it.
 */
export function publicStackConfig(): { apiUrl: string; publishableKey: string } {
  const { apiUrl, publishableKey } = localStackConfig();
  return { apiUrl, publishableKey };
}

/**
 * The four owner types documents can hang off, mirroring the check constraint
 * on documents.owner_type and DOCUMENT_OWNER_TYPES in lib/documents.ts.
 */
export const DOC_OWNER_TYPES = [
  "merchant",
  "lead",
  "pre_app",
  "support_ticket",
] as const;

export type DocOwnerType = (typeof DOC_OWNER_TYPES)[number];

/** Where each owner type's detail page lives, for a spec to navigate to. */
export const DOC_OWNER_PATHS: Record<DocOwnerType, string> = {
  merchant: "/merchants",
  lead: "/leads",
  pre_app: "/pre-apps",
  support_ticket: "/support-tickets",
};

/**
 * One record of every document-owning type, per persona.
 *
 * Every persona gets a full set rather than only the ones a spec happens to
 * need, because half the document matrix is "the same page, as somebody else":
 * an agent must be refused another agent's record and an admin must reach it,
 * and both need the *other* persona's record to exist.
 */
export type DocOwnerIds = Record<DocOwnerType, number>;

export type SeedResult = {
  ids: Record<PersonaKey, string>;
  /** The one published marketing material, for the marketing specs. */
  materialId: number;
  /** The one published business document, for the Document Center specs. */
  businessDocumentId: number;
  /** persona -> owner type -> record id, for the document specs. */
  /** Every persona but `logout` and `agent3`, which own no records — see PERSONAS. */
  docOwners: Record<Exclude<PersonaKey, "logout" | "agent3">, DocOwnerIds>;
  /** The agent's two-version quote, for the quote print spec. */
  quote: QuoteFixture;
  /** The task rows behind the dashboard digest and the follow-up affordance. */
  tasks: TaskFixture;
  /** The agent's own lead for the timeline spec, with one row per source. */
  timeline: TimelineFixture;
  /** The store catalog: a branded device, what fits it, and what does not. */
  store: StoreFixture;
  /** A saved proposal on the agent's MERCHANT, for the second print route. */
  merchantProposal: MerchantProposalFixture;
  /** The two shared-account merchants and the live share between them. */
  shares: ShareFixture;
  apiUrl: string;
};

/**
 * The catalog the store specs browse, with the ids resolved.
 *
 * Five products rather than two, because each is a different thing the store
 * has to get right and only this combination can tell a working filter from no
 * filter at all:
 *
 *   * `deviceId`          — a branded device. The one a rep adds.
 *   * `otherDeviceId`     — a device of a DIFFERENT brand, so "filter by
 *                           brand" and "filter by type" have something to
 *                           exclude. Without it a filter that returned
 *                           everything would pass.
 *   * `fittingAddonId`    — linked to `deviceId`, and MONTHLY, so it is both
 *                           the compatibility assertion and the monthly half
 *                           of the split.
 *   * `nonFittingAddonId` — linked to `otherDeviceId` only. The assertion that
 *                           matters most: an add-on that exists, is priced,
 *                           and must NOT be offered under `deviceId`. A
 *                           fixture without it would pass against a store that
 *                           ignored product_compatibility entirely.
 *   * `archivedDeviceId`  — live-looking but archived, so "an inactive product
 *                           is hidden" is about a row that is really there.
 */
export type StoreFixture = {
  deviceId: number;
  otherDeviceId: number;
  fittingAddonId: number;
  nonFittingAddonId: number;
  archivedDeviceId: number;
};

/** The agent's merchant, with one saved proposal on it. */
export type MerchantProposalFixture = {
  merchantId: number;
  /** The quote_group_id, which is what the print path is keyed on. */
  groupId: string;
  quoteId: number;
};

/**
 * The store catalog's text and figures, as data both the seed and the specs
 * read.
 *
 * Every name carries the E2E prefix so `ensureStoreCatalog` can converge on it
 * by sku, and so a spec locating by name cannot accidentally match a real
 * product if one is ever added to a dev database.
 *
 * The figures are chosen so the two totals cannot be confused for each other:
 * one device at 400.00 and two monthly add-ons at 25.00 gives $400.00 one-time
 * and $50.00 monthly. Nothing here sums to anything either total could be
 * mistaken for, and no two products share a price.
 */
export const STORE_FIXTURE = {
  brand: "E2E Hardware Co",
  otherBrand: "E2E Rival Co",
  deviceType: "E2E countertop",
  otherDeviceType: "E2E full POS",
  device: {
    sku: "E2E-STORE-TERM",
    name: "E2E Store Terminal",
    price: 400,
  },
  otherDevice: {
    sku: "E2E-STORE-POS",
    name: "E2E Store POS Station",
    price: 1200,
  },
  /** Fits `device`. Monthly, so it is the recurring half of the split. */
  fittingAddon: {
    sku: "E2E-STORE-DOCK",
    name: "E2E Store Charging Dock",
    price: 25,
  },
  /** Fits `otherDevice` ONLY. Must never be offered under `device`. */
  nonFittingAddon: {
    sku: "E2E-STORE-SLEEVE",
    name: "E2E Store POS Sleeve",
    price: 15,
  },
  /** Archived, so it must not appear in the store at all. */
  archivedDevice: {
    sku: "E2E-STORE-OLD",
    name: "E2E Store Retired Terminal",
    price: 99,
  },
  /** The title the proposal specs SAVE under, and clear by. */
  proposalTitle: "E2E store proposal",
  /**
   * The SEEDED merchant proposal's title, and deliberately a different string.
   *
   * It must not be `proposalTitle`: the specs that save a proposal clear by
   * title first, so sharing one would make the lead specs delete the fixture
   * the merchant print spec needs. Found exactly that way — the merchant print
   * test passed in isolation and failed in the file run, which is the shape
   * CLAUDE.md warns is a wrong measurement rather than flaky infrastructure.
   */
  merchantProposalTitle: "E2E seeded merchant proposal",
} as const;

/**
 * A lead of the agent's carrying exactly one row from every timeline source.
 *
 * ## Why a dedicated lead rather than the agent's main one
 *
 * The main lead already has four tasks, two quote versions and documents, so it
 * looks like the cheaper fixture. It is not, for two reasons that bite in
 * different ways:
 *
 *   * marketing.spec.ts calls `clearMarketingEvents(docOwners.agent.lead)` to
 *     get a clean empty state. Specs run in parallel across files, so a
 *     timeline assertion about a marketing event on that lead would pass or
 *     fail on which file got there first.
 *   * Its audit trail is not knowable. The seed's own service-role UPDATEs to
 *     that lead (the follow-up reset, the quote contact re-assert) each fire
 *     log_cross_agent_change() with `auth.uid()` null, so every run leaves
 *     another `cross_agent_update` row behind. Counting audit entries there
 *     means counting how many times anybody has ever run the suite.
 *
 * Same reasoning as `quietLeadId`: a spec's precondition should not depend on
 * another spec's cleanup.
 *
 * ## And why exactly one row per source
 *
 * The spec's claim is about WHICH sources a role can see, not about volume. One
 * row each makes "the admin sees six kinds of event and the rep sees five"
 * countable, and makes the one absent kind unambiguous.
 */
export type TimelineFixture = {
  /** The lead, owned by `agent`. Nothing else in the suite touches it. */
  leadId: number;
  /** Its single quote version, and the group the print link is keyed on. */
  quoteId: number;
  quoteGroupId: string;
};

/**
 * The timeline fixture's text, as data both the seed and the spec read.
 *
 * Every string is distinctive enough to locate by, because the spec asserts on
 * what is RENDERED rather than on row counts — the lead page draws these same
 * rows into four panels as well as into the feed, so a locator scoped to the
 * timeline section plus a unique string is what keeps the two apart.
 */
export const TIMELINE_FIXTURE = {
  dba: "E2E-TIMELINE-agent",
  noteBody: "E2E timeline note — merchant asked about chargeback fees",
  taskTitle: "E2E timeline task — confirm bank letter",
  quoteTitle: "E2E timeline quote",
  /**
   * What the admin writes into `lead_source`, which is what makes the audit
   * row exist at all: log_cross_agent_change() fires only when the actor is
   * not the row's `agent_id`, so a rep's own edit leaves no trail and an
   * admin's does. A free-text column nothing else asserts on.
   */
  adminLeadSource: "E2E admin edit",
  /** The status the admin moves the quote to, for the quotes-table audit row. */
  adminQuoteStatus: "accepted",
} as const;

/**
 * The seeded tasks, with the dates resolved.
 *
 * Dates are returned rather than recomputed in a spec: they are offsets from
 * "today", so a spec that worked them out again would be a second clock to
 * disagree with this one — and the whole point of the overdue/upcoming split is
 * which side of today a date falls on.
 */
export type TaskFixture = {
  /** The agent's lead, which carries the overdue and the upcoming task. */
  leadId: number;
  /** The agent's merchant, carrying the one task outside the 7-day window. */
  merchantId: number;
  /**
   * A second lead of the agent's, deliberately carrying no tasks at all.
   *
   * Exists so "the reconciliation block renders nothing" can be asserted on a
   * lead that is simply quiet, rather than by completing the other lead's tasks
   * and putting them back — which would make one spec's precondition depend on
   * another spec's cleanup, and leave the fixture mutated if it failed halfway.
   */
  quietLeadId: number;
  /** YYYY-MM-DD of the agent's earliest OPEN task — the one the button adopts. */
  earliestOpenDue: string;
  /** YYYY-MM-DD of the agent's upcoming task, inside the window. */
  upcomingDue: string;
};

/**
 * Titles and due-date offsets, as data both the seed and the specs read.
 *
 * Four tasks for the agent rather than one, because each is a different thing
 * the digest has to get right, and only the last two can tell a working window
 * from no window at all:
 *
 *   * overdue  — late. Must appear, under Overdue.
 *   * upcoming — inside the 7-day window. Must appear, and not under Overdue.
 *   * distant  — open and dated, well past the window. Must NOT appear.
 *   * done     — completed, and dated EARLIER than overdue. Must not appear,
 *                and must not be picked as "the earliest open task" — which is
 *                the only way to tell a digest that filters on completed from
 *                one that forgot to.
 *
 * The admin gets one of their own so the admin's digest is non-empty, which is
 * what makes "and it does not show the agent's" a real assertion rather than a
 * page that happens to be blank.
 */
export const TASK_FIXTURE = {
  overdue: { title: "E2E overdue pricing call", dueOffset: -3 },
  upcoming: { title: "E2E upcoming paperwork", dueOffset: 2 },
  distant: { title: "E2E distant annual review", dueOffset: 60 },
  done: { title: "E2E already handled callback", dueOffset: -9 },
  adminOwn: { title: "E2E admin own reconciliation", dueOffset: -1 },
} as const;

/**
 * A date `offset` days from today, as YYYY-MM-DD.
 *
 * UTC throughout, matching nextWeekBound() in lib/leads.ts and the Postgres
 * `today` the queries resolve against — both the local stack's database and the
 * Node runtime run UTC, so there is one calendar here rather than two.
 */
export function taskDueDate(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/**
 * One quote group on the agent's lead, in two versions.
 *
 * Two rather than one because the print route's whole version story needs a
 * superseded row to be about: "version 1 of 2", the warning that this sheet is
 * not the current offer, and the `?quote=` path that selects it.
 */
export type QuoteFixture = {
  /** The lead it hangs off — docOwners.agent.lead, restated for convenience. */
  leadId: number;
  /** The path segment: quote_group_id, which identifies the document. */
  groupId: string;
  /** Version 1 — superseded. Reached with `?quote=`. */
  firstId: number;
  /** Version 2 — what the bare group URL prints. */
  currentId: number;
};

/**
 * The quote fixture's figures, as data both the seed and the specs read.
 *
 * `price` is what the catalog held WHEN THE QUOTE WAS WRITTEN, and
 * `repricedTo` is what it holds now — the seed bumps both products after the
 * versions are saved. That gap is the point, and it is the only way to prove
 * the snapshot claim from a browser: a printed quote must show `price`, and a
 * page that joined `products` live would show `repricedTo` while looking
 * entirely correct. Nothing else in the suite would notice.
 */
export const QUOTE_FIXTURE = {
  title: "E2E countertop package",
  notes: "E2E terms — 36 month agreement, no early termination fee.",
  products: [
    {
      sku: "E2E-TERM-1",
      name: "E2E Countertop Terminal",
      price: 499,
      repricedTo: 611.25,
    },
    {
      sku: "E2E-PIN-1",
      name: "E2E PIN Pad",
      price: 149.5,
      repricedTo: 203.75,
    },
  ],
  /** Version 1: one terminal. 1 × 499.00 = $499.00. */
  v1: [{ sku: "E2E-TERM-1", quantity: 1 }],
  /** Version 2: 2 × 499.00 + 3 × 149.50 = $1,446.50. */
  v2: [
    { sku: "E2E-TERM-1", quantity: 2 },
    { sku: "E2E-PIN-1", quantity: 3 },
  ],
} as const;

/** The lead's contact, re-asserted by the seed so the quote can print it. */
export const QUOTE_LEAD_CONTACT = {
  contact_name: "E2E Quote Contact",
  contact_phone: "555-0142",
  contact_email: "quotes@e2e-lead.test",
} as const;

/**
 * Read once per process, because reading it is a PROCESS SPAWN.
 *
 * `npx supabase status` costs 2-4 seconds here, and this function has twelve
 * call sites — several of them inside `expect.poll` loops, where it was being
 * spawned once per poll iteration. That is what made
 * `documents-panel.spec.ts`'s two-tabs test marginal against the 30s per-test
 * timeout: it calls documentRows() twice and then polls storageObjectExists()
 * for up to ten seconds per file, so most of its wall clock was `npx` starting
 * up, not Storage being slow. Measured at ~1 failure in 3 in isolation before
 * this, with passing runs landing at 23-29s against a 30s budget.
 *
 * Safe to cache: the stack's ports and keys cannot change while a suite is
 * running — a `supabase stop` mid-run breaks the suite far more loudly than a
 * stale cache would. The non-local guard below still runs, on the first call,
 * which is the only call that could be wrong about it.
 */
type StackConfig = {
  apiUrl: string;
  serviceKey: string;
  publishableKey: string;
};

let cachedStackConfig: StackConfig | null = null;

function localStackConfig(): StackConfig {
  if (cachedStackConfig !== null) return cachedStackConfig;

  const raw = execSync("npx supabase status -o env", { encoding: "utf8" });
  const cfg = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim());
    if (match) cfg.set(match[1], match[2]);
  }

  const apiUrl = cfg.get("API_URL");
  const serviceKey = cfg.get("SERVICE_ROLE_KEY");
  // Taken from the SAME output rather than by spawning `supabase status` a
  // second time, which is what publicStackConfig() used to do. The memoisation
  // note above is the whole reason: the cost of this function is the process
  // spawn, so a second reader of the same text must not pay for it twice.
  const publishableKey = cfg.get("PUBLISHABLE_KEY");
  if (!apiUrl || !serviceKey || !publishableKey) {
    throw new Error(
      "Local Supabase stack is not running. Start it with `npx supabase start`.",
    );
  }
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(apiUrl)) {
    throw new Error(`Refusing to seed a non-local host: ${apiUrl}`);
  }

  cachedStackConfig = { apiUrl, serviceKey, publishableKey };
  return cachedStackConfig;
}

async function ensurePersona(
  db: SupabaseClient,
  key: PersonaKey,
): Promise<string> {
  const persona = PERSONAS[key];

  const { data: existing } = await db.auth.admin.listUsers({ perPage: 1000 });
  const found = (existing?.users ?? []).find((u) => u.email === persona.email);

  if (found) {
    // Re-assert the profile so a half-provisioned run from a previous failure
    // converges rather than persisting. agent_number in particular is what the
    // period page renders beside the rep's name.
    const { error } = await db
      .from("profiles")
      .update({
        full_name: persona.fullName,
        role: persona.role,
        is_active: true,
        must_change_password: false,
        agent_number: persona.agentNumber,
        // Re-asserted rather than set only on creation, for the reason
        // agent_number is: a persona provisioned before this column was part of
        // the fixture would otherwise keep a null territory forever, and the
        // dashboard's territory filter would quietly have nothing to select.
        territory: persona.territory,
      })
      .eq("id", found.id);
    if (error) throw new Error(`${persona.email} profile: ${error.message}`);
    return found.id;
  }

  const { data, error } = await db.auth.admin.createUser({
    email: persona.email,
    password: E2E_PASSWORD,
    email_confirm: true,
  });
  if (error || !data.user) {
    throw new Error(`${persona.email}: ${error?.message ?? "no user"}`);
  }

  // profiles has no insert policy — rows are created by service role alongside
  // auth.users, exactly as the create-user Edge Function does it.
  const { error: profileError } = await db.from("profiles").insert({
    id: data.user.id,
    full_name: persona.fullName,
    email: data.user.email,
    role: persona.role,
    is_active: true,
    must_change_password: false,
    agent_number: persona.agentNumber,
    territory: persona.territory,
  });
  if (profileError) {
    // Half an account is the ghost-user state lib/auth.ts routes to
    // /auth/error?error=no-profile. Undo rather than leave one behind.
    await db.auth.admin.deleteUser(data.user.id);
    throw new Error(`${persona.email} profile: ${profileError.message}`);
  }

  return data.user.id;
}

const firstOfMonth = (period: string) => `${period}-01`;

type LedgerRow = {
  agent_id: string;
  period: string;
  mid: string;
  merchant_name: string | null;
  volume: number | null;
  average_ticket: number | null;
  total_cost: number | null;
  residual_income: number | null;
  rep_split_pct: number | null;
};

function ledgerRows(ids: Record<PersonaKey, string>): LedgerRow[] {
  const rows: LedgerRow[] = [];

  // --- many: three reps, so "an agent sees only their own" can actually fail.
  for (let i = 0; i < 6; i += 1) {
    rows.push({
      agent_id: ids.agent, period: firstOfMonth(PERIODS.many),
      mid: `E2E-A${1000 + i}`, merchant_name: `E2E Agent Merchant ${i + 1}`,
      volume: 10000 + i * 100, average_ticket: 40, total_cost: 300,
      residual_income: 500 + i * 10, rep_split_pct: 55,
    });
  }
  for (let i = 0; i < 4; i += 1) {
    rows.push({
      agent_id: ids.agent2, period: firstOfMonth(PERIODS.many),
      mid: `E2E-B${2000 + i}`, merchant_name: `E2E Agent Two Merchant ${i + 1}`,
      volume: 8000, average_ticket: 30, total_cost: 200,
      residual_income: 400, rep_split_pct: 50,
    });
  }
  rows.push({
    agent_id: ids.admin, period: firstOfMonth(PERIODS.many),
    mid: "E2E-C3000", merchant_name: "E2E Admin Merchant",
    volume: 25000, average_ticket: 99, total_cost: 900,
    residual_income: 1200, rep_split_pct: 60,
  });
  // The long-name regression lives HERE, in a period of otherwise ordinary
  // figures, and deliberately not only in the edge period. The edge period also
  // contains a trillion-dollar row, which makes that table genuinely wider than
  // the viewport on its own — so an "all columns visible" assertion there would
  // be testing two variables at once and would fail for the wrong reason. With
  // normal figures alongside it, a long name is the only thing that could push
  // the money columns off screen, which is exactly the bug.
  rows.push({
    agent_id: ids.agent, period: firstOfMonth(PERIODS.many),
    mid: "E2E-A-LONGNAME", merchant_name: LONG_MERCHANT_NAME,
    volume: 9000, average_ticket: 35, total_cost: 250,
    residual_income: 450, rep_split_pct: 55,
  });

  // --- single: exactly one row, one group.
  rows.push({
    agent_id: ids.agent, period: firstOfMonth(PERIODS.single),
    mid: "E2E-SOLO", merchant_name: "E2E Only Merchant",
    volume: 1234.56, average_ticket: 12.34, total_cost: 100,
    residual_income: 250.5, rep_split_pct: 55,
  });

  // --- edge: one row per value case the ledger can actually hold.
  const edge: Omit<LedgerRow, "agent_id" | "period">[] = [
    { mid: "E2E-NULL-BOTH", merchant_name: "Both figures null",
      volume: 5000, average_ticket: 20, total_cost: 100,
      residual_income: null, rep_split_pct: null },
    { mid: "E2E-ZERO", merchant_name: "All zeroes",
      volume: 0, average_ticket: 0, total_cost: 0,
      residual_income: 0, rep_split_pct: 0 },
    { mid: "E2E-ZERO-SPLIT", merchant_name: "Zero split real residual",
      volume: 900, average_ticket: 9, total_cost: 9,
      residual_income: 750.25, rep_split_pct: 0 },
    { mid: "E2E-CLAWBACK", merchant_name: "Clawback month",
      volume: 0, average_ticket: 0, total_cost: -450.75,
      residual_income: -820.4, rep_split_pct: 55 },
    { mid: "E2E-HUGE", merchant_name: "Enormous figures",
      volume: HUGE_FIGURE, average_ticket: HUGE_FIGURE,
      total_cost: HUGE_FIGURE, residual_income: HUGE_FIGURE,
      rep_split_pct: 100 },
    // Postgres rounds these to the column's scale on the way in, which is what
    // makes "more precision than the UI expects" unreachable from the database.
    { mid: "E2E-PRECISION", merchant_name: "Over-precise input",
      volume: 1234.5678, average_ticket: 9.876543,
      total_cost: 0.005, residual_income: 88.4567, rep_split_pct: 33.333 },
    { mid: "E2E-NULL-NAME", merchant_name: null,
      volume: 700, average_ticket: 7, total_cost: 70,
      residual_income: 70, rep_split_pct: 50 },
    { mid: "E2E-INJECTION", merchant_name: "<script>alert('xss')</script>",
      volume: 700, average_ticket: 7, total_cost: 70,
      residual_income: 70, rep_split_pct: 50 },
    { mid: "E2E-LONG-NAME", merchant_name: LONG_MERCHANT_NAME,
      volume: 700, average_ticket: 7, total_cost: 70,
      residual_income: 70, rep_split_pct: 50 },
  ];
  for (const row of edge) {
    rows.push({ agent_id: ids.agent, period: firstOfMonth(PERIODS.edge), ...row });
  }
  // One edge-period row for the other rep, so the edge period is also a
  // scoping case rather than only a rendering one.
  rows.push({
    agent_id: ids.agent2, period: firstOfMonth(PERIODS.edge),
    mid: "E2E-OTHER-REP", merchant_name: "Belongs to agent two",
    volume: 100, average_ticket: 1, total_cost: 10,
    residual_income: 10, rep_split_pct: 50,
  });

  return rows;
}

/**
 * Provision everything the specs need. Safe to call repeatedly.
 *
 * The five payout tables are cleared only for the periods this suite owns, so
 * running it does not wipe whatever an operator has been looking at in the dev
 * database — the periods are deliberately in 2027 to keep them out of the way of
 * the seed-dev scripts' 2026.
 */
export async function seedE2E(): Promise<SeedResult> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const ids = {
    admin: await ensurePersona(db, "admin"),
    agent: await ensurePersona(db, "agent"),
    agent2: await ensurePersona(db, "agent2"),
    logout: await ensurePersona(db, "logout"),
    agent3: await ensurePersona(db, "agent3"),
  } satisfies Record<PersonaKey, string>;

  const ownedPeriods = Object.values(PERIODS).map(firstOfMonth);

  // History first: rep_payout_row_history.row_id references the ledger, and the
  // FK is NO ACTION — the same five-door trap CLAUDE.md documents for deleting
  // a user. Deleting rows without clearing history fails on the FK.
  const { data: doomed } = await db
    .from("rep_payout_rows")
    .select("id")
    .in("period", ownedPeriods);
  const doomedIds = (doomed ?? []).map((r) => r.id as number);
  if (doomedIds.length > 0) {
    await db.from("rep_payout_row_history").delete().in("row_id", doomedIds);
  }
  await db.from("rep_payout_rows").delete().in("period", ownedPeriods);

  const rows = ledgerRows(ids);
  const { error } = await db.from("rep_payout_rows").insert(rows);
  if (error) throw new Error(`ledger seed: ${error.message}`);

  // Events from previous runs, cleared before the specs add more. They are
  // append-only by design — no UPDATE or DELETE grant for `authenticated` —
  // so this runs as the service role, which bypasses both. Without it the
  // "sent to this lead" assertions would be reading an ever-growing pile from
  // every run that came before.
  await db
    .from("marketing_material_events")
    .delete()
    .in("agent_id", Object.values(ids));

  const docOwners = {
    admin: await ensureDocOwners(db, "admin", ids.admin),
    agent: await ensureDocOwners(db, "agent", ids.agent),
    agent2: await ensureDocOwners(db, "agent2", ids.agent2),
    // No entry for `logout`, and the Exclude says so out loud rather than
    // leaving a reader to wonder whether it was forgotten. That persona exists
    // to be signed out; it opens no records, so seeding it a merchant, a lead,
    // a pre-app and a ticket on every run would be four rows nothing reads.
  } satisfies Record<Exclude<PersonaKey, "logout" | "agent3">, DocOwnerIds>;

  await ensureDocumentsBucket(db);
  const materialId = await ensureMarketingMaterial(db, ids.admin);
  const businessDocumentId = await ensureBusinessDocument(db, ids.admin);
  const quote = await ensureQuote(db, ids.agent, docOwners.agent.lead);
  const tasks = await ensureTasks(db, ids, docOwners);
  await ensureReportingLine(db, ids);
  // After ensureQuote, which is what guarantees the catalog product this
  // fixture's own quote is built from.
  const timeline = await ensureTimelineLead(db, ids, materialId);
  const store = await ensureStoreCatalog(db);
  const merchantProposal = await ensureMerchantProposal(
    db,
    ids.agent,
    docOwners.agent.merchant,
    store,
  );
  await ensureCityAccounts(db, ids);
  ensureLegacyMerchant(ids.agent);
  const shares = await ensureShareFixture(db, ids);

  return {
    ids,
    docOwners,
    materialId,
    businessDocumentId,
    quote,
    tasks,
    timeline,
    store,
    merchantProposal,
    shares,
    apiUrl,
  };
}

/**
 * The accounts behind the "Find accounts in a city" specs.
 *
 * A made-up city so nothing else in the stack can land in it, with the two
 * rows that matter to the boundary: one in the agent's own book and one in
 * agent2's — the second carries a street and ZIP precisely so a spec can show
 * a rep never receives them. Plus an inactive one, which the search excludes.
 * Converges by MID (unique), so a re-run rewrites rather than duplicates.
 */
export const CITY_FIXTURE = {
  city: "Larkspur Hollow",
  state: "VT",
  own: { mid: "E2E-CITY-OWN", dba: "E2E City Agent Diner", legal: "E2E City Agent Diner LLC" },
  other: {
    mid: "E2E-CITY-OTHER",
    dba: "E2E City Rival Grill",
    // Long and unbroken on purpose: the 390px spec needs a name that WOULD
    // overflow a card that did not wrap it.
    legal: "E2ECityRivalGrillHoldingsInternationalLimitedLiabilityCompanyOfVermont LLC",
    street: "77 Hidden Lane",
    zip: "05401",
  },
  closed: { mid: "E2E-CITY-CLOSED", dba: "E2E City Closed Shop", legal: "E2E City Closed Shop LLC" },
  /** One more than accounts_in_city() returns, for the "more results" state. */
  many: { city: "Manyford", state: "KS", count: 101 },
} as const;

/**
 * A merchant with NO location, in the agent's book, for the edit-form specs.
 *
 * Nothing in the app can create one any more — merchants_location_guard
 * refuses a location-less INSERT from every role, the service role included —
 * yet every hosted project is full of them, because they predate the columns.
 * So this fixture does what history did: it writes the row underneath the
 * trigger, as the database superuser over `docker exec psql`, with
 * `session_replication_role = replica` (which skips user triggers) for one
 * transaction. LOCAL STACK ONLY: localStackConfig() has already refused a
 * non-local host by the time this runs, and the container name is the local
 * stack's. Converges by MID, and puts the row back to bare every run.
 */
export const LEGACY_MERCHANT = {
  mid: "E2E-LEGACY-NOLOC",
  dba: "E2E Legacy No Location",
} as const;

function ensureLegacyMerchant(agentId: string): void {
  localStackConfig(); // the non-local guard, before touching anything
  const projectId = /^project_id\s*=\s*"([^"]+)"/m.exec(
    fs.readFileSync("supabase/config.toml", "utf8"),
  )?.[1];
  if (!projectId) throw new Error("no project_id in supabase/config.toml");
  const sql = `
    begin;
    set local session_replication_role = replica;
    insert into public.merchants (agent_id, mid, dba, legal_business_name, status)
    values ('${agentId}', '${LEGACY_MERCHANT.mid}', '${LEGACY_MERCHANT.dba}',
            '${LEGACY_MERCHANT.dba} LLC', 'active')
    on conflict (mid) do update
      set agent_id = excluded.agent_id, dba = excluded.dba, status = 'active',
          processor = null, street = null, city = null, state = null, zip = null;
    commit;
  `;
  execSync(
    `docker exec -i supabase_db_${projectId} psql -U postgres -v ON_ERROR_STOP=1 -q`,
    { input: sql, stdio: ["pipe", "ignore", "inherit"] },
  );
}

async function ensureCityAccounts(
  db: SupabaseClient,
  ids: Record<PersonaKey, string>,
): Promise<void> {
  const c = CITY_FIXTURE;
  const { error } = await db.from("merchants").upsert(
    [
      { agent_id: ids.agent, mid: c.own.mid, dba: c.own.dba, legal_business_name: c.own.legal,
        status: "active", city: c.city, state: c.state, street: null, zip: null },
      { agent_id: ids.agent2, mid: c.other.mid, dba: c.other.dba, legal_business_name: c.other.legal,
        status: "active", city: c.city, state: c.state, street: c.other.street, zip: c.other.zip },
      { agent_id: ids.agent2, mid: c.closed.mid, dba: c.closed.dba, legal_business_name: c.closed.legal,
        status: "inactive", city: c.city, state: c.state, street: null, zip: null },
    ],
    { onConflict: "mid" },
  );
  if (error) throw new Error(`city accounts: ${error.message}`);

  const many = Array.from({ length: c.many.count }, (_, i) => {
    const n = String(i + 1).padStart(3, "0");
    return {
      agent_id: ids.agent2, mid: `E2E-MANY-${n}`, dba: `E2E Manyford Shop ${n}`,
      status: "active", city: c.many.city, state: c.many.state,
    };
  });
  const { error: manyError } = await db
    .from("merchants")
    .upsert(many, { onConflict: "mid" });
  if (manyError) throw new Error(`many city accounts: ${manyError.message}`);
}

/**
 * The store's catalog: two devices of different brands, two add-ons of which
 * only one fits the first device, and an archived device.
 *
 * Converges by sku rather than truncating, like ensureQuote's products: the
 * catalog is referenced by quote_line_items.product_id, and a truncate would
 * cascade every historical proposal line away — including the ones other
 * specs assert on.
 *
 * COMPATIBILITY IS REWRITTEN each run, which the products are not. The links
 * are the thing a spec asserts a negative about ("the sleeve is not offered
 * under the terminal"), so a stale row from an earlier shape of this fixture
 * would make that assertion pass or fail on history. Deleting by addon id is
 * enough: product_compatibility allows DELETE for exactly this kind of
 * current-state correction, and the two add-ons here own no other links.
 */
async function ensureStoreCatalog(db: SupabaseClient): Promise<StoreFixture> {
  // products.brand is a foreign key to brands(name), so both brands must
  // exist before a product can name them. Upserted on the name, which is the
  // FK target and the unique column.
  const { error: brandError } = await db
    .from("brands")
    .upsert(
      [{ name: STORE_FIXTURE.brand }, { name: STORE_FIXTURE.otherBrand }],
      { onConflict: "name", ignoreDuplicates: true },
    );
  if (brandError) throw new Error(`store brands: ${brandError.message}`);

  const upsert = async (spec: {
    sku: string;
    name: string;
    price: number;
    brand: string | null;
    category: string;
    kind: "device" | "addon";
    billing: "one_time" | "monthly";
    archived: boolean;
  }): Promise<number> => {
    const row = {
      name: spec.name,
      sku: spec.sku,
      category: spec.category,
      brand: spec.brand,
      kind: spec.kind,
      billing: spec.billing,
      list_price: spec.price,
      // Re-asserted both ways on every run, so a spec that archived something
      // by hand (or a half-finished revert experiment) does not leak into the
      // next run as a product that silently is not in the store.
      archived_at: spec.archived ? new Date().toISOString() : null,
    };

    const { data: existing } = await db
      .from("products")
      .select("id")
      .eq("sku", spec.sku)
      .maybeSingle();

    if (existing) {
      const { error } = await db
        .from("products")
        .update(row)
        .eq("id", existing.id as number);
      if (error) throw new Error(`store product ${spec.sku}: ${error.message}`);
      return existing.id as number;
    }

    const { data, error } = await db
      .from("products")
      .insert(row)
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(`store product ${spec.sku}: ${error?.message ?? "no row"}`);
    }
    return data.id as number;
  };

  const deviceId = await upsert({
    ...STORE_FIXTURE.device,
    brand: STORE_FIXTURE.brand,
    category: STORE_FIXTURE.deviceType,
    kind: "device",
    billing: "one_time",
    archived: false,
  });

  const otherDeviceId = await upsert({
    ...STORE_FIXTURE.otherDevice,
    brand: STORE_FIXTURE.otherBrand,
    category: STORE_FIXTURE.otherDeviceType,
    kind: "device",
    billing: "one_time",
    archived: false,
  });

  const fittingAddonId = await upsert({
    ...STORE_FIXTURE.fittingAddon,
    brand: STORE_FIXTURE.brand,
    category: STORE_FIXTURE.deviceType,
    kind: "addon",
    // MONTHLY, so this add-on is both the compatibility assertion and the
    // recurring half of the two totals.
    billing: "monthly",
    archived: false,
  });

  const nonFittingAddonId = await upsert({
    ...STORE_FIXTURE.nonFittingAddon,
    brand: STORE_FIXTURE.otherBrand,
    category: STORE_FIXTURE.otherDeviceType,
    kind: "addon",
    billing: "one_time",
    archived: false,
  });

  const archivedDeviceId = await upsert({
    ...STORE_FIXTURE.archivedDevice,
    brand: STORE_FIXTURE.brand,
    category: STORE_FIXTURE.deviceType,
    kind: "device",
    billing: "one_time",
    archived: true,
  });

  // Rewritten, not topped up — see the header.
  await db
    .from("product_compatibility")
    .delete()
    .in("addon_product_id", [fittingAddonId, nonFittingAddonId]);

  const { error } = await db.from("product_compatibility").insert([
    { addon_product_id: fittingAddonId, device_product_id: deviceId },
    // The sleeve fits the OTHER device only. That asymmetry is what makes "a
    // non-fitting add-on is not offered" a real assertion rather than a
    // statement about an empty table.
    { addon_product_id: nonFittingAddonId, device_product_id: otherDeviceId },
  ]);
  if (error) throw new Error(`store compatibility: ${error.message}`);

  return {
    deviceId,
    otherDeviceId,
    fittingAddonId,
    nonFittingAddonId,
    archivedDeviceId,
  };
}

/**
 * One saved proposal on the agent's MERCHANT — a device with its add-on.
 *
 * Exists so a merchant-linked proposal's print sheet has something real to
 * render without a spec having to build one first. Written through
 * `create_quote_version()` rather than by inserting the rows, for the reason
 * ensureQuote does it that way: the RPC assigns the version, takes the price
 * snapshot and writes sort_order from the array's order — and that order IS
 * the device/add-on grouping the printed sheet reads back, so a hand-inserted
 * fixture would be testing a shape the app never produces.
 *
 * Deleted and rewritten each run, matched on merchant_id + title: the lines
 * snapshot a price, and a row surviving from an earlier version of this
 * fixture would carry figures the spec no longer expects.
 */
async function ensureMerchantProposal(
  db: SupabaseClient,
  agentId: string,
  merchantId: number,
  store: StoreFixture,
): Promise<MerchantProposalFixture> {
  await db
    .from("quotes")
    .delete()
    .eq("merchant_id", merchantId)
    .eq("title", STORE_FIXTURE.merchantProposalTitle);

  const { data: quoteId, error } = await db.rpc("create_quote_version", {
    // Linked to the merchant, so the trigger copies its name and
    // customer_name_input is ignored.
    lead_id_input: null,
    merchant_id_input: merchantId,
    customer_name_input: null,
    agent_id_input: agentId,
    quote_group_id_input: null,
    status_input: "sent",
    title_input: STORE_FIXTURE.merchantProposalTitle,
    notes_input: null,
    line_items_input: [
      { product_id: store.deviceId, quantity: 1 },
      { product_id: store.fittingAddonId, quantity: 2 },
    ],
  });
  if (error || typeof quoteId !== "number") {
    throw new Error(`merchant proposal: ${error?.message ?? "no id"}`);
  }

  const { data: row, error: groupError } = await db
    .from("quotes")
    .select("quote_group_id")
    .eq("id", quoteId)
    .single();
  if (groupError || !row) {
    throw new Error(`merchant proposal group: ${groupError?.message ?? "no row"}`);
  }

  return {
    merchantId,
    groupId: row.quote_group_id as string,
    quoteId,
  };
}

/**
 * One reporting line, for the dashboard's manager filter.
 *
 * `agent2` plays the manager: `agent` reports to them, and they report to
 * nobody. That is the one-hop shape set_manager() enforces, written directly
 * here because this runs as the service role and profiles has no update policy
 * at all — the same reason every other field in this file is set this way.
 *
 * Re-asserted every run rather than set once. manager_id is `on delete set
 * null`, and it is the one profiles column another persona's teardown can clear
 * without touching this row: a seeded reporting line can vanish with nothing
 * reporting that it happened, which is exactly the failure the four teardown
 * lists' manager_id entries exist to make visible.
 *
 * NOTE what this does NOT do. It grants nothing. No policy reads manager_id, so
 * `agent2` sees no more of `agent`'s book than before. The line exists only so
 * an ADMIN has a manager to filter their own already-complete view by.
 */
async function ensureReportingLine(
  db: SupabaseClient,
  ids: Record<PersonaKey, string>,
): Promise<void> {
  const { error: clearError } = await db
    .from("profiles")
    .update({ manager_id: null })
    .in("id", [ids.admin, ids.agent2, ids.logout]);
  if (clearError) throw new Error(`clear manager: ${clearError.message}`);

  const { error } = await db
    .from("profiles")
    .update({ manager_id: ids.agent2 })
    .eq("id", ids.agent);
  if (error) throw new Error(`reporting line: ${error.message}`);
}

/**
 * The agent's four tasks and the admin's one, with the agent's lead reset to
 * carrying no follow-up date.
 *
 * Deleted and rewritten every run rather than topped up, like the quote: the
 * due dates are offsets from today, so a row left behind from yesterday is a
 * task whose date has quietly moved relative to the window the specs assert on.
 * Matched by title, which is why every title here carries the E2E prefix.
 *
 * The next_followup_date reset is the load-bearing line. The affordance spec
 * CLICKS a button that sets that column, so without this the second run of the
 * suite would start with the lead already reconciled and the button already
 * gone — the spec would fail, correctly, for a reason that has nothing to do
 * with the app. ensureQuote's lead update cannot carry it: the two want the
 * lead in different states, and keeping the reset beside the tasks keeps the
 * reason beside the thing it is about.
 */
async function ensureTasks(
  db: SupabaseClient,
  ids: Record<PersonaKey, string>,
  docOwners: Record<Exclude<PersonaKey, "logout" | "agent3">, DocOwnerIds>,
): Promise<TaskFixture> {
  const quietLeadId = await ensureQuietLead(db, ids.agent);

  const titles = Object.values(TASK_FIXTURE).map((task) => task.title);
  const { error: clearError } = await db
    .from("tasks")
    .delete()
    .in("title", titles);
  if (clearError) throw new Error(`clear tasks: ${clearError.message}`);

  const onAgentLead = {
    agent_id: ids.agent,
    owner_type: "lead",
    owner_id: docOwners.agent.lead,
  };

  const { error } = await db.from("tasks").insert([
    {
      ...onAgentLead,
      title: TASK_FIXTURE.overdue.title,
      due_date: taskDueDate(TASK_FIXTURE.overdue.dueOffset),
      completed: false,
    },
    {
      ...onAgentLead,
      title: TASK_FIXTURE.upcoming.title,
      due_date: taskDueDate(TASK_FIXTURE.upcoming.dueOffset),
      completed: false,
    },
    {
      ...onAgentLead,
      title: TASK_FIXTURE.done.title,
      due_date: taskDueDate(TASK_FIXTURE.done.dueOffset),
      completed: true,
    },
    // On the MERCHANT, not the lead: a task outside the window should be absent
    // from the digest wherever it hangs, and putting it on another owner type
    // also means the digest's owner resolution is exercised by more than one.
    {
      agent_id: ids.agent,
      owner_type: "merchant",
      owner_id: docOwners.agent.merchant,
      title: TASK_FIXTURE.distant.title,
      due_date: taskDueDate(TASK_FIXTURE.distant.dueOffset),
      completed: false,
    },
    {
      agent_id: ids.admin,
      owner_type: "lead",
      owner_id: docOwners.admin.lead,
      title: TASK_FIXTURE.adminOwn.title,
      due_date: taskDueDate(TASK_FIXTURE.adminOwn.dueOffset),
      completed: false,
    },
  ]);
  if (error) throw new Error(`task seed: ${error.message}`);

  const { error: leadError } = await db
    .from("leads")
    .update({ next_followup_date: null })
    .eq("id", docOwners.agent.lead);
  if (leadError) throw new Error(`lead follow-up reset: ${leadError.message}`);

  return {
    leadId: docOwners.agent.lead,
    merchantId: docOwners.agent.merchant,
    quietLeadId,
    earliestOpenDue: taskDueDate(TASK_FIXTURE.overdue.dueOffset),
    upcomingDue: taskDueDate(TASK_FIXTURE.upcoming.dueOffset),
  };
}

/** The agent's second lead: no tasks, ever. Created once, then reused. */
async function ensureQuietLead(
  db: SupabaseClient,
  agentId: string,
): Promise<number> {
  const dba = "E2E-QUIET-agent";

  const { data: existing } = await db
    .from("leads")
    .select("id")
    .eq("agent_id", agentId)
    .eq("dba", dba)
    .maybeSingle();
  if (existing) return existing.id as number;

  const { data, error } = await db
    .from("leads")
    .insert({
      agent_id: agentId,
      dba,
      merchant_legal_name: "E2E Quiet Lead LLC",
      // 'new' for the reason ensureDocOwners gives: leads_status_vocabulary
      // retired 'open', and that only bites on a freshly reset database.
      status: "new",
      lead_source: "E2E",
    })
    .select("id")
    .single();
  if (error || !data) {
    throw new Error(`quiet lead: ${error?.message ?? "no row"}`);
  }
  return data.id as number;
}

/**
 * The timeline lead: one row from every source, and a knowable audit trail.
 *
 * Children are DELETED AND REWRITTEN each run rather than topped up, like
 * ensureTasks and ensureQuote. The reason is sharper here than for either of
 * them: the spec counts entries per source, so a row surviving from a previous
 * run turns "one note" into "one note per run anybody has ever done".
 *
 * ## The audit rows, which are the point of the whole fixture
 *
 * `log_cross_agent_change()` writes to `audit_log` only when `auth.uid()` is
 * not the row's `agent_id`. So:
 *
 *   * a rep editing their own lead leaves NO trail — which is why the five
 *     service-role inserts below cannot be the source of the audit rows this
 *     spec is about. They DO each write one (service role has no `auth.uid()`,
 *     so `actor_id` lands null), which is exactly why the trail is cleared
 *     after them and before the admin acts;
 *   * an admin editing a rep's lead leaves one row, attributed to the admin.
 *
 * That second case is seeded by signing in as the admin persona and making two
 * real writes — one on the lead, one on its quote's `status`. Going through a
 * genuine JWT rather than inserting into `audit_log` directly matters: an
 * inserted row would prove only that the page can render a row, while this
 * proves the whole chain the admin's view depends on. `audit_log` has no
 * INSERT policy in any case, so a client could not fabricate one.
 *
 * Two tables rather than one because the feed resolves audit rows on the
 * (table_name, row_id) PAIR, and a fixture with only `leads` rows would pass
 * identically against a version that matched on `row_id` alone.
 */
async function ensureTimelineLead(
  db: SupabaseClient,
  ids: Record<PersonaKey, string>,
  materialId: number,
): Promise<TimelineFixture> {
  const leadId = await ensureTimelineLeadRow(db, ids.agent);

  const onLead = {
    agent_id: ids.agent,
    owner_type: "lead" as const,
    owner_id: leadId,
  };

  // Notes are append-only to `authenticated` (no UPDATE policy, and since
  // 20260812143407 no UPDATE grant either), so a fixture can only converge by
  // deleting and rewriting — as the service role, which bypasses both.
  await db.from("notes").delete().eq("owner_type", "lead").eq("owner_id", leadId);
  const { error: noteError } = await db
    .from("notes")
    .insert({ ...onLead, body: TIMELINE_FIXTURE.noteBody });
  if (noteError) throw new Error(`timeline note: ${noteError.message}`);

  await db.from("tasks").delete().eq("owner_type", "lead").eq("owner_id", leadId);
  const { error: taskError } = await db.from("tasks").insert({
    ...onLead,
    title: TIMELINE_FIXTURE.taskTitle,
    // Dated, so the entry's detail carries a due date and the "a task is
    // placed at its CREATION, not its due date" claim has something to be
    // about. Far enough out that it never lands in the dashboard digest's
    // 7-day window and starts affecting followups.spec.ts.
    due_date: taskDueDate(120),
    completed: false,
  });
  if (taskError) throw new Error(`timeline task: ${taskError.message}`);

  // No document: documents stopped being a timeline source on 13 Oct 2026,
  // when the per-record documents path was closed (20261013121000). Earlier
  // runs left a legacy row and object on this lead; they are removed here so
  // the fixture converges on the state a fresh stack has.
  const legacyKey = `${ids.agent}/lead/${leadId}/e2e-timeline-doc`;
  await db.from("documents").delete().eq("file_key", legacyKey);
  await db.storage.from("documents").remove([legacyKey]);

  // One marketing event, on THIS lead. marketing.spec.ts clears events on the
  // agent's main lead, which is half of why this fixture has a lead of its own.
  await db.from("marketing_material_events").delete().eq("lead_id", leadId);
  const { error: eventError } = await db
    .from("marketing_material_events")
    .insert({
      material_id: materialId,
      lead_id: leadId,
      agent_id: ids.agent,
      event_type: "viewed",
    });
  if (eventError) throw new Error(`timeline event: ${eventError.message}`);

  // One quote version. Built from the catalog product ensureQuote guarantees,
  // which is why this helper runs after it.
  const { data: product, error: productError } = await db
    .from("products")
    .select("id")
    .eq("sku", QUOTE_FIXTURE.products[0].sku)
    .single();
  if (productError || !product) {
    throw new Error(`timeline product: ${productError?.message ?? "no row"}`);
  }

  await db
    .from("quotes")
    .delete()
    .eq("lead_id", leadId)
    .eq("title", TIMELINE_FIXTURE.quoteTitle);

  const { data: quoteId, error: quoteError } = await db.rpc(
    "create_quote_version",
    {
      lead_id_input: leadId,
      // Explicit null, because neither owner argument has a default: the
      // signature makes a caller say which record a proposal is about rather
      // than letting them pass neither and get a constraint violation.
      merchant_id_input: null,
      // Linked, so the trigger copies the lead's name over this.
      customer_name_input: null,
      agent_id_input: ids.agent,
      quote_group_id_input: null,
      status_input: "sent",
      title_input: TIMELINE_FIXTURE.quoteTitle,
      notes_input: null,
      line_items_input: [{ product_id: product.id as number, quantity: 1 }],
    },
  );
  if (quoteError || typeof quoteId !== "number") {
    throw new Error(`timeline quote: ${quoteError?.message ?? "no id"}`);
  }

  const { data: quoteRow, error: groupError } = await db
    .from("quotes")
    .select("quote_group_id")
    .eq("id", quoteId)
    .single();
  if (groupError || !quoteRow) {
    throw new Error(`timeline quote group: ${groupError?.message ?? "no row"}`);
  }

  // Everything above ran as the service role, so each insert left a
  // `cross_agent_insert` row with a null actor. Cleared here — AFTER the
  // writes, which is the ordering the whole fixture depends on — so the only
  // audit rows left are the two the admin is about to make.
  await clearTimelineAudit(db, leadId, quoteId);
  await stampAdminTimelineEdits(leadId, quoteId);

  return {
    leadId,
    quoteId,
    quoteGroupId: quoteRow.quote_group_id as string,
  };
}

/** The timeline lead itself. Created once, then reused — like the quiet lead. */
async function ensureTimelineLeadRow(
  db: SupabaseClient,
  agentId: string,
): Promise<number> {
  const { data: existing } = await db
    .from("leads")
    .select("id")
    .eq("agent_id", agentId)
    .eq("dba", TIMELINE_FIXTURE.dba)
    .maybeSingle();
  if (existing) return existing.id as number;

  const { data, error } = await db
    .from("leads")
    .insert({
      agent_id: agentId,
      dba: TIMELINE_FIXTURE.dba,
      merchant_legal_name: "E2E Timeline Lead LLC",
      // 'new' for the reason ensureDocOwners gives: leads_status_vocabulary
      // retired 'open', and that only bites on a freshly reset database.
      status: "new",
      lead_source: "E2E",
    })
    .select("id")
    .single();
  if (error || !data) {
    throw new Error(`timeline lead: ${error?.message ?? "no row"}`);
  }
  return data.id as number;
}

/**
 * Wipes the lead's and its quote's audit rows.
 *
 * Service role, because `audit_log` grants `authenticated` SELECT only — there
 * is no client delete path and there should not be. Scoped to the (table_name,
 * row_id) pairs this fixture owns rather than by actor: a blanket wipe would
 * take out rows other specs' admins had written, and `row_id` is text so the
 * table has to be named alongside it.
 */
async function clearTimelineAudit(
  db: SupabaseClient,
  leadId: number,
  quoteId: number,
): Promise<void> {
  await db
    .from("audit_log")
    .delete()
    .eq("table_name", "leads")
    .eq("row_id", String(leadId));
  await db
    .from("audit_log")
    .delete()
    .eq("table_name", "quotes")
    .eq("row_id", String(quoteId));
}

/**
 * Two admin writes on the agent's lead, as the admin, through a real JWT.
 *
 * This is the only place the seed acts as somebody rather than as the service
 * role, and it has to: `log_cross_agent_change()` reads `auth.uid()`, so a
 * service-role write produces a row with `actor_id` null and no name to render.
 * The claim the spec makes — an admin sees an attributed trail of what was done
 * to a rep's record — cannot be fixtured any other way.
 *
 * `persistSession: false` and NO signOut. supabase-js's `signOut()` defaults to
 * `scope: "global"`, which would revoke the admin's refresh tokens on every
 * device — including the session auth.setup.ts stored for every admin spec in
 * the suite. That is the trap PERSONAS.logout exists for, and here it would
 * fire in the seed, so every file would carry it.
 */
async function stampAdminTimelineEdits(
  leadId: number,
  quoteId: number,
): Promise<void> {
  const { apiUrl, publishableKey } = publicStackConfig();
  const asAdmin = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { error: signInError } = await asAdmin.auth.signInWithPassword({
    email: PERSONAS.admin.email,
    password: E2E_PASSWORD,
  });
  if (signInError) throw new Error(`timeline admin sign-in: ${signInError.message}`);

  // The lead: an ordinary UPDATE an admin is allowed by `update own or admin`,
  // on a free-text column nothing else asserts on.
  const { error: leadError } = await asAdmin
    .from("leads")
    .update({ lead_source: TIMELINE_FIXTURE.adminLeadSource })
    .eq("id", leadId);
  if (leadError) throw new Error(`timeline admin lead edit: ${leadError.message}`);

  // The quote: `status` is the ONLY column `authenticated` may update on
  // quotes, and the privilege is column-level — an attempt on `title` would
  // fail with `permission denied for column` before RLS was consulted. So this
  // is both a realistic admin action and the only one available.
  const { error: quoteError } = await asAdmin
    .from("quotes")
    .update({ status: TIMELINE_FIXTURE.adminQuoteStatus })
    .eq("id", quoteId);
  if (quoteError) {
    throw new Error(`timeline admin quote edit: ${quoteError.message}`);
  }
}

/**
 * One lead's stored next_followup_date, straight from the column.
 *
 * The follow-up affordance's claim is that a click WRITES that column — the
 * rendered page afterwards is a consequence, and a component that re-rendered
 * its own optimistic state without saving anything would look identical. Read
 * as the service role for the reason the other helpers here are: a spec holds
 * no key and should not grow one.
 */
export async function leadFollowupDate(
  leadId: number,
): Promise<string | null> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("leads")
    .select("next_followup_date")
    .eq("id", leadId)
    .single();
  if (error) throw new Error(`lead follow-up read: ${error.message}`);
  return (data?.next_followup_date as string | null) ?? null;
}

/**
 * The agent's quote, in two versions, with the catalog repriced underneath it.
 *
 * Written through create_quote_version() rather than by inserting the rows
 * directly, so the fixture takes its snapshot the same way the app does — off
 * the catalog, inside the transaction — and the version numbers come from
 * quotes_enforce_version() rather than from this file's idea of them. A
 * hand-built fixture here could hold a price the RPC would never have written,
 * which is the one thing the specs below are checking.
 *
 * Deleted and rewritten every run rather than reused, like the payout rows:
 * quotes are append-only, so a "top up if missing" version would add a third
 * version on the second run and a fourth on the third, and the specs assert
 * "version 1 of 2". quote_line_items.quote_id is ON DELETE CASCADE, so the
 * lines go with them.
 *
 * ## The reprice at the end is the load-bearing part
 *
 * Products are created at QUOTE_FIXTURE price, the two versions are saved
 * against them, and only THEN are the products repriced. So every figure on
 * the printed quote is a price the catalog no longer holds. A print page that
 * read `products` live would render a perfectly plausible document with the
 * wrong numbers on it, and no policy, type or constraint would object — the
 * gap between these two prices is the only thing that can see it.
 */
async function ensureQuote(
  db: SupabaseClient,
  agentId: string,
  leadId: number,
): Promise<QuoteFixture> {
  // The lead carries no contact details from ensureDocOwners, and that helper
  // short-circuits on an existing row — so setting them there would only ever
  // reach a freshly reset database. Re-asserted here instead, which converges
  // whether the lead was created a moment ago or a month ago.
  const { error: leadError } = await db
    .from("leads")
    .update(QUOTE_LEAD_CONTACT)
    .eq("id", leadId);
  if (leadError) throw new Error(`quote lead contact: ${leadError.message}`);

  // Products first, at the price the quote will snapshot.
  const idBySku = new Map<string, number>();
  for (const product of QUOTE_FIXTURE.products) {
    const { data: existing } = await db
      .from("products")
      .select("id")
      .eq("sku", product.sku)
      .maybeSingle();

    let productId = existing?.id as number | undefined;
    if (productId === undefined) {
      const { data, error } = await db
        .from("products")
        .insert({
          name: product.name,
          sku: product.sku,
          category: "E2E hardware",
          list_price: product.price,
        })
        .select("id")
        .single();
      if (error || !data) {
        throw new Error(`product ${product.sku}: ${error?.message ?? "no row"}`);
      }
      productId = data.id as number;
    } else {
      // Back to the pre-quote price before the RPC reads it, so a second run
      // snapshots the same figures as the first rather than the bumped ones.
      const { error } = await db
        .from("products")
        .update({
          name: product.name,
          list_price: product.price,
          archived_at: null,
        })
        .eq("id", productId);
      if (error) throw new Error(`product ${product.sku}: ${error.message}`);
    }
    idBySku.set(product.sku, productId);
  }

  await db
    .from("quotes")
    .delete()
    .eq("lead_id", leadId)
    .eq("title", QUOTE_FIXTURE.title);

  const saveVersion = async (
    lines: readonly { sku: string; quantity: number }[],
    groupId: string | null,
  ): Promise<{ id: number; groupId: string }> => {
    const { data, error } = await db.rpc("create_quote_version", {
      lead_id_input: leadId,
      merchant_id_input: null,
      customer_name_input: null,
      agent_id_input: agentId,
      quote_group_id_input: groupId,
      status_input: "sent",
      title_input: QUOTE_FIXTURE.title,
      notes_input: QUOTE_FIXTURE.notes,
      line_items_input: lines.map((line) => ({
        product_id: idBySku.get(line.sku),
        quantity: line.quantity,
      })),
    });
    if (error || typeof data !== "number") {
      throw new Error(`quote version: ${error?.message ?? "no id"}`);
    }

    const { data: row, error: readError } = await db
      .from("quotes")
      .select("quote_group_id")
      .eq("id", data)
      .single();
    if (readError || !row) {
      throw new Error(`quote group id: ${readError?.message ?? "no row"}`);
    }
    return { id: data, groupId: row.quote_group_id as string };
  };

  // v1 creates the group (null group id takes the column default); v2 passes
  // the id back, and the trigger assigns version 2.
  const first = await saveVersion(QUOTE_FIXTURE.v1, null);
  const current = await saveVersion(QUOTE_FIXTURE.v2, first.groupId);

  // And now the catalog moves on, after both snapshots are taken.
  for (const product of QUOTE_FIXTURE.products) {
    const { error } = await db
      .from("products")
      .update({ list_price: product.repricedTo })
      .eq("id", idBySku.get(product.sku) as number);
    if (error) throw new Error(`reprice ${product.sku}: ${error.message}`);
  }

  return {
    leadId,
    groupId: first.groupId,
    firstId: first.id,
    currentId: current.id,
  };
}

/**
 * One published material with real bytes behind it.
 *
 * Seeded as the ADMIN, because marketing_materials has no agent_id and only an
 * admin may write it — but what the specs exercise is the REP reading it, which
 * is the asymmetry the whole feature turns on.
 *
 * The row is written before the object for the same reason
 * marketing-material-file-url does it that way: the storage key is
 * {material_id}/{file_name}, so the id has to exist before the key can be built.
 * file_key is therefore set in a second statement — the CHECK constraint would
 * reject any placeholder, which is why that column is nullable at all.
 *
 * Idempotent by title, so a second run reuses the row rather than filling the
 * library with duplicates. The object is re-uploaded with upsert either way: a
 * row whose bytes went missing (a `db reset` drops the bucket, not the table)
 * would otherwise leave every View and Download 404ing with the row still
 * looking healthy.
 */
async function ensureMarketingMaterial(
  db: SupabaseClient,
  adminId: string,
): Promise<number> {
  const title = "E2E rate card";

  const { data: existing } = await db
    .from("marketing_materials")
    .select("id")
    .eq("title", title)
    .maybeSingle();

  let materialId = existing?.id as number | undefined;

  if (materialId === undefined) {
    const { data, error } = await db
      .from("marketing_materials")
      .insert({
        category: "E2E rate cards",
        title,
        file_name: "e2e-rate-card.txt",
        mime_type: "text/plain",
        uploaded_by: adminId,
      })
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(`marketing material: ${error?.message ?? "no row"}`);
    }
    materialId = data.id as number;
  }

  const fileKey = `${materialId}/e2e-rate-card.txt`;
  const { error: uploadError } = await db.storage
    .from("marketing")
    .upload(fileKey, new Blob([MARKETING_MATERIAL_BODY]), {
      contentType: "text/plain",
      upsert: true,
    });
  if (uploadError) {
    throw new Error(`marketing material object: ${uploadError.message}`);
  }

  const { error: keyError } = await db
    .from("marketing_materials")
    .update({ file_key: fileKey, archived_at: null })
    .eq("id", materialId);
  if (keyError) {
    throw new Error(`marketing material key: ${keyError.message}`);
  }

  return materialId;
}

/** The bytes behind the seeded material, so a spec can assert the round trip. */
export const MARKETING_MATERIAL_BODY = "E2E RATE CARD — interchange plus 0.35%";

/**
 * Clears one lead's engagement history.
 *
 * Needed because marketing_material_events is append-only BY DESIGN — no UPDATE
 * or DELETE grant for `authenticated` — so a spec cannot undo its own writes,
 * and a spec that asserts an empty history is otherwise at the mercy of
 * whichever test ran before it. Service role, which bypasses both RLS and the
 * missing grants.
 *
 * Per-lead rather than a blanket wipe: the file-level seed already clears the
 * personas' events once, and a helper that emptied the whole table would let a
 * spec quietly depend on being the only thing running.
 */
export async function clearMarketingEvents(leadId: number): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await db.from("marketing_material_events").delete().eq("lead_id", leadId);
}

/**
 * Removes the proposals a store spec SAVED, by title.
 *
 * Service role, because `quotes` has no DELETE policy and no DELETE grant at
 * either layer — a proposal is evidence of what a merchant was offered, so
 * nothing in the app can remove one. Same reason clearMarketingEvents runs as
 * the service role.
 *
 * Needed because the store specs assert on what the panel LISTS after a save,
 * and the panel lists every proposal on the record. Without this the second
 * run would see the first run's rows and a count or an nth-match would be
 * reading history. Scoped by title rather than wiping the record's quotes:
 * the merchant already carries the seed's own proposal, and the agent's lead
 * carries the print spec's two-version fixture.
 *
 * quote_line_items needs no clause of its own — quote_id is ON DELETE CASCADE,
 * so the lines go with the quote. That is the contrast the schema doc draws
 * with the marketing pair, where the child had to be cleared first.
 */
export async function clearProposalsTitled(title: string): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db.from("quotes").delete().eq("title", title);
  if (error) throw new Error(`clear proposals: ${error.message}`);
}

/**
 * Removes a brand a spec created, with its products and their links.
 *
 * Service role, because no client can: products has no DELETE grant (a quote
 * line may name one). Safe here only because a spec's own brand has never been
 * put on a quote — this deletes products outright, which production never
 * does. Links first (they reference products), then products (they reference
 * the brand through products_brand_fkey), then the brand.
 *
 * Run BEFORE a spec as well as after: a run that died halfway leaves the brand
 * behind, and the next run's "Add brand" would then hit the name's unique
 * index and fail for a reason unrelated to the code under test.
 */
export async function clearCatalogBrand(name: string): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: products, error: readError } = await db
    .from("products")
    .select("id")
    .eq("brand", name);
  if (readError) throw new Error(`clear brand read: ${readError.message}`);
  const ids = (products ?? []).map((p) => p.id as number);
  if (ids.length > 0) {
    for (const column of ["addon_product_id", "device_product_id"]) {
      const { error } = await db
        .from("product_compatibility")
        .delete()
        .in(column, ids);
      if (error) throw new Error(`clear brand links: ${error.message}`);
    }
    const { error } = await db.from("products").delete().in("id", ids);
    if (error) throw new Error(`clear brand products: ${error.message}`);
  }
  const { error } = await db.from("brands").delete().eq("name", name);
  if (error) throw new Error(`clear brand: ${error.message}`);
}

/** A brand's id by name, so a spec can address a brand page that exists. */
export async function brandIdByName(name: string): Promise<number> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("brands")
    .select("id")
    .eq("name", name)
    .single();
  if (error || !data) throw new Error(`brand ${name}: ${error?.message}`);
  return data.id as number;
}

/**
 * A brand's products and links straight from the tables, for asserting what
 * the admin page WROTE rather than what it rendered.
 */
export async function catalogRows(brand: string): Promise<{
  products: {
    id: number;
    name: string;
    kind: string;
    list_price: string | null;
    archived_at: string | null;
    specs: Record<string, unknown>;
  }[];
  links: { addon_product_id: number; device_product_id: number }[];
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: products, error } = await db
    .from("products")
    .select("id, name, kind, list_price, archived_at, specs")
    .eq("brand", brand)
    .order("name");
  if (error) throw new Error(`catalog rows: ${error.message}`);
  const ids = (products ?? []).map((p) => p.id as number);
  const { data: links, error: linkError } = await db
    .from("product_compatibility")
    .select("addon_product_id, device_product_id")
    .in("addon_product_id", ids.length > 0 ? ids : [-1]);
  if (linkError) throw new Error(`catalog links: ${linkError.message}`);
  return {
    products: (products ?? []) as Awaited<
      ReturnType<typeof catalogRows>
    >["products"],
    links: links ?? [],
  };
}

/**
 * Removes every proposal for a customer name, for specs that create their own.
 *
 * By customer_name rather than title because the proposals specs make
 * UNLINKED proposals, whose customer name is the thing they type. Service
 * role, because there is no client DELETE on quotes; lines go with the quote
 * (quote_id is ON DELETE CASCADE). Run before a spec as well as after, so a
 * run that died halfway cannot leave a row the next run's assertions trip on.
 */
export async function clearProposalsForCustomer(name: string): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db.from("quotes").delete().eq("customer_name", name);
  if (error) throw new Error(`clear proposals: ${error.message}`);
}

/**
 * An UNLINKED proposal for one persona, written as service role through the
 * RPC (so it takes the snapshot and version path a real one does). Returns its
 * group id.
 */
export async function seedStandaloneProposal(
  agentId: string,
  customerName: string,
): Promise<string> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: device, error: deviceError } = await db
    .from("products")
    .select("id")
    .eq("sku", STORE_FIXTURE.device.sku)
    .single();
  if (deviceError || !device) {
    throw new Error(`standalone proposal device: ${deviceError?.message}`);
  }
  const { data: quoteId, error } = await db.rpc("create_quote_version", {
    lead_id_input: null,
    merchant_id_input: null,
    customer_name_input: customerName,
    agent_id_input: agentId,
    quote_group_id_input: null,
    status_input: "draft",
    title_input: null,
    notes_input: null,
    line_items_input: [{ product_id: device.id as number, quantity: 1 }],
  });
  if (error || typeof quoteId !== "number") {
    throw new Error(`standalone proposal: ${error?.message ?? "no id"}`);
  }
  const { data: row, error: rowError } = await db
    .from("quotes")
    .select("quote_group_id")
    .eq("id", quoteId)
    .single();
  if (rowError || !row) throw new Error(`standalone group: ${rowError?.message}`);
  return row.quote_group_id as string;
}

/** Every version of every proposal for a customer name, oldest first. */
export async function proposalRows(customerName: string): Promise<
  {
    id: number;
    quote_group_id: string;
    version: number;
    lead_id: number | null;
    merchant_id: number | null;
    agent_id: string;
    customer_name: string;
  }[]
> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("quotes")
    .select("id, quote_group_id, version, lead_id, merchant_id, agent_id, customer_name")
    .eq("customer_name", customerName)
    .order("id", { ascending: true });
  if (error) throw new Error(`proposal rows: ${error.message}`);
  return (data ?? []) as Awaited<ReturnType<typeof proposalRows>>;
}

/** The proposals linked to one lead, oldest first. */
export async function proposalsForLead(leadId: number): Promise<
  { id: number; customer_name: string; title: string | null; agent_id: string }[]
> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("quotes")
    .select("id, customer_name, title, agent_id")
    .eq("lead_id", leadId)
    .order("id", { ascending: true });
  if (error) throw new Error(`lead proposals: ${error.message}`);
  return (data ?? []) as Awaited<ReturnType<typeof proposalsForLead>>;
}

/**
 * One saved proposal's lines, straight from the table.
 *
 * The price lock's claim is that the SNAPSHOT comes from the catalog, and the
 * rendered page is a consequence — a store that displayed the right figure
 * while saving a different one would look identical. So the store specs read
 * the rows as well as the page, the way the follow-up specs read
 * next_followup_date after a click.
 */
export async function proposalLines(title: string): Promise<
  {
    product_name: string;
    quantity: number;
    unit_price: string;
    product_billing: string;
    product_kind: string;
    sort_order: number;
  }[]
> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: quotes, error: quoteError } = await db
    .from("quotes")
    .select("id")
    .eq("title", title)
    .order("id", { ascending: false })
    .limit(1);
  if (quoteError) throw new Error(`proposal lookup: ${quoteError.message}`);
  if (!quotes || quotes.length === 0) return [];

  const { data, error } = await db
    .from("quote_line_items")
    .select(
      "product_name, quantity, unit_price, product_billing, product_kind, sort_order",
    )
    .eq("quote_id", quotes[0].id as number)
    .order("sort_order", { ascending: true });
  if (error) throw new Error(`proposal lines: ${error.message}`);

  return (data ?? []) as Awaited<ReturnType<typeof proposalLines>>;
}

/**
 * The size ceiling on the private `documents`, `marketing` and
 * `business-documents` buckets. (`documents` is legacy and closed since
 * 20261013121000, and no spec writes to it; it is still limited because it
 * still exists until the purge runs.)
 *
 * The buckets themselves come from MIGRATIONS (20261009170000, 20261013120500) and are NOT
 * created here any more: a helper that created its own bucket is how one
 * missing on dev stayed invisible to every suite. updateBucket errors on a
 * bucket that does not exist, so a missing one fails the seed loudly.
 *
 * Not `residual-imports`, which no e2e spec uses (the migration creates it).
 *
 * The size limit is re-asserted on every run rather than only at creation,
 * because a bucket created before the limit existed keeps accepting unbounded
 * uploads and nothing says so: config.toml's `[storage] file_size_limit` is NOT what constrains a
 * signed upload (measured — a 120 MiB PUT was accepted with it set to 50MiB).
 * The per-bucket limit is.
 */
async function ensureDocumentsBucket(db: SupabaseClient): Promise<void> {
  for (const bucket of ["documents", "marketing", "business-documents"]) {
    const { error: updateError } = await db.storage.updateBucket(bucket, {
      public: false,
      fileSizeLimit: MAX_DOCUMENT_BYTES,
    });
    if (updateError) {
      throw new Error(
        `${bucket} bucket is missing or could not be limited (it should come from migrations 20261009170000 / 20261013120500): ${updateError.message}`,
      );
    }
  }
}

/**
 * The per-bucket upload ceiling (52428800), the number MAX_MATERIAL_BYTES and
 * MAX_BUSINESS_DOCUMENT_BYTES in lib/ also carry.
 *
 * Imported rather than redeclared would be better, but this module is loaded by
 * Playwright's config-time transpile and the `@/` alias is not wired up there.
 */
const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;

/**
 * One merchant, lead, pre-app and support ticket per persona.
 *
 * Looked up by a per-persona marker before being created, so a second run reuses
 * them: these records accumulate notes, tasks and documents, and re-creating them
 * each run would leave a growing pile of orphans behind (documents.owner_id has
 * no foreign key, so nothing cleans up after a deleted owner).
 */
async function ensureDocOwners(
  db: SupabaseClient,
  persona: PersonaKey,
  agentId: string,
): Promise<DocOwnerIds> {
  const marker = `E2E-DOC-${persona}`;

  const find = async (
    table: string,
    column: string,
  ): Promise<number | null> => {
    const { data } = await db
      .from(table)
      .select("id")
      .eq("agent_id", agentId)
      .eq(column, marker)
      .maybeSingle();
    return (data?.id as number | undefined) ?? null;
  };

  const create = async (
    table: string,
    row: Record<string, unknown>,
  ): Promise<number> => {
    const { data, error } = await db
      .from(table)
      .insert({ agent_id: agentId, ...row })
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(`${table} for ${persona}: ${error?.message ?? "no row"}`);
    }
    return data.id as number;
  };

  const merchant =
    (await find("merchants", "mid")) ??
    (await create("merchants", {
      mid: marker,
      dba: `E2E Docs ${persona}`,
      city: "Nashville",
      state: "TN",
      legal_business_name: `E2E Docs ${persona} LLC`,
      status: "active",
      processor: "TSYS",
    }));

  const lead =
    (await find("leads", "dba")) ??
    (await create("leads", {
      dba: marker,
      merchant_legal_name: `E2E Docs Lead ${persona} LLC`,
      // 'new', not 'open': leads_status_vocabulary (20261002120000) retired
      // 'open', and that migration backfills every such row to 'new'.
      //
      // This was latent for a month and only fires on a FRESHLY RESET database,
      // which is what makes it worth a comment rather than a one-word diff. The
      // find() above short-circuits whenever the fixture lead already exists, so
      // every run against a stack that had seeded once before skipped this
      // insert entirely. The first `npx supabase db reset` after the constraint
      // landed turned the whole e2e suite red in SETUP, with 87 specs never
      // running and an error naming leads rather than the migration.
      //
      // The support_tickets fixture below keeps 'open' deliberately: that
      // column has no vocabulary and is unconstrained on purpose.
      status: "new",
    }));

  const preApp =
    (await find("pre_apps", "dba_name")) ??
    (await create("pre_apps", {
      dba_name: marker,
      legal_business_name: `E2E Docs Pre-App ${persona} LLC`,
      status: "draft",
    }));

  const ticket =
    (await find("support_tickets", "subject")) ??
    (await create("support_tickets", {
      subject: marker,
      message: `Document panel fixture for ${persona}.`,
      status: "open",
      priority: "medium",
    }));

  return {
    merchant,
    lead,
    pre_app: preApp,
    support_ticket: ticket,
  };
}

/** The bytes behind the seeded business document, for a round-trip assertion. */
export const BUSINESS_DOCUMENT_BODY = "E2E CHARGEBACK POLICY — respond within 7 days";

/** The seeded business document's category, title and file, as data. */
export const BUSINESS_DOCUMENT_FIXTURE = {
  category: "E2E Policies",
  title: "E2E chargeback policy",
  fileName: "e2e-chargeback-policy.txt",
} as const;

/**
 * One published business document with real bytes behind it, as the ADMIN --
 * only an admin may write business_documents, and what the specs exercise is
 * a REP reading it. ensureMarketingMaterial's shape exactly: row first (the
 * key is {document_id}/{file_name}), object upserted every run, then file_key
 * written with archived_at cleared, so a document a spec deleted last run is
 * back for this one.
 */
async function ensureBusinessDocument(
  db: SupabaseClient,
  adminId: string,
): Promise<number> {
  const { category, title, fileName } = BUSINESS_DOCUMENT_FIXTURE;

  const { data: existing } = await db
    .from("business_documents")
    .select("id")
    .eq("title", title)
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();

  let documentId = existing?.id as number | undefined;
  if (documentId === undefined) {
    const { data, error } = await db
      .from("business_documents")
      .insert({
        category,
        title,
        file_name: fileName,
        mime_type: "text/plain",
        size_bytes: BUSINESS_DOCUMENT_BODY.length,
        uploaded_by: adminId,
      })
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(`business document: ${error?.message ?? "no row"}`);
    }
    documentId = data.id as number;
  }

  const fileKey = `${documentId}/${fileName}`;
  const { error: uploadError } = await db.storage
    .from("business-documents")
    .upload(fileKey, new Blob([BUSINESS_DOCUMENT_BODY]), {
      contentType: "text/plain",
      upsert: true,
    });
  if (uploadError) {
    throw new Error(`business document object: ${uploadError.message}`);
  }

  const { error: keyError } = await db
    .from("business_documents")
    .update({ file_key: fileKey, archived_at: null, category, title })
    .eq("id", documentId);
  if (keyError) throw new Error(`business document key: ${keyError.message}`);

  return documentId;
}

/**
 * The business_documents rows with a given title, archived ones included, as
 * the service role: what the database actually holds, which a rep's page
 * (RLS hides archived rows from them) cannot show a spec.
 */
export async function marketingMaterialIds(title: string): Promise<number[]> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data } = await db.from("marketing_materials").select("id").eq("title", title);
  return (data ?? []).map((row) => row.id as number);
}

export async function businessDocumentRows(title: string): Promise<
  {
    id: number;
    category: string;
    file_key: string | null;
    archived_at: string | null;
    uploaded_by: string;
  }[]
> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data } = await db
    .from("business_documents")
    .select("id, category, file_key, archived_at, uploaded_by")
    .eq("title", title)
    .order("id", { ascending: false });
  return (data ?? []) as Awaited<ReturnType<typeof businessDocumentRows>>;
}

/** Whether an object is in the business-documents bucket. */
export async function businessDocumentObjectExists(
  fileKey: string,
): Promise<boolean> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const [prefix, name] = fileKey.split("/");
  const { data } = await db.storage
    .from("business-documents")
    .list(prefix, { limit: 100 });
  return (data ?? []).some((o) => o.name === name);
}

/**
 * Removes every business document a spec published, by title -- rows,
 * objects and their upload audit rows -- as the service role, since nobody
 * else holds a DELETE on the table by design. Run BEFORE a spec publishes, so
 * a count assertion never reads a previous run's leftovers.
 */
export async function clearBusinessDocuments(titles: string[]): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: rows } = await db
    .from("business_documents")
    .select("id, file_key")
    .in("title", titles);
  if (!rows || rows.length === 0) return;
  const keys = rows
    .map((r) => r.file_key as string | null)
    .filter((k): k is string => typeof k === "string" && k !== "");
  if (keys.length > 0) await db.storage.from("business-documents").remove(keys);
  await db
    .from("audit_log")
    .delete()
    .eq("table_name", "business_documents")
    .in(
      "row_id",
      rows.map((r) => String(r.id)),
    );
  await db
    .from("business_documents")
    .delete()
    .in(
      "id",
      rows.map((r) => r.id as number),
    );
}

/** The processors an e2e batch may take, in the order freeBatchSlot tries them. */
const E2E_BATCH_PROCESSORS = ["Square", "PayBright", "Netevia HQ", "Red Fynn", "TSYS"];

/**
 * A processor and month for a fixture batch that no batch on the stack uses.
 *
 * Every new batch needs both since 20261030140000, inside the import window
 * (this UTC month and the 24 before it), and a committed one must be the only
 * committed batch for its pair -- on a database the live suite shares. Since
 * phase 8 the commit (v3) takes the month from the BATCH and refuses a staged
 * row read for any other, so the fixtures stage every row at this slot's month.
 */
export async function freeBatchSlot(
  db: SupabaseClient,
): Promise<{ processor: string; period: string }> {
  const { data, error } = await db.from("rep_payout_batches").select("processor, period");
  if (error) throw new Error(`batch slots: ${error.message}`);
  const used = new Set((data ?? []).map((b) => `${b.processor}|${b.period}`));
  const now = new Date();
  for (let back = 0; back <= 24; back += 1) {
    const index = now.getUTCFullYear() * 12 + now.getUTCMonth() - back;
    const year = Math.floor(index / 12);
    const period = `${year}-${String(index - year * 12 + 1).padStart(2, "0")}-01`;
    for (const processor of E2E_BATCH_PROCESSORS) {
      if (!used.has(`${processor}|${period}`)) return { processor, period };
    }
  }
  throw new Error("no free processor-month in the import window: clear old e2e batches");
}

/**
 * Removes earlier runs' batches of this file name, with their staged rows,
 * ledger lines and audit rows (FK order), so reruns cannot fill every
 * processor-month freeBatchSlot has to offer. Merchants whose MID starts with
 * `midPrefix` go too, after the lines that name them.
 */
async function clearBatchesNamed(
  db: SupabaseClient,
  fileName: string,
  midPrefix?: string,
): Promise<void> {
  const { data: old } = await db.from("rep_payout_batches").select("id").eq("file_name", fileName);
  const ids = (old ?? []).map((b) => b.id as number);
  if (ids.length > 0) {
    const { error: linesError } = await db.from("rep_payout_rows").delete().in("batch_id", ids);
    if (linesError) throw new Error(`old lines: ${linesError.message}`);
    await db.from("rep_payout_import_rows").delete().in("batch_id", ids);
    await db.from("audit_log").delete().eq("table_name", "rep_payout_batches").in("row_id", ids.map(String));
    const { error } = await db.from("rep_payout_batches").delete().in("id", ids);
    if (error) throw new Error(`old batches: ${error.message}`);
  }
  if (midPrefix !== undefined) {
    const { data: merchants } = await db.from("merchants").select("id").like("mid", `${midPrefix}%`);
    const merchantIds = (merchants ?? []).map((m) => m.id as number);
    if (merchantIds.length > 0) {
      await db.from("rep_payout_rows").delete().in("merchant_id", merchantIds);
      await db.from("merchant_rep_shares").delete().in("merchant_id", merchantIds);
      // ON DELETE RESTRICT, like the shares (20261102120000).
      await db.from("merchant_overrides").delete().in("merchant_id", merchantIds);
      const { error } = await db.from("merchants").delete().in("id", merchantIds);
      if (error) throw new Error(`old merchants: ${error.message}`);
    }
  }
}

/**
 * A merchant for a fixture batch's row: owned by `agentId`, at `rate`, with
 * no saved processor (never a processor_mismatch, memo A6).
 */
async function fixtureMerchant(
  db: SupabaseClient,
  agentId: string,
  mid: string,
  dba: string,
  rate = 50,
): Promise<number> {
  const { data, error } = await db
    .from("merchants")
    .insert({
      agent_id: agentId, mid, dba, status: "active", city: "Nashville", state: "TN",
      split_agent_pct: rate, split_company_pct: 100 - rate,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`fixture merchant ${mid}: ${error?.message}`);
  return data.id as number;
}

/**
 * A clean batch staged and ready to commit, for the commit specs: `rowCount`
 * rows, each on its own merchant (owned by the e2e agent, rate 50), staged at
 * the batch's month as parse-residual-import leaves them. `label` names the
 * file (one per spec, so reruns clear their own). `badNumbers` makes the first
 * row a negative-volume refund month, the bad_numbers warning the review screen
 * asks about once (a zero-volume line raises none since 20261104120000).
 *
 * Returned rather than created in a fixture, because a commit is destructive to
 * its own batch: each commit spec needs its own, and reusing one would make the
 * second spec depend on the first having not run.
 */
export async function createCommittableBatch(
  label: string,
  rowCount = 3,
  options: { badNumbers?: boolean } = {},
): Promise<number> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: adminUsers } = await db.auth.admin.listUsers({ perPage: 1000 });
  const adminId = (adminUsers?.users ?? []).find(
    (u) => u.email === PERSONAS.admin.email,
  )?.id;
  const agentId = (adminUsers?.users ?? []).find(
    (u) => u.email === PERSONAS.agent.email,
  )?.id;
  if (!adminId || !agentId) throw new Error("Run seedE2E() first.");

  const prefix = `E2E-COMMIT-${label}-`;
  await clearBatchesNamed(db, `e2e-${label}.xlsx`, prefix);
  const slot = await freeBatchSlot(db);
  const { data: batch, error: batchError } = await db
    .from("rep_payout_batches")
    .insert({
      imported_by: adminId,
      file_key: `e2e/${label}.xlsx`,
      file_name: `e2e-${label}.xlsx`,
      status: "review",
      ...slot,
    })
    .select("id")
    .single();
  if (batchError || !batch) {
    throw new Error(`batch: ${batchError?.message ?? "no row"}`);
  }

  const batchId = batch.id as number;
  const staged = [];
  for (let i = 0; i < rowCount; i += 1) {
    const mid = `${prefix}${batchId}-${i + 1}`;
    const merchantId = await fixtureMerchant(db, agentId, mid, `E2E Commit Merchant ${i + 1}`);
    const fee = options.badNumbers === true && i === 0;
    staged.push({
      batch_id: batchId,
      row_number: i + 2,
      mid_raw: mid,
      merchant_name_raw: `E2E Commit Merchant ${i + 1}`,
      processor_raw: slot.processor,
      income_type_raw: "Residuals",
      period: slot.period,
      agent_id: agentId,
      merchant_id: merchantId,
      volume: fee ? -500 : 1000 * (i + 1),
      residual_income: fee ? -4.95 : 200 * (i + 1),
      warnings: fee ? ["bad_numbers"] : [],
    });
  }

  const { error: rowsError } = await db
    .from("rep_payout_import_rows")
    .insert(staged);
  if (rowsError) throw new Error(`staging: ${rowsError.message}`);

  return batchId;
}

/** What a commit recorded as confirmed on its batch (20261030160000), as the service role. */
export async function batchConfirmations(batchId: number): Promise<unknown> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("rep_payout_batches")
    .select("confirmed_warnings")
    .eq("id", batchId)
    .single();
  if (error) throw new Error(`batch ${batchId}: ${error.message}`);
  return data.confirmed_warnings;
}

/** Counts that prove a commit happened exactly once. */
export async function commitEvidence(batchId: number): Promise<{
  auditRows: number;
  ledgerRows: number;
  status: string | null;
  stagingLeft: number;
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const [audit, ledger, batch, staging] = await Promise.all([
    db.from("audit_log").select("id", { count: "exact", head: true })
      .eq("action", "commit_residual_import").eq("row_id", String(batchId)),
    db.from("rep_payout_rows").select("id", { count: "exact", head: true })
      .eq("batch_id", batchId),
    db.from("rep_payout_batches").select("status").eq("id", batchId).maybeSingle(),
    db.from("rep_payout_import_rows").select("id", { count: "exact", head: true })
      .eq("batch_id", batchId),
  ]);

  return {
    auditRows: audit.count ?? 0,
    ledgerRows: ledger.count ?? 0,
    status: (batch.data?.status as string | undefined) ?? null,
    stagingLeft: staging.count ?? 0,
  };
}

/**
 * Removes the accounts and batches a bulk-import spec created.
 *
 * Accounts go first and audit_log goes before them: audit_log.actor_id and
 * .row_id reference profiles with no ON DELETE, and provisionUser writes a
 * create_user row for every account it makes, so an unchecked delete would fail
 * on the FK and leave the persona behind — after which the next run's import
 * would report "already has an account" for a row the spec expects to be new.
 *
 * user_import_batches.imported_by is the eighteenth NO ACTION reference to
 * profiles, so the batches have to go too. Their rows follow by cascade.
 */
export async function clearImportedUsers(
  emails: string[],
  fileNames: string[],
): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: batches } = await db
    .from("user_import_batches")
    .select("id")
    .in("file_name", fileNames);

  const { data: list } = await db.auth.admin.listUsers({ perPage: 1000 });
  const wanted = new Set(emails.map((email) => email.toLowerCase()));

  for (const user of list?.users ?? []) {
    if (!user.email || !wanted.has(user.email.toLowerCase())) continue;
    // agent_delegates (20261217163453, partner login): delegate_id and
    // principal_id, the twenty-seventh and twenty-eighth references to
    // profiles(id), both NO ACTION. Any delegation row naming this user from
    // either side -- live or revoked history -- goes first, before any other
    // step. Checked: an unchecked failure resurfaces as email_exists next run.
    const { error: delegatesError } = await db
      .from("agent_delegates")
      .delete()
      .or(`delegate_id.eq.${user.id},principal_id.eq.${user.id}`);
    if (delegatesError) {
      throw new Error(`Could not delete partner logins: ${delegatesError.message}`);
    }
    // notes.created_by and tasks.created_by (20261218150714, partner login
    // step 2), the twenty-ninth and thirtieth references to profiles(id), both
    // NO ACTION: the real author. A note this user wrote on someone else's
    // record carries THAT rep's agent_id, so nothing keyed on agent_id reaches
    // it. Every note and task this user wrote or owns goes, checked.
    for (const table of ["notes", "tasks"] as const) {
      const { error: authoredError } = await db
        .from(table)
        .delete()
        .or(`created_by.eq.${user.id},agent_id.eq.${user.id}`);
      if (authoredError) {
        throw new Error(`Could not delete ${table}: ${authoredError.message}`);
      }
    }
    await db.from("audit_log").delete().eq("actor_id", user.id);
    await db.from("audit_log").delete().eq("row_id", user.id);
    // profiles.manager_id, one of twenty-one references to profiles(id) and the
    // only `on delete set null` one — so unlike audit_log above it cannot make
    // this delete fail, and Postgres would clear it unprompted. Cleared here
    // anyway, and with an UPDATE rather than a DELETE because the row holding
    // the pointer is a DIFFERENT rep's profile: an imported user who was made
    // somebody's manager would otherwise have their reporting line silently
    // removed from a persona this teardown is not supposed to touch.
    await db
      .from("profiles")
      .update({ manager_id: null })
      .eq("manager_id", user.id);
    // quotes.agent_id, the twenty-second reference to profiles(id) and NO
    // ACTION. One delete and no child pass: quote_line_items.quote_id is ON
    // DELETE CASCADE, so the lines go with the quotes — unlike the marketing
    // pair immediately below, where material_id is NO ACTION.
    //
    // Not made redundant by quotes.lead_id also being ON DELETE CASCADE: an
    // admin may file a quote for one rep on ANOTHER rep's lead, and that row
    // carries this user's agent_id while hanging off a lead no delete of
    // theirs will ever touch.
    //
    // Here for the same reason that pair is: an imported rep has no reason to
    // own a quote today, the cost is one query against an empty set, and the
    // alternative is this being the list that forgot the next time a spec
    // builds a quote as a provisioned account.
    await db.from("quotes").delete().eq("agent_id", user.id);
    // merchant_rep_shares.primary_agent_id and .secondary_agent_id, the
    // twenty-fourth and twenty-fifth references to profiles(id), both NO
    // ACTION (20261014130000). By merchant first: merchant_id is ON DELETE
    // RESTRICT and a share on this user's merchant can name two OTHER reps.
    // Here for the same reason as the quotes line above -- an imported rep has
    // no share today, and this list should not be the one that forgot. Ledger
    // lines naming the shares go first: rep_payout_rows.rep_share_id is ON
    // DELETE RESTRICT (20261014140000), and a shared pair includes the OTHER
    // rep's line. Errors are thrown, not swallowed.
    const { data: ownMerchants } = await db
      .from("merchants")
      .select("id")
      .eq("agent_id", user.id);
    const merchantIds = (ownMerchants ?? []).map((merchant) => merchant.id as number);
    const shareFilters = [`primary_agent_id.eq.${user.id}`, `secondary_agent_id.eq.${user.id}`];
    if (merchantIds.length > 0) shareFilters.push(`merchant_id.in.(${merchantIds.join(",")})`);
    const { data: shares, error: sharesReadError } = await db
      .from("merchant_rep_shares")
      .select("id")
      .or(shareFilters.join(","));
    if (sharesReadError) throw new Error(`Could not read shares: ${sharesReadError.message}`);
    const shareIds = (shares ?? []).map((share) => share.id as number);
    if (shareIds.length > 0) {
      const { error: linesError } = await db
        .from("rep_payout_rows")
        .delete()
        .in("rep_share_id", shareIds);
      if (linesError) throw new Error(`Could not delete shared lines: ${linesError.message}`);
      const { error: sharesError } = await db
        .from("merchant_rep_shares")
        .delete()
        .in("id", shareIds);
      if (sharesError) throw new Error(`Could not delete shares: ${sharesError.message}`);
    }
    // merchant_overrides.recipient_id, the twenty-sixth reference to
    // profiles(id), NO ACTION (20261102120000). The shares' shape: overrides
    // this user receives or that sit on their merchant (merchant_id is ON
    // DELETE RESTRICT), their lines first (rep_payout_rows.override_id is
    // RESTRICT too, and a pair includes the other person's line).
    const overrideFilters = [`recipient_id.eq.${user.id}`];
    if (merchantIds.length > 0) overrideFilters.push(`merchant_id.in.(${merchantIds.join(",")})`);
    const { data: overrides, error: overridesReadError } = await db
      .from("merchant_overrides")
      .select("id")
      .or(overrideFilters.join(","));
    if (overridesReadError) throw new Error(`Could not read overrides: ${overridesReadError.message}`);
    const overrideIds = (overrides ?? []).map((override) => override.id as number);
    if (overrideIds.length > 0) {
      const { error: overrideLinesError } = await db
        .from("rep_payout_rows")
        .delete()
        .in("override_id", overrideIds);
      if (overrideLinesError) throw new Error(`Could not delete override lines: ${overrideLinesError.message}`);
      const { error: overridesError } = await db
        .from("merchant_overrides")
        .delete()
        .in("id", overrideIds);
      if (overridesError) throw new Error(`Could not delete overrides: ${overridesError.message}`);
    }
    // marketing_materials.uploaded_by and marketing_material_events.agent_id,
    // the twentieth and twenty-first references to profiles(id) and both NO
    // ACTION. An imported rep has no reason to own either today, which is
    // exactly why this is here: the cost is one query against an empty set,
    // and the alternative is this list being the one that forgot, the next
    // time a spec logs an event as a provisioned account.
    //
    // Events before materials, and by material before by actor, because
    // material_id is NO ACTION too — a material this user uploaded can carry
    // another rep's events.
    const { data: ownMaterials } = await db
      .from("marketing_materials")
      .select("id")
      .eq("uploaded_by", user.id);
    const materialIds = (ownMaterials ?? []).map((material) => material.id as number);
    if (materialIds.length > 0) {
      await db
        .from("marketing_material_events")
        .delete()
        .in("material_id", materialIds);
    }
    await db.from("marketing_material_events").delete().eq("agent_id", user.id);
    await db.from("marketing_materials").delete().eq("uploaded_by", user.id);
    // business_documents.uploaded_by, the twenty-third reference to
    // profiles(id), NO ACTION. Objects first, by the keys the rows name; no
    // child table, so one pass.
    const { data: ownDocuments } = await db
      .from("business_documents")
      .select("file_key")
      .eq("uploaded_by", user.id);
    const documentKeys = (ownDocuments ?? [])
      .map((doc) => doc.file_key as string | null)
      .filter((key): key is string => typeof key === "string" && key !== "");
    if (documentKeys.length > 0) {
      await db.storage.from("business-documents").remove(documentKeys);
    }
    await db.from("business_documents").delete().eq("uploaded_by", user.id);
    await db.auth.admin.deleteUser(user.id);
  }

  const batchIds = (batches ?? []).map((batch) => batch.id as number);
  if (batchIds.length > 0) {
    await db
      .from("audit_log")
      .delete()
      .eq("action", "commit_user_import")
      .in("row_id", batchIds.map(String));
    await db.from("user_import_batches").delete().in("id", batchIds);
  }
}

/** The profiles a bulk-import spec created, for asserting what really landed. */
export async function importedProfiles(emails: string[]): Promise<
  {
    email: string;
    role: string;
    must_change_password: boolean;
    legal_name: string | null;
    llc_legal_name: string | null;
  }[]
> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data } = await db
    .from("profiles")
    .select("email, role, must_change_password, legal_name, llc_legal_name")
    .in("email", emails);

  return (data ?? []) as {
    email: string;
    role: string;
    must_change_password: boolean;
    legal_name: string | null;
    llc_legal_name: string | null;
  }[];
}

/**
 * A merchant's id and location by MID, read as the service role. For specs
 * that open a seeded merchant's page and then check what was saved.
 */
export async function merchantByMid(mid: string): Promise<{
  id: number;
  status: string;
  city: string | null;
  state: string | null;
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("merchants")
    .select("id, status, city, state")
    .eq("mid", mid)
    .single();
  if (error || !data) throw new Error(`merchant ${mid}: ${error?.message}`);
  return data;
}

/**
 * The shared-account teardown case for clearImportedUsers, planted for real:
 * a user (as the bulk import would leave one) who owns a merchant carrying a
 * share between two OTHER reps -- the e2e agent signs, agent2 is the partner --
 * plus the shared pair of ledger lines naming it. Both foreign keys in the way
 * are ON DELETE RESTRICT (merchant_rep_shares.merchant_id,
 * rep_payout_rows.rep_share_id), and neither row names the user being torn
 * down. Returns the ids so the spec can prove the obstacle and then that
 * nothing is left.
 */
export async function plantShareTeardownCase(email: string): Promise<{
  userId: string;
  merchantId: number;
  shareId: number;
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: reps, error: repsError } = await db
    .from("profiles")
    .select("id, email")
    .in("email", [PERSONAS.agent.email, PERSONAS.agent2.email]);
  if (repsError || (reps ?? []).length !== 2) {
    throw new Error(`share reps: ${repsError?.message ?? "personas missing"}`);
  }
  const idOf = (address: string) => reps!.find((rep) => rep.email === address)!.id as string;

  // A run that failed part-way leaves the merchant (its MID is unique): clear
  // it in FK order before planting again.
  const { data: stale } = await db
    .from("merchants")
    .select("id")
    .eq("mid", "E2E-SHARE-TEARDOWN");
  for (const old of stale ?? []) {
    const { data: oldShares } = await db
      .from("merchant_rep_shares")
      .select("id")
      .eq("merchant_id", old.id);
    const oldShareIds = (oldShares ?? []).map((row) => row.id as number);
    if (oldShareIds.length > 0) {
      await db.from("rep_payout_rows").delete().in("rep_share_id", oldShareIds);
      await db.from("merchant_rep_shares").delete().in("id", oldShareIds);
    }
    const { error } = await db.from("merchants").delete().eq("id", old.id);
    if (error) throw new Error(`stale merchant: ${error.message}`);
  }
  // ...and then the stale user, which the merchant was what kept alive.
  await clearImportedUsers([email], []);

  const { data: created, error: createError } = await db.auth.admin.createUser({
    email,
    password: E2E_PASSWORD,
    email_confirm: true,
  });
  if (createError || !created.user) throw new Error(`create ${email}: ${createError?.message}`);
  const userId = created.user.id;

  const { error: profileError } = await db.from("profiles").insert({
    id: userId,
    full_name: "E2E Share Teardown",
    email,
    role: "agent",
    is_active: true,
  });
  if (profileError) throw new Error(`profile: ${profileError.message}`);

  const { data: merchant, error: merchantError } = await db
    .from("merchants")
    .insert({
      agent_id: userId,
      mid: "E2E-SHARE-TEARDOWN",
      dba: "E2E Share Teardown Co",
      status: "active",
      city: "Nashville",
      state: "TN",
    })
    .select("id")
    .single();
  if (merchantError || !merchant) throw new Error(`merchant: ${merchantError?.message}`);

  const { data: share, error: shareError } = await db
    .from("merchant_rep_shares")
    .insert({
      merchant_id: merchant.id,
      primary_agent_id: idOf(PERSONAS.agent.email),
      secondary_agent_id: idOf(PERSONAS.agent2.email),
      primary_rep_pct: 40,
      secondary_rep_pct: 10,
      effective_from: "2027-09-01",
    })
    .select("id")
    .single();
  if (shareError || !share) throw new Error(`share: ${shareError?.message}`);

  const { error: linesError } = await db.from("rep_payout_rows").insert(
    [
      { agent_id: idOf(PERSONAS.agent.email), share_role: "primary" },
      { agent_id: idOf(PERSONAS.agent2.email), share_role: "secondary" },
    ].map((line) => ({
      ...line,
      period: "2027-09-01",
      mid: "E2E-SHARE-TEARDOWN",
      merchant_id: merchant.id,
      rep_share_id: share.id,
      primary_rep_pct: 40,
      secondary_rep_pct: 10,
    })),
  );
  if (linesError) throw new Error(`shared lines: ${linesError.message}`);

  return { userId, merchantId: merchant.id as number, shareId: share.id as number };
}

/** What a share teardown left behind, read as the service role. */
export async function shareTeardownLeftovers(ids: {
  userId: string;
  merchantId: number;
  shareId: number;
}): Promise<{ shares: number; lines: number; profiles: number }> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const count = async (table: string, column: string, value: string | number) => {
    const { count: n } = await db
      .from(table)
      .select("*", { count: "exact", head: true })
      .eq(column, value);
    return n ?? 0;
  };
  return {
    shares: await count("merchant_rep_shares", "id", ids.shareId),
    lines: await count("rep_payout_rows", "rep_share_id", ids.shareId),
    profiles: await count("profiles", "id", ids.userId),
  };
}

/**
 * Tries to delete a merchant as the service role; returns the error message,
 * or null. The message rather than the code, because the code for an ON DELETE
 * RESTRICT refusal depends on the server version (23503 on Postgres 17, 23001
 * on 18) while the constraint name in the message does not.
 */
export async function tryDeleteMerchant(merchantId: number): Promise<string | null> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db.from("merchants").delete().eq("id", merchantId);
  return error?.message ?? null;
}

/** The DBA every wizard-spec draft carries, so the next run can find and clear them. */
export const WIZARD_DRAFT_PREFIX = "E2E Wizard Draft";

/**
 * A brand-new DRAFT pre-app in the `agent` persona's book, for the wizard specs.
 *
 * One per test rather than a shared fixture: these specs type into the draft
 * and autosave writes it, so a shared row would carry one test's city into the
 * next. Earlier drafts from this spec are deleted first (pre_apps cascades to
 * its children; merchants.pre_app_id would set null, and none points here).
 * The business step's two NOT NULL fields are filled so the only thing between
 * the rep and Next is the address under test.
 */
export async function freshWizardDraft(location: {
  city: string | null;
  state: string | null;
}): Promise<number> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: agent, error: agentError } = await db
    .from("profiles")
    .select("id")
    .eq("email", PERSONAS.agent.email)
    .single();
  if (agentError || !agent) throw new Error(`agent profile: ${agentError?.message}`);
  const agentId = agent.id as string;
  const { error: clearError } = await db
    .from("pre_apps")
    .delete()
    .like("dba_name", `${WIZARD_DRAFT_PREFIX}%`);
  if (clearError) throw new Error(`clear wizard drafts: ${clearError.message}`);

  const { data, error } = await db
    .from("pre_apps")
    .insert({
      agent_id: agentId,
      dba_name: `${WIZARD_DRAFT_PREFIX} ${Date.now()}`,
      legal_business_name: `${WIZARD_DRAFT_PREFIX} LLC`,
      city: location.city,
      state: location.state,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`wizard draft: ${error?.message}`);
  return data.id as number;
}

/** A pre-app's saved city and state, read as the service role. */
export async function preAppLocation(
  id: number,
): Promise<{ city: string | null; state: string | null }> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("pre_apps")
    .select("city, state")
    .eq("id", id)
    .single();
  if (error || !data) throw new Error(`pre-app ${id}: ${error?.message}`);
  return data;
}

/**
 * A review batch with a SHARED account in it, for the commit-result spec
 * (phase 8 of docs/design/intake-and-reports.md): merchant E2E-V3SHARE-<label>
 * owned by the e2e agent at rate 50, shared 40 (the agent, its owner and so
 * the signer) / 10 (agent2) from the batch's month, plus an unshared merchant
 * of the agent's. Two staged rows at the batch's month, as parse-residual-
 * import leaves them. v3 commits the shared row as the pair and the other as
 * one line: three lines, nothing skipped.
 *
 * Until phase 8 this was createSkippingBatch, whose partner row v2 skipped.
 * Under the owner rule that row cannot exist (the file names no rep, and the
 * signer is the owner), and the skip record itself went in phase 13.
 */
export async function createSharedBatch(label: string): Promise<{
  batchId: number;
  period: string;
  sharedMid: string;
  plainMid: string;
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const prefix = `E2E-V3SHARE-${label}`;
  const sharedMid = `${prefix}-SHARED`;
  const plainMid = `${prefix}-PLAIN`;
  const fileName = `e2e-v3-shared-${label}.xlsx`;

  const { data: reps, error: repsError } = await db
    .from("profiles")
    .select("id, email")
    .in("email", [PERSONAS.admin.email, PERSONAS.agent.email, PERSONAS.agent2.email]);
  if (repsError || (reps ?? []).length !== 3) {
    throw new Error(`shared batch reps: ${repsError?.message ?? "personas missing; run seedE2E() first"}`);
  }
  const idOf = (address: string) => reps!.find((rep) => rep.email === address)!.id as string;
  const adminId = idOf(PERSONAS.admin.email);
  const signerId = idOf(PERSONAS.agent.email);
  const partnerId = idOf(PERSONAS.agent2.email);

  await clearBatchesNamed(db, fileName, prefix);

  const slot = await freeBatchSlot(db);
  const sharedId = await fixtureMerchant(db, signerId, sharedMid, `E2E Shared ${label} Co`);
  const plainId = await fixtureMerchant(db, signerId, plainMid, `E2E Plain ${label} Co`);

  const { error: shareError } = await db.from("merchant_rep_shares").insert({
    merchant_id: sharedId,
    primary_agent_id: signerId,
    secondary_agent_id: partnerId,
    primary_rep_pct: 40,
    secondary_rep_pct: 10,
    effective_from: slot.period,
  });
  if (shareError) throw new Error(`share: ${shareError.message}`);

  const { data: batch, error: batchError } = await db
    .from("rep_payout_batches")
    .insert({
      imported_by: adminId,
      file_key: `e2e/${fileName}`,
      file_name: fileName,
      status: "review",
      row_count: 2,
      ...slot,
    })
    .select("id")
    .single();
  if (batchError || !batch) throw new Error(`batch: ${batchError?.message ?? "no row"}`);
  const batchId = batch.id as number;

  const base = {
    batch_id: batchId,
    period: slot.period,
    processor_raw: slot.processor,
    income_type_raw: "Residuals",
    agent_id: signerId,
    volume: 1000,
    residual_income: 100,
  };
  const { error: rowsError } = await db.from("rep_payout_import_rows").insert([
    { ...base, row_number: 2, mid_raw: sharedMid, merchant_name_raw: `E2E Shared ${label} Co`, merchant_id: sharedId },
    { ...base, row_number: 3, mid_raw: plainMid, merchant_name_raw: `E2E Plain ${label} Co`, merchant_id: plainId },
  ]);
  if (rowsError) throw new Error(`staging: ${rowsError.message}`);

  return { batchId, period: slot.period, sharedMid, plainMid };
}

/**
 * Overrides on the payout surfaces (20261102120000), through the REAL path:
 * a shared merchant (agent signs 40, agent2 partners 10, rate 50) and a plain
 * one (agent, rate 50), each with a 5% override paid to agent3 -- party to
 * neither, and the recipient whose view A4c is about -- set by the signed-in
 * admin with set_merchant_override(), then the month committed with
 * commit_residual_import_v3() as that admin. Nothing is planted on the ledger.
 *
 * The figures (memo §4.4), chosen so no amount is a substring of another:
 *   shared R 1,234.56: T 617.28 = signer 493.82 + partner 123.46;
 *     X = 61.73, the partner's piece shared_part(61.73, 10, 50) = 12.35,
 *     the signer's 49.38.
 *   plain R 200.00: T 100.00; X = 10.00.
 *   clawback R -11.76 (A25: no warning): T -5.88; X = -0.59, so the rep's
 *     debit is +0.59 and the recipient gives back 0.59.
 * 5%, not 10% or 40%: payouts-shares asserts those share figures never
 * appear on the other party's page.
 *
 * At a free processor-month in the import window (freeBatchSlot), returned as
 * `period` (YYYY-MM). Clears an earlier run's first (its batch, lines,
 * merchants, share and overrides).
 */
export const OVERRIDE_FIXTURE = {
  pct: 5,
  shared: { residual: 1234.56, signerDebit: "-$49.38", partnerDebit: "-$12.35", credit: "$61.73" },
  plain: { residual: 200, debit: "-$10.00", credit: "$10.00" },
  clawback: { residual: -11.76, debit: "$0.59", credit: "-$0.59" },
} as const;

export async function createOverrideFixture(
  label: string,
  funded: "owner" | "company" = "owner",
): Promise<{
  batchId: number;
  period: string;
  shared: { mid: string; dba: string; merchantId: number };
  plain: { mid: string; dba: string; merchantId: number };
  clawback: { mid: string; dba: string; merchantId: number };
  ids: { admin: string; agent: string; agent2: string; agent3: string };
}> {
  const db = serviceClient();
  const prefix = `E2E-OVR-${label}`;
  const fileName = `e2e-override-${label}.xlsx`;
  const shared = { mid: `${prefix}-SHARED`, dba: `E2E Override Shared ${label}` };
  const plain = { mid: `${prefix}-PLAIN`, dba: `E2E Override Plain ${label}` };
  const clawback = { mid: `${prefix}-CLAWBACK`, dba: `E2E Override Clawback ${label}` };

  const { data: reps, error: repsError } = await db
    .from("profiles")
    .select("id, email")
    .in("email", [PERSONAS.admin.email, PERSONAS.agent.email, PERSONAS.agent2.email, PERSONAS.agent3.email]);
  if (repsError || (reps ?? []).length !== 4) {
    throw new Error(`override fixture reps: ${repsError?.message ?? "personas missing; run seedE2E() first"}`);
  }
  const idOf = (address: string) => reps!.find((rep) => rep.email === address)!.id as string;
  const ids = {
    admin: idOf(PERSONAS.admin.email),
    agent: idOf(PERSONAS.agent.email),
    agent2: idOf(PERSONAS.agent2.email),
    agent3: idOf(PERSONAS.agent3.email),
  };

  await clearBatchesNamed(db, fileName, prefix);
  const slot = await freeBatchSlot(db);
  const sharedId = await fixtureMerchant(db, ids.agent, shared.mid, shared.dba);
  const plainId = await fixtureMerchant(db, ids.agent, plain.mid, plain.dba);
  const clawbackId = await fixtureMerchant(db, ids.agent, clawback.mid, clawback.dba);

  const { error: shareError } = await db.from("merchant_rep_shares").insert({
    merchant_id: sharedId,
    primary_agent_id: ids.agent,
    secondary_agent_id: ids.agent2,
    primary_rep_pct: 40,
    secondary_rep_pct: 10,
    effective_from: slot.period,
  });
  if (shareError) throw new Error(`override fixture share: ${shareError.message}`);

  // The admin's session: set_merchant_override and v3 are is_admin() first,
  // and the service role has no auth.uid(). persistSession off and NO signOut,
  // for the reason stampAdminTimelineEdits gives.
  const { apiUrl, publishableKey } = publicStackConfig();
  const asAdmin = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await asAdmin.auth.signInWithPassword({
    email: PERSONAS.admin.email,
    password: E2E_PASSWORD,
  });
  if (signInError) throw new Error(`override fixture sign-in: ${signInError.message}`);
  for (const merchantId of [sharedId, plainId, clawbackId]) {
    const { error } = await asAdmin.rpc("set_merchant_override", {
      merchant_id_input: merchantId,
      recipient_id_input: ids.agent3,
      override_pct_input: OVERRIDE_FIXTURE.pct,
      effective_from_input: slot.period,
      funded_by_input: funded,
    });
    if (error) throw new Error(`set_merchant_override: ${error.message}`);
  }

  const { data: batch, error: batchError } = await db
    .from("rep_payout_batches")
    .insert({
      imported_by: ids.admin,
      file_key: `e2e/${fileName}`,
      file_name: fileName,
      status: "review",
      ...slot,
    })
    .select("id")
    .single();
  if (batchError || !batch) throw new Error(`override fixture batch: ${batchError?.message ?? "no row"}`);
  const batchId = batch.id as number;

  const base = {
    batch_id: batchId,
    period: slot.period,
    processor_raw: slot.processor,
    income_type_raw: "Residuals",
    agent_id: ids.agent,
    volume: 50000,
  };
  const { error: rowsError } = await db.from("rep_payout_import_rows").insert([
    { ...base, row_number: 2, mid_raw: shared.mid, merchant_name_raw: shared.dba, merchant_id: sharedId,
      residual_income: OVERRIDE_FIXTURE.shared.residual },
    { ...base, row_number: 3, mid_raw: plain.mid, merchant_name_raw: plain.dba, merchant_id: plainId,
      residual_income: OVERRIDE_FIXTURE.plain.residual },
    { ...base, row_number: 4, mid_raw: clawback.mid, merchant_name_raw: clawback.dba, merchant_id: clawbackId,
      volume: 5000, residual_income: OVERRIDE_FIXTURE.clawback.residual },
  ]);
  if (rowsError) throw new Error(`override fixture staging: ${rowsError.message}`);

  const { error: commitError } = await asAdmin.rpc("commit_residual_import_v3", {
    batch_id_input: batchId,
    confirmed_input: [],
  });
  if (commitError) throw new Error(`override fixture commit: ${commitError.message}`);

  return {
    batchId,
    period: slot.period.slice(0, 7),
    shared: { ...shared, merchantId: sharedId },
    plain: { ...plain, merchantId: plainId },
    clawback: { ...clawback, merchantId: clawbackId },
    ids,
  };
}

/** The override lines a batch holds, as the service role: who, which side, how much. */
export async function overrideLines(batchId: number): Promise<{ agent_id: string; role: string; amount: number }[]> {
  const { data, error } = await serviceClient()
    .from("rep_payout_rows")
    .select("agent_id, override_role, override_amount")
    .eq("batch_id", batchId)
    .eq("line_kind", "override")
    .order("override_amount", { ascending: true });
  if (error) throw new Error(`override lines: ${error.message}`);
  return (data ?? []).map((row) => ({
    agent_id: row.agent_id as string,
    role: row.override_role as string,
    amount: Number(row.override_amount),
  }));
}

/**
 * A merchant for the override card spec, owned by agent, rate 50, no lines,
 * with any earlier run's merchant, overrides and audit rows cleared. Returns
 * its id. agent's manager is agent2 (ensureReportingLine), so the card's
 * default recipient is "E2E Agent Two".
 */
export async function overrideCardMerchant(label: string): Promise<number> {
  const db = serviceClient();
  const mid = `E2E-OVRCARD-${label}`;
  const { data: old } = await db.from("merchants").select("id").eq("mid", mid);
  for (const { id } of old ?? []) {
    const { data: overrides } = await db.from("merchant_overrides").select("id").eq("merchant_id", id);
    const overrideIds = (overrides ?? []).map((o) => String(o.id));
    if (overrideIds.length > 0) {
      await db.from("audit_log").delete().eq("table_name", "merchant_overrides").in("row_id", overrideIds);
    }
    await db.from("merchant_overrides").delete().eq("merchant_id", id);
    const { error } = await db.from("merchants").delete().eq("id", id);
    if (error) throw new Error(`override card merchant: ${error.message}`);
  }
  const { data: agent } = await db.from("profiles").select("id").eq("email", PERSONAS.agent.email).single();
  if (!agent) throw new Error("Run seedE2E() first.");
  return fixtureMerchant(db, agent.id as string, mid, `E2E Override Card ${label}`);
}

/**
 * set_merchant_override as the signed-in admin persona -- the only way an
 * override can be made (the service role holds no INSERT, and the function
 * is is_admin() first). Throws the database's sentence on a refusal.
 */
export async function setOverrideAsAdmin(
  merchantId: number,
  recipient: PersonaKey,
  pct: number,
  from: string,
  funded: "owner" | "company" = "owner",
): Promise<number> {
  const db = serviceClient();
  const { data: who } = await db.from("profiles").select("id").eq("email", PERSONAS[recipient].email).single();
  if (!who) throw new Error("Run seedE2E() first.");
  const { apiUrl, publishableKey } = publicStackConfig();
  const asAdmin = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await asAdmin.auth.signInWithPassword({
    email: PERSONAS.admin.email,
    password: E2E_PASSWORD,
  });
  if (signInError) throw new Error(`admin sign-in: ${signInError.message}`);
  const { data, error } = await asAdmin.rpc("set_merchant_override", {
    merchant_id_input: merchantId,
    recipient_id_input: who.id,
    override_pct_input: pct,
    effective_from_input: from,
    funded_by_input: funded,
  });
  if (error) throw new Error(error.message);
  return data as number;
}

/** The overrides on one merchant, as the service role. */
export async function overridesOn(merchantId: number): Promise<
  { recipient_id: string; override_pct: number; effective_from: string; effective_to: string | null; funded_by: "owner" | "company" }[]
> {
  const { data, error } = await serviceClient()
    .from("merchant_overrides")
    .select("recipient_id, override_pct, effective_from, effective_to, funded_by")
    .eq("merchant_id", merchantId)
    .order("effective_from", { ascending: true });
  if (error) throw new Error(`overrides on ${merchantId}: ${error.message}`);
  return (data ?? []).map((row) => ({
    recipient_id: row.recipient_id as string,
    override_pct: Number(row.override_pct),
    effective_from: row.effective_from as string,
    effective_to: (row.effective_to as string | null) ?? null,
    funded_by: row.funded_by as "owner" | "company",
  }));
}

/** The note on the e2e adjustment pair: long, so the block has to wrap it. */
export const ADJUSTMENT_NOTE =
  "Shared account agreed after February was committed: the partner is owed a fifth of that month's payout, moved here as an adjustment pair so no committed line changes.";

/**
 * A correction pair as post_share_correction() writes one (phase 5 of
 * docs/design/residual-splits.md, §6): in `period`, the signer (agent) at
 * -10.61 and the partner (agent2) at +10.61, both correcting the month before,
 * plus one ordinary import line for the signer so the period page shows a
 * merchant table AND an Adjustments block. Written as the service role
 * directly -- the RPC needs an admin's auth.uid(), and its arithmetic is
 * pinned in tests/rls/share-corrections.test.ts; what this spec needs is the
 * rows. Clears an earlier run's first, including the review batch earlier
 * versions planted beside them (its "adjustment lines ignored" notice went in
 * phase 13 of docs/design/intake-and-reports.md).
 */
export async function plantAdjustments(period: string): Promise<{
  signerId: string;
  partnerId: string;
  mid: string;
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const mid = `E2E-ADJ-${period}`;
  const fileName = `e2e-adjustments-${period}.xlsx`;
  const month = firstOfMonth(period);
  const [year, monthNumber] = period.split("-").map(Number);
  const prior = `${monthNumber === 1 ? year - 1 : year}-${String(monthNumber === 1 ? 12 : monthNumber - 1).padStart(2, "0")}-01`;

  const { data: reps, error: repsError } = await db
    .from("profiles")
    .select("id, email")
    .in("email", [PERSONAS.admin.email, PERSONAS.agent.email, PERSONAS.agent2.email]);
  if (repsError || (reps ?? []).length !== 3) {
    throw new Error(`adjustment reps: ${repsError?.message ?? "personas missing; run seedE2E() first"}`);
  }
  const idOf = (address: string) => reps!.find((rep) => rep.email === address)!.id as string;
  const signerId = idOf(PERSONAS.agent.email);
  const partnerId = idOf(PERSONAS.agent2.email);

  // ---- Clear an earlier run. ----
  const { error: oldLinesError } = await db.from("rep_payout_rows").delete().eq("mid", mid);
  if (oldLinesError) throw new Error(`old adjustment lines: ${oldLinesError.message}`);
  const { data: oldBatches } = await db.from("rep_payout_batches").select("id").eq("file_name", fileName);
  const oldBatchIds = (oldBatches ?? []).map((b) => b.id as number);
  if (oldBatchIds.length > 0) {
    await db.from("rep_payout_import_rows").delete().in("batch_id", oldBatchIds);
    const { error } = await db.from("rep_payout_batches").delete().in("id", oldBatchIds);
    if (error) throw new Error(`old adjustment batches: ${error.message}`);
  }

  // ---- Plant. ----
  const adjustment = (agentId: string, amount: number) => ({
    agent_id: agentId,
    period: month,
    mid,
    merchant_name: LONG_MERCHANT_NAME,
    line_kind: "adjustment",
    adjustment_amount: amount,
    adjusts_period: prior,
    adjustment_note: ADJUSTMENT_NOTE,
  });
  const { error: linesError } = await db.from("rep_payout_rows").insert([
    {
      // Explicit: a multi-row PostgREST insert sends the UNION of the rows'
      // keys, so a row that omits line_kind sends NULL, not the default.
      line_kind: "import",
      agent_id: signerId,
      period: month,
      mid,
      merchant_name: "E2E Adjusted Co",
      volume: 1000,
      average_ticket: 10,
      total_cost: 25,
      residual_income: 50,
      rep_split_pct: 50,
    },
    adjustment(signerId, -10.61),
    adjustment(partnerId, 10.61),
  ]);
  if (linesError) throw new Error(`adjustment lines: ${linesError.message}`);

  return { signerId, partnerId, mid };
}

/**
 * The shared-account fixture (docs/design/residual-splits.md phases 6-7).
 *
 * Two merchants, both owned by the e2e agent, in a month no other spec uses
 * (February 2027):
 *
 *   * SHARED -- a live share, agent signs 40 / agent2 partners 10, from
 *     February 2027, with its shared pair of ledger lines for that month and
 *     an account residual of $1,234.56 at the 50 rate. The payouts are
 *     $493.82 (signer) and $123.46 (partner): distinctive strings, so "the
 *     partner's payout is not on the signer's screen" cannot pass by a
 *     coincidence of digits. agent3 gets an ordinary line in the same month,
 *     so the third rep has a statement of their own to look at.
 *   * ADMIN -- no share, one committed ordinary line for agent in February
 *     (residual $200, rate 50), which the admin card's specs set, end and
 *     cancel shares on and post a correction for.
 *
 * Reset on every call, by MID: history, then every line on any of the three
 * MIDs (adjustments a previous run posted land in whatever month was open
 * then, so they are found by MID, never by period), then the shares, then
 * rebuilt.
 */
export type ShareFixture = {
  sharedMerchantId: number;
  adminMerchantId: number;
  shareId: number;
};

export const SHARE_FIXTURE = {
  period: "2027-02",
  monthName: "February 2027",
  shared: { mid: "E2E-SHARE-1", dba: "E2E Shared Diner" },
  admin: { mid: "E2E-SHARE-2", dba: "E2E Share Admin Co" },
  third: { mid: "E2E-SHARE-3", dba: "E2E Third Rep Cafe" },
  /** The partner's own ordinary line in the same month: what makes the
   *  partner's group a MIX, which is the case the bulk split's filter is for. */
  partnerOwn: { mid: "E2E-SHARE-4", dba: "E2E Partner Own Cafe" },
  signerPct: 40,
  partnerPct: 10,
  accountResidual: 1234.56,
  signerResidual: 987.65,
  partnerResidual: 246.91,
  signerPayout: "$493.82",
  partnerPayout: "$123.46",
} as const;

function serviceClient(): SupabaseClient {
  const { apiUrl, serviceKey } = localStackConfig();
  return createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function ensureShareFixture(
  db: SupabaseClient,
  ids: Record<PersonaKey, string>,
): Promise<ShareFixture> {
  const f = SHARE_FIXTURE;
  const period = firstOfMonth(f.period);
  const mids = [f.shared.mid, f.admin.mid, f.third.mid, f.partnerOwn.mid];

  const { data: oldLines } = await db.from("rep_payout_rows").select("id").in("mid", mids);
  const oldIds = (oldLines ?? []).map((row) => row.id as number);
  if (oldIds.length > 0) {
    await db.from("rep_payout_row_history").delete().in("row_id", oldIds);
    const { error } = await db.from("rep_payout_rows").delete().in("id", oldIds);
    if (error) throw new Error(`share fixture lines: ${error.message}`);
  }

  const merchantIds: number[] = [];
  for (const m of [f.shared, f.admin]) {
    let { data: existing } = await db
      .from("merchants")
      .select("id, split_agent_pct")
      .eq("mid", m.mid)
      .maybeSingle();
    // One made by a run from before 20261030160000 has no rate, and its rate
    // can no longer be written directly (set_merchant_split only, which needs
    // an admin's session): make it again. Its lines went above; its shares now.
    if (existing && existing.split_agent_pct === null) {
      await db.from("merchant_rep_shares").delete().eq("merchant_id", existing.id);
      const { error } = await db.from("merchants").delete().eq("id", existing.id);
      if (error) throw new Error(`share fixture old merchant: ${error.message}`);
      existing = null;
    }
    let id = existing?.id as number | undefined;
    if (id === undefined) {
      // Rate 50, so the 40 + 10 share totals the merchant's rate
      // (set_merchant_rep_share's rule since 20261030160000).
      const { data: created, error } = await db
        .from("merchants")
        .insert({
          agent_id: ids.agent, mid: m.mid, dba: m.dba, status: "active", city: "Nashville", state: "TN",
          split_agent_pct: 50, split_company_pct: 50,
        })
        .select("id")
        .single();
      if (error || !created) throw new Error(`share fixture merchant: ${error?.message}`);
      id = created.id as number;
    }
    // The share first: a merchant with a live share cannot be moved
    // (20261030160000), and a rerun may find it owned by someone else.
    const { error: shareError } = await db.from("merchant_rep_shares").delete().eq("merchant_id", id);
    if (shareError) throw new Error(`share fixture shares: ${shareError.message}`);
    if (existing) {
      const { error: moveError } = await db.from("merchants").update({ agent_id: ids.agent, dba: m.dba }).eq("id", id);
      if (moveError) throw new Error(`share fixture merchant: ${moveError.message}`);
    }
    merchantIds.push(id);
  }
  const [sharedMerchantId, adminMerchantId] = merchantIds;

  const { data: share, error: shareError } = await db
    .from("merchant_rep_shares")
    .insert({
      merchant_id: sharedMerchantId,
      primary_agent_id: ids.agent,
      secondary_agent_id: ids.agent2,
      primary_rep_pct: f.signerPct,
      secondary_rep_pct: f.partnerPct,
      effective_from: period,
    })
    .select("id")
    .single();
  if (shareError || !share) throw new Error(`share fixture share: ${shareError?.message}`);

  const pair = [
    { agent_id: ids.agent, share_role: "primary", residual_income: f.signerResidual },
    { agent_id: ids.agent2, share_role: "secondary", residual_income: f.partnerResidual },
  ].map((line) => ({
    ...line,
    period,
    mid: f.shared.mid,
    merchant_name: f.shared.dba,
    merchant_id: sharedMerchantId,
    rep_split_pct: 50,
    rep_share_id: share.id,
    primary_rep_pct: f.signerPct,
    secondary_rep_pct: f.partnerPct,
    account_residual_income: f.accountResidual,
    // Volume only on the signer's line (design Q4): counted once.
    ...(line.share_role === "primary"
      ? { volume: 41000, average_ticket: 41, total_cost: 820 }
      : {}),
  }));
  const { error: linesError } = await db.from("rep_payout_rows").insert([
    ...pair,
    {
      agent_id: ids.agent, period, mid: f.admin.mid, merchant_name: f.admin.dba,
      merchant_id: adminMerchantId, volume: 9000, average_ticket: 30, total_cost: 150,
      residual_income: 200, rep_split_pct: 50,
    },
    {
      agent_id: ids.agent2, period, mid: f.partnerOwn.mid, merchant_name: f.partnerOwn.dba,
      volume: 5000, average_ticket: 20, total_cost: 90,
      residual_income: 100, rep_split_pct: 50,
    },
    {
      agent_id: ids.agent3, period, mid: f.third.mid, merchant_name: f.third.dba,
      volume: 7000, average_ticket: 25, total_cost: 120,
      residual_income: 300, rep_split_pct: 50,
    },
  ]);
  if (linesError) throw new Error(`share fixture ledger: ${linesError.message}`);

  return { sharedMerchantId, adminMerchantId, shareId: share.id as number };
}

/**
 * The month post_share_correction() would post into right now, computed the
 * way share_correction_posting_period() does (the month after the latest
 * import line anywhere), read as the service role. The specs cross-read the
 * page's confirmation against THIS rather than a constant: other specs and
 * the live suite commit months, so the answer moves.
 */
export async function expectedPostingPeriod(): Promise<string> {
  const { data, error } = await serviceClient()
    .from("rep_payout_rows")
    .select("period")
    .eq("line_kind", "import")
    .order("period", { ascending: false })
    .limit(1)
    .single();
  if (error || !data) throw new Error(`latest import month: ${error?.message}`);
  const [year, month] = (data.period as string).split("-").map(Number);
  return month === 12
    ? `${year + 1}-01-01`
    : `${year}-${String(month + 1).padStart(2, "0")}-01`;
}

export type AdjustmentLine = {
  agent_id: string;
  period: string;
  adjustment_amount: number;
  adjusts_period: string;
};

/** Adjustment lines on a MID, as the service role, largest amount first. */
export async function adjustmentLines(mid: string): Promise<AdjustmentLine[]> {
  const { data, error } = await serviceClient()
    .from("rep_payout_rows")
    .select("agent_id, period, adjustment_amount, adjusts_period")
    .eq("mid", mid)
    .eq("line_kind", "adjustment")
    .order("adjustment_amount", { ascending: false });
  if (error) throw new Error(`adjustments: ${error.message}`);
  return (data ?? []).map((row) => ({
    agent_id: row.agent_id as string,
    period: row.period as string,
    adjustment_amount: Number(row.adjustment_amount),
    adjusts_period: row.adjusts_period as string,
  }));
}

/**
 * Removes the adjustment lines a spec posted on a MID. They land in the next
 * open month, which no seed clears by period, and would otherwise sit on the
 * agents' /payouts list as a stray future month until the next seed.
 */
export async function clearAdjustments(mid: string): Promise<void> {
  const { error } = await serviceClient()
    .from("rep_payout_rows")
    .delete()
    .eq("mid", mid)
    .eq("line_kind", "adjustment");
  if (error) throw new Error(`clear adjustments: ${error.message}`);
}

export type ShareRowSnapshot = {
  primary_rep_pct: number;
  secondary_rep_pct: number;
  effective_from: string;
  effective_to: string | null;
};

/** The shares on a merchant, as the service role, oldest first. */
export async function sharesOn(merchantId: number): Promise<ShareRowSnapshot[]> {
  const { data, error } = await serviceClient()
    .from("merchant_rep_shares")
    .select("primary_rep_pct, secondary_rep_pct, effective_from, effective_to")
    .eq("merchant_id", merchantId)
    .order("id");
  if (error) throw new Error(`shares: ${error.message}`);
  return (data ?? []).map((row) => ({
    primary_rep_pct: Number(row.primary_rep_pct),
    secondary_rep_pct: Number(row.secondary_rep_pct),
    effective_from: row.effective_from as string,
    effective_to: (row.effective_to as string | null) ?? null,
  }));
}

/**
 * Sets a persona's accounts_in_city() count for the rolling hour: clears their
 * `accounts_in_city:*` audit rows, then writes `used` fresh ones.
 *
 * Every city search writes one of those rows and a rep gets 30 an hour
 * (20261023120000), counted from the rows themselves. The local stack keeps
 * them between runs, so without this the second e2e run inside an hour would
 * find the agent already at the limit. Service role, because audit_log grants
 * `authenticated` SELECT only and no policy lets a rep read it.
 */
export async function setCitySearchCount(persona: PersonaKey, used: number): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error: lookup } = await db
    .from("profiles")
    .select("id")
    .eq("email", PERSONAS[persona].email)
    .single();
  if (lookup || !profile) throw new Error(`no profile for ${persona}: ${lookup?.message}`);
  const { error: cleared } = await db
    .from("audit_log")
    .delete()
    .eq("actor_id", profile.id)
    .like("action", "accounts_in_city:%");
  if (cleared) throw cleared;
  if (used === 0) return;
  const { error: filled } = await db.from("audit_log").insert(
    Array.from({ length: used }, () => ({
      actor_id: profile.id,
      action: "accounts_in_city:1",
      table_name: "merchants",
    })),
  );
  if (filled) throw filled;
}

/**
 * Phase 4 (docs/design/intake-and-reports.md §6): what pre_app_missing_fields()
 * returns for a pre-app, and what submit_pre_app() says, both AS THE AGENT
 * persona -- the function's caller guard admits the owner or an admin, never
 * the service role. Signed in with the publishable key, persistSession false
 * and no signOut (the stampAdminTimelineEdits note: a global signOut would
 * revoke the session auth.setup.ts stored).
 */
async function agentSession(): Promise<SupabaseClient> {
  const { apiUrl, publishableKey } = publicStackConfig();
  const asAgent = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await asAgent.auth.signInWithPassword({
    email: PERSONAS.agent.email,
    password: E2E_PASSWORD,
  });
  if (error) throw new Error(`agent sign-in: ${error.message}`);
  return asAgent;
}

export type MissingItem = { code: string; step: string; label: string; owner_id?: number };

export async function missingFieldsAsAgent(preAppId: number): Promise<MissingItem[]> {
  const asAgent = await agentSession();
  const { data, error } = await asAgent.rpc("pre_app_missing_fields", {
    pre_app_id_input: preAppId,
  });
  if (error) throw new Error(`pre_app_missing_fields: ${error.message}`);
  return data as MissingItem[];
}

/** submit_pre_app() as the agent: null on success, else its error. */
export async function submitAsAgent(
  preAppId: number,
): Promise<{ message: string; details: string | null } | null> {
  const asAgent = await agentSession();
  const { error } = await asAgent.rpc("submit_pre_app", { pre_app_id_input: preAppId });
  return error ? { message: error.message, details: error.details ?? null } : null;
}

/** A persona's profiles.split_rate_pct, read as the service role. */
export async function personaSplitRate(persona: PersonaKey): Promise<number> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("profiles")
    .select("split_rate_pct")
    .eq("email", PERSONAS[persona].email)
    .single();
  if (error || !data) throw new Error(`split rate: ${error?.message}`);
  return Number(data.split_rate_pct);
}

/**
 * Puts a persona's rate back, as the service role (the fixture's own repair,
 * not the app's path: the app writes it only through set_rep_split()).
 */
export async function restorePersonaSplitRate(persona: PersonaKey, rate: number): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db
    .from("profiles")
    .update({ split_rate_pct: rate })
    .eq("email", PERSONAS[persona].email);
  if (error) throw new Error(`restore split rate: ${error.message}`);
}

/** The DBA of the phase 5 reveal spec's draft, so the next run can find and clear it. */
export const SECRETS_DRAFT_PREFIX = "E2E Secrets Draft";

/**
 * Phase 5 (docs/design/intake-and-reports.md §1.E): a DRAFT pre-app in the
 * `agent` persona's book with every secret on file -- one owner SSN, routing
 * and account, the RP password and an EIN -- written the only way a secret is
 * ever written, through submit-pre-app-secrets as the rep. Earlier drafts from
 * this helper are deleted first, with the audit rows that name them.
 *
 * The values are numbers no real holder has (EIN prefix 07 is unassigned;
 * the SSN is in a range the SSA issues but chosen for its distinct digits).
 */
export const SECRETS_FIXTURE = {
  ownerName: "E2E Secrets Owner",
  ssn: "234-56-7813",
  // Not 021000021: that is the routing input placeholder, so it is in every
  // secrets-step page by design and a "nowhere in the HTML" check would trip.
  routing: "011401533",
  account: "000555123498",
  rpPassword: "e2e-rp-Pw-8842",
  ein: "07-2468135",
} as const;

/**
 * Deletes every draft secretsPreApp() made (the secrets cascade with the
 * pre-app), and the audit rows that name them. Called before each new one and
 * from the spec's afterAll, so no secrets-bearing draft outlives the run.
 */
export async function clearSecretsDrafts(): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: old } = await db
    .from("pre_apps")
    .select("id")
    .like("dba_name", `${SECRETS_DRAFT_PREFIX}%`);
  const oldIds = (old ?? []).map((row) => String(row.id));
  if (oldIds.length === 0) return;
  const { error: clearError } = await db
    .from("pre_apps")
    .delete()
    .like("dba_name", `${SECRETS_DRAFT_PREFIX}%`);
  if (clearError) throw new Error(`clear secrets drafts: ${clearError.message}`);
  await db.from("audit_log").delete().eq("table_name", "pre_apps").in("row_id", oldIds);
}

export async function secretsPreApp(): Promise<{ id: number; ownerId: number }> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: agent, error: agentError } = await db
    .from("profiles")
    .select("id")
    .eq("email", PERSONAS.agent.email)
    .single();
  if (agentError || !agent) throw new Error(`agent profile: ${agentError?.message}`);

  await clearSecretsDrafts();

  const { data: preApp, error } = await db
    .from("pre_apps")
    .insert({
      agent_id: agent.id,
      dba_name: `${SECRETS_DRAFT_PREFIX} ${Date.now()}`,
      legal_business_name: `${SECRETS_DRAFT_PREFIX} LLC`,
      city: "Nashville",
      state: "TN",
      ein_type: "EIN",
    })
    .select("id")
    .single();
  if (error || !preApp) throw new Error(`secrets draft: ${error?.message}`);
  const { data: owner, error: ownerError } = await db
    .from("pre_app_owners")
    .insert({ pre_app_id: preApp.id, owner_name: SECRETS_FIXTURE.ownerName, percent_owned: 100 })
    .select("id")
    .single();
  if (ownerError || !owner) throw new Error(`secrets owner: ${ownerError?.message}`);

  const asAgent = await agentSession();
  const { error: writeError } = await asAgent.functions.invoke("submit-pre-app-secrets", {
    body: {
      secrets: [
        { kind: "owner_ssn", pre_app_owner_id: owner.id, ssn: SECRETS_FIXTURE.ssn },
        {
          kind: "banking",
          pre_app_id: preApp.id,
          aba_routing: SECRETS_FIXTURE.routing,
          account_number: SECRETS_FIXTURE.account,
        },
        { kind: "terminal", pre_app_id: preApp.id, rp_password: SECRETS_FIXTURE.rpPassword },
        { kind: "tax_id", pre_app_id: preApp.id, tax_id_type: "EIN", tax_id: SECRETS_FIXTURE.ein },
      ],
    },
  });
  if (writeError) throw new Error(`submit-pre-app-secrets: ${writeError.message}`);
  return { id: preApp.id as number, ownerId: owner.id as number };
}

/** The reveal audit rows naming one pre-app, oldest first, read as the service role. */
export async function revealAuditRows(
  preAppId: number,
): Promise<{ actor_id: string; action: string }[]> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("audit_log")
    .select("actor_id, action")
    .eq("table_name", "pre_apps")
    .eq("row_id", String(preAppId))
    .like("action", "read_pre_app_secrets:reveal:%")
    .order("id");
  if (error) throw new Error(`reveal audit rows: ${error.message}`);
  return (data ?? []) as { actor_id: string; action: string }[];
}

/**
 * Clears the e2e admin's reveal rows, so the 30-an-hour limit
 * (record_pre_app_secret_reveal, 20261028140000) never trips across runs.
 */
export async function clearAdminReveals(): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: admin } = await db
    .from("profiles")
    .select("id")
    .eq("email", PERSONAS.admin.email)
    .single();
  if (!admin) return;
  await db
    .from("audit_log")
    .delete()
    .eq("actor_id", admin.id)
    .like("action", "read_pre_app_secrets:reveal:%");
}

/**
 * The merchant bulk import (phase 14 of docs/design/intake-and-reports.md).
 * A rep's two identity names, read as the service role, and set the only way
 * the app can: set_rep_identity() as the e2e admin (no signOut, for the reason
 * stampAdminTimelineEdits gives).
 */
export async function repIdentity(
  persona: PersonaKey,
): Promise<{ id: string; legal_name: string | null; llc_legal_name: string | null }> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("profiles")
    .select("id, legal_name, llc_legal_name")
    .eq("email", PERSONAS[persona].email)
    .single();
  if (error || !data) throw new Error(`profile ${persona}: ${error?.message}`);
  return data;
}

export async function setRepIdentity(
  persona: PersonaKey,
  legalName: string | null,
  llcLegalName: string | null,
): Promise<void> {
  const { id } = await repIdentity(persona);
  const { apiUrl, publishableKey } = publicStackConfig();
  const asAdmin = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await asAdmin.auth.signInWithPassword({
    email: PERSONAS.admin.email,
    password: E2E_PASSWORD,
  });
  if (signInError) throw new Error(`admin sign-in: ${signInError.message}`);
  const { error } = await asAdmin.rpc("set_rep_identity", {
    user_id: id,
    legal_name: legalName,
    llc_legal_name: llcLegalName,
  });
  if (error) throw new Error(`set_rep_identity: ${error.message}`);
}

/**
 * Removes what an e2e merchant import made: its merchants by MID prefix, and
 * its batches still in review abandoned. A committed batch stays (no role may
 * delete one from here); its rows hold only this spec's invented values.
 */
export async function clearMerchantImport(fileNamePrefix: string, midPrefix: string): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // By prefix, not by this run's values: Playwright re-imports a spec after a
  // failed test, so a leftover from an earlier stamp must go too.
  const { error } = await db.from("merchants").delete().like("mid", `${midPrefix}%`);
  if (error) throw new Error(`clear imported merchants: ${error.message}`);
  await db
    .from("merchant_import_batches")
    .update({ status: "abandoned" })
    .like("file_name", `${fileNamePrefix}%`)
    .eq("status", "review");
}

/**
 * The merchants-list paging fixture (docs/design/merchants-and-dashboard.md,
 * phase 1a): thirty merchants in agent2's book at a rate nothing else in
 * the seed uses, so `?split_min=12.34&split_max=12.34` isolates exactly
 * them and the spec can assert real counts, page boundaries and orders
 * without depending on whatever else the database holds.
 *
 * MIDs `E2EPG001`..`E2EPG030` (letters and digits, within the 6-20 rule)
 * and DBAs that sort differently from the MIDs: the DBA runs backwards
 * ("E2E Paging 30" is MID 001), so a test reading the order can tell the two
 * sorts apart. Added dates step back one day each, so "newest first" is
 * MID 001 first. Recreated whole each time: deleted (with the audit rows the
 * service-role writes leave, actor null) and inserted.
 */
export const PAGING_FIXTURE = {
  count: 30,
  rate: 12.34,
  midPrefix: "E2EPG",
  dbaPrefix: "E2E Paging",
} as const;

export function pagingMid(n: number): string {
  return `${PAGING_FIXTURE.midPrefix}${String(n).padStart(3, "0")}`;
}

export function pagingDba(n: number): string {
  return `${PAGING_FIXTURE.dbaPrefix} ${String(PAGING_FIXTURE.count + 1 - n).padStart(2, "0")}`;
}

export async function seedPagingMerchants(): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  await clearPagingMerchants();
  const { data: owner, error: ownerError } = await db
    .from("profiles")
    .select("id")
    .eq("email", PERSONAS.agent2.email)
    .single();
  if (ownerError || !owner) throw new Error(`agent2 profile: ${ownerError?.message}`);
  const today = new Date();
  const rows = Array.from({ length: PAGING_FIXTURE.count }, (_, index) => {
    const n = index + 1;
    const added = new Date(today);
    added.setUTCDate(added.getUTCDate() - n);
    return {
      agent_id: owner.id as string,
      mid: pagingMid(n),
      dba: pagingDba(n),
      legal_business_name: `${pagingDba(n)} LLC`,
      status: "active",
      processor: "TSYS",
      split_agent_pct: PAGING_FIXTURE.rate,
      split_company_pct: 100 - PAGING_FIXTURE.rate,
      city: "Nashville",
      state: "TN",
      date_added: added.toISOString().slice(0, 10),
    };
  });
  const { error } = await db.from("merchants").insert(rows);
  if (error) throw new Error(`paging merchants: ${error.message}`);
}

export async function clearPagingMerchants(): Promise<void> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db
    .from("merchants")
    .select("id")
    .like("mid", `${PAGING_FIXTURE.midPrefix}%`);
  if (error) throw new Error(`paging merchants: ${error.message}`);
  const ids = (data ?? []).map((row) => row.id as number);
  if (ids.length === 0) return;
  const { error: deleteError } = await db.from("merchants").delete().in("id", ids);
  if (deleteError) throw new Error(`paging merchants delete: ${deleteError.message}`);
  const { error: auditError } = await db
    .from("audit_log")
    .delete()
    .eq("table_name", "merchants")
    .in("row_id", ids.map(String));
  if (auditError) throw new Error(`paging merchants audit rows: ${auditError.message}`);
}

/**
 * The merchants list's bulk actions (phases 1b/1c of
 * docs/design/merchants-and-dashboard.md): five merchants of agent2's at a
 * rate nothing else uses, with MIDs that START with zeros (the export must
 * keep them), and the third carrying a live override so a move preview has a
 * refusal to show. LIMIT_FIXTURE is 201 more at another unique rate, for the
 * "more than 200" state of the bar. Recreated whole each time.
 */
export const BULK_FIXTURE = {
  count: 5,
  rate: 13.57,
  midPrefix: "00E2EBK",
  dbaPrefix: "E2E Bulk",
  overrideIndex: 3,
} as const;

export const LIMIT_FIXTURE = { count: 201, rate: 14.68, midPrefix: "00E2ELM", dbaPrefix: "E2E Limit" } as const;

export function bulkMid(n: number): string {
  return `${BULK_FIXTURE.midPrefix}${String(n).padStart(2, "0")}`;
}

async function clearMerchantsByMidPrefix(prefix: string): Promise<void> {
  const db = serviceClient();
  const { data, error } = await db.from("merchants").select("id").like("mid", `${prefix}%`);
  if (error) throw new Error(`clear ${prefix}: ${error.message}`);
  const ids = (data ?? []).map((row) => row.id as number);
  if (ids.length === 0) return;
  const { error: overrideError } = await db.from("merchant_overrides").delete().in("merchant_id", ids);
  if (overrideError) throw new Error(`clear ${prefix} overrides: ${overrideError.message}`);
  const { error: deleteError } = await db.from("merchants").delete().in("id", ids);
  if (deleteError) throw new Error(`clear ${prefix}: ${deleteError.message}`);
  const { error: auditError } = await db.from("audit_log").delete()
    .in("table_name", ["merchants", "merchant_overrides"]).in("row_id", ids.map(String));
  if (auditError) throw new Error(`clear ${prefix} audit rows: ${auditError.message}`);
}

async function insertFixtureMerchants(
  fixture: { count: number; rate: number; midPrefix: string; dbaPrefix: string },
  pad: number,
): Promise<number[]> {
  const db = serviceClient();
  const { data: owner, error: ownerError } = await db.from("profiles").select("id")
    .eq("email", PERSONAS.agent2.email).single();
  if (ownerError || !owner) throw new Error(`agent2 profile: ${ownerError?.message}`);
  const rows = Array.from({ length: fixture.count }, (_, index) => {
    const n = String(index + 1).padStart(pad, "0");
    return {
      agent_id: owner.id as string, mid: `${fixture.midPrefix}${n}`, dba: `${fixture.dbaPrefix} ${n}`,
      legal_business_name: `${fixture.dbaPrefix} ${n} LLC`, status: "active", processor: "TSYS",
      split_agent_pct: fixture.rate, split_company_pct: 100 - fixture.rate, city: "Nashville", state: "TN",
    };
  });
  const { data, error } = await db.from("merchants").insert(rows).select("id, mid").order("mid");
  if (error) throw new Error(`${fixture.dbaPrefix} merchants: ${error.message}`);
  return (data ?? []).map((row) => row.id as number);
}

/** Seeds BULK_FIXTURE (with its override) and returns the ids in MID order. */
export async function seedBulkMerchants(): Promise<number[]> {
  await clearBulkMerchants();
  const ids = await insertFixtureMerchants(BULK_FIXTURE, 2);
  await setOverrideAsAdmin(ids[BULK_FIXTURE.overrideIndex - 1], "agent", 1, "2026-01-01", "company");
  return ids;
}

export async function clearBulkMerchants(): Promise<void> {
  await clearMerchantsByMidPrefix(BULK_FIXTURE.midPrefix);
}

export async function seedLimitMerchants(): Promise<void> {
  await clearLimitMerchants();
  await insertFixtureMerchants(LIMIT_FIXTURE, 3);
}

export async function clearLimitMerchants(): Promise<void> {
  await clearMerchantsByMidPrefix(LIMIT_FIXTURE.midPrefix);
}

/** The bulk fixture's merchants as stored: owner email, status, processor, by MID. */
export async function bulkMerchants(): Promise<
  { mid: string; owner: string; status: string; processor: string | null }[]
> {
  const { data, error } = await serviceClient().from("merchants")
    .select("mid, status, processor, profiles!merchants_agent_id_fkey(email)")
    .like("mid", `${BULK_FIXTURE.midPrefix}%`).order("mid");
  if (error) throw new Error(`bulk merchants: ${error.message}`);
  return (data ?? []).map((row) => ({
    mid: row.mid as string,
    owner: (row.profiles as unknown as { email: string }).email,
    status: row.status as string,
    processor: (row.processor as string | null) ?? null,
  }));
}

/** audit_log rows of one action on the bulk fixture's merchants. */
export async function bulkAudits(action: string): Promise<{ row_id: string; detail: string | null }[]> {
  const db = serviceClient();
  const { data: merchants } = await db.from("merchants").select("id").like("mid", `${BULK_FIXTURE.midPrefix}%`);
  const ids = (merchants ?? []).map((row) => String(row.id));
  const { data, error } = await db.from("audit_log").select("row_id, detail")
    .eq("action", action).eq("table_name", "merchants").in("row_id", ids).order("id");
  if (error) throw new Error(`bulk audits: ${error.message}`);
  return (data ?? []) as { row_id: string; detail: string | null }[];
}

/**
 * The dashboard lead board (phases 3a/3b of
 * docs/design/merchants-and-dashboard.md). agent's leads: one each in New,
 * Contacted and Qualified, plus 22 in Nurturing (one more page than the
 * board's 20); agent2's: one in New. DBAs start with BOARD_FIXTURE.prefix so
 * the specs can find and clear them; the "Moved to Lost" notes the specs
 * write on them are cleared with them. Recreated whole each time.
 */
export const BOARD_FIXTURE = {
  prefix: "E2E Board",
  agent: { new: "E2E Board New", contacted: "E2E Board Contacted", qualified: "E2E Board Qualified" },
  agent2: "E2E Board Other Rep",
  nurturing: 22,
} as const;

export async function clearBoardLeads(): Promise<void> {
  const db = serviceClient();
  const { data, error } = await db.from("leads").select("id").like("dba", `${BOARD_FIXTURE.prefix}%`);
  if (error) throw new Error(`board leads: ${error.message}`);
  const ids = (data ?? []).map((row) => row.id as number);
  if (ids.length === 0) return;
  const { error: notesError } = await db.from("notes").delete().eq("owner_type", "lead").in("owner_id", ids);
  if (notesError) throw new Error(`board notes: ${notesError.message}`);
  const { error: deleteError } = await db.from("leads").delete().in("id", ids);
  if (deleteError) throw new Error(`board leads delete: ${deleteError.message}`);
  await db.from("audit_log").delete().in("table_name", ["leads", "notes"]).in("row_id", ids.map(String));
}

export async function seedBoardLeads(): Promise<void> {
  await clearBoardLeads();
  const db = serviceClient();
  const { data: people, error: peopleError } = await db.from("profiles").select("id, email")
    .in("email", [PERSONAS.agent.email, PERSONAS.agent2.email]);
  if (peopleError || (people ?? []).length !== 2) throw new Error(`board personas: ${peopleError?.message}`);
  const idOf = (email: string) => people!.find((p) => p.email === email)!.id as string;
  const agent = idOf(PERSONAS.agent.email);
  const agent2 = idOf(PERSONAS.agent2.email);
  const rows = [
    { agent_id: agent, dba: BOARD_FIXTURE.agent.new, contact_name: "Nia New", status: "new" },
    { agent_id: agent, dba: BOARD_FIXTURE.agent.contacted, contact_name: "Cal Contacted", status: "contacted" },
    { agent_id: agent, dba: BOARD_FIXTURE.agent.qualified, contact_name: "Quin Qualified", status: "qualified" },
    { agent_id: agent2, dba: BOARD_FIXTURE.agent2, contact_name: "Otto Other", status: "new" },
    ...Array.from({ length: BOARD_FIXTURE.nurturing }, (_, i) => ({
      agent_id: agent,
      dba: `${BOARD_FIXTURE.prefix} Nurture ${String(i + 1).padStart(2, "0")}`,
      contact_name: null,
      status: "nurturing",
    })),
  ];
  const { error } = await db.from("leads").insert(rows);
  if (error) throw new Error(`board leads: ${error.message}`);
}

/** A board lead's stored stage and Lost reason, by DBA. */
export async function boardLead(dba: string): Promise<{ id: number; status: string; lost_reason: string | null }> {
  const { data, error } = await serviceClient().from("leads").select("id, status, lost_reason").eq("dba", dba).single();
  if (error || !data) throw new Error(`board lead ${dba}: ${error?.message}`);
  return data as { id: number; status: string; lost_reason: string | null };
}

/** Changes a lead's stage behind the board's back (a second session). */
export async function setBoardLeadStatus(dba: string, status: string): Promise<void> {
  const { error } = await serviceClient().from("leads").update({ status }).eq("dba", dba);
  if (error) throw new Error(`board lead ${dba}: ${error.message}`);
}

/** A persona's profile id, by email. */
export async function personaProfileId(key: PersonaKey): Promise<string> {
  const { data, error } = await serviceClient().from("profiles").select("id").eq("email", PERSONAS[key].email).single();
  if (error || !data) throw new Error(`persona ${key}: ${error?.message}`);
  return data.id as string;
}

/**
 * The "Moved to Lost" notes on a board lead, with the lead's own agent_id.
 * Since 20261218150714 the note is always in the LEAD's book (agent_id) and
 * names the person who moved it (created_by).
 */
export async function lostNotes(
  dba: string,
): Promise<{ body: string; agent_id: string; created_by: string; lead_agent_id: string }[]> {
  const { id } = await boardLead(dba);
  const { data: lead } = await serviceClient().from("leads").select("agent_id").eq("id", id).single();
  const { data } = await serviceClient().from("notes").select("body, agent_id, created_by")
    .eq("owner_type", "lead").eq("owner_id", id).like("body", "Moved to Lost:%");
  return ((data ?? []) as { body: string; agent_id: string; created_by: string }[]).map((n) => ({
    ...n,
    lead_agent_id: lead?.agent_id as string,
  }));
}

/**
 * The override-heavy month for the payout month page redesign (Part B of the
 * 30 Nov 2026 UI cleanup, docs/design/payouts-month-page.md): one month that
 * holds nothing else, so every figure the page shows is this fixture's and is
 * the same on every run.
 *
 *   * HEAVY_FIXTURE.overrides merchants owned by the agent, each with a 5%
 *     override to agent3: odd ones company-funded (a credit only), even ones
 *     owner-funded (a debit on the agent and a credit on agent3). The last is
 *     a clawback month (negative residual), so its lines flip sign.
 *   * A shared merchant (agent signs, agent2 partners) with no override.
 *   * One merchant of agent2's and one of agent3's, so the recipient has
 *     merchant lines next to the 80+ credits.
 *   * A second processor's file for agent2, three lines, marked paid.
 *   * After both commits, the funding of one override changes, so the first
 *     processor-month needs a replace (override_funding_pending).
 *
 * The month is the oldest in the import window with no batch and no ledger
 * line at all. Reruns clear their own first, by file name and MID prefix.
 */
export const HEAVY_FIXTURE = {
  prefix: "E2E-HEAVY",
  overrides: 86,
  pct: 5,
  open: { processor: "Square", file: "e2e-heavy-open.xlsx" },
  paid: { processor: "PayBright", file: "e2e-heavy-paid.xlsx" },
} as const;

export type HeavyFixture = {
  period: string;
  ids: { admin: string; agent: string; agent2: string; agent3: string };
  openBatchId: number;
  paidBatchId: number;
};

const heavyResidual = (i: number) => Math.round((100 + i * 7.13) * 100) / 100;

async function heavyMonth(db: SupabaseClient): Promise<string> {
  const [{ data: batches, error: batchError }, { data: lines, error: lineError }] = await Promise.all([
    db.from("rep_payout_batches").select("period"),
    db.from("rep_payout_rows").select("period"),
  ]);
  if (batchError || lineError) throw new Error(`heavy month: ${(batchError ?? lineError)!.message}`);
  const used = new Set([...(batches ?? []), ...(lines ?? [])].map((r) => r.period as string));
  const now = new Date();
  for (let back = 24; back >= 0; back -= 1) {
    const index = now.getUTCFullYear() * 12 + now.getUTCMonth() - back;
    const year = Math.floor(index / 12);
    const period = `${year}-${String(index - year * 12 + 1).padStart(2, "0")}-01`;
    if (!used.has(period)) return period;
  }
  throw new Error("no empty month in the import window for the heavy fixture");
}

async function heavyAdminSession(): Promise<SupabaseClient> {
  const { apiUrl, publishableKey } = publicStackConfig();
  const asAdmin = createClient(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await asAdmin.auth.signInWithPassword({ email: PERSONAS.admin.email, password: E2E_PASSWORD });
  if (error) throw new Error(`heavy fixture sign-in: ${error.message}`);
  return asAdmin;
}

/** Removes an earlier run of the heavy fixture: reopens its paid month, then its batches, lines and merchants. */
export async function clearHeavyFixture(): Promise<void> {
  const db = serviceClient();
  const f = HEAVY_FIXTURE;
  const { data: old } = await db.from("rep_payout_batches").select("period, processor").eq("file_name", f.paid.file);
  const { data: closed } = await db.from("payout_period_closures").select("period, processor");
  const paid = (old ?? []).filter((b) =>
    (closed ?? []).some((c) => c.period === b.period && c.processor === b.processor));
  if (paid.length > 0) {
    const asAdmin = await heavyAdminSession();
    for (const month of paid) {
      const { error } = await asAdmin.rpc("reopen_payout_period", {
        period_input: month.period,
        processor_input: month.processor,
        reason_input: "e2e cleanup: reopening the heavy fixture's own month",
      });
      if (error) throw new Error(`heavy reopen: ${error.message}`);
    }
  }
  await clearBatchesNamed(db, f.open.file);
  await clearBatchesNamed(db, f.paid.file, f.prefix);
}

export async function createHeavyFixture(): Promise<HeavyFixture> {
  const db = serviceClient();
  const f = HEAVY_FIXTURE;
  await clearHeavyFixture();

  const { data: reps, error: repsError } = await db
    .from("profiles")
    .select("id, email")
    .in("email", [PERSONAS.admin.email, PERSONAS.agent.email, PERSONAS.agent2.email, PERSONAS.agent3.email]);
  if (repsError || (reps ?? []).length !== 4) {
    throw new Error(`heavy fixture reps: ${repsError?.message ?? "personas missing; run seedE2E() first"}`);
  }
  const idOf = (address: string) => reps!.find((rep) => rep.email === address)!.id as string;
  const ids = {
    admin: idOf(PERSONAS.admin.email),
    agent: idOf(PERSONAS.agent.email),
    agent2: idOf(PERSONAS.agent2.email),
    agent3: idOf(PERSONAS.agent3.email),
  };
  const period = await heavyMonth(db);
  const asAdmin = await heavyAdminSession();

  type Staged = { agent: string; mid: string; dba: string; merchantId: number; volume: number; residual: number };
  const add = async (list: Staged[], agent: string, tag: string, volume: number, residual: number) => {
    const mid = `${f.prefix}-${tag}`;
    const dba = `E2E Heavy ${tag}`;
    const merchantId = await fixtureMerchant(db, agent, mid, dba);
    list.push({ agent, mid, dba, merchantId, volume, residual });
    return merchantId;
  };

  const open: Staged[] = [];
  const overrideMerchants: number[] = [];
  for (let i = 1; i <= f.overrides; i += 1) {
    const clawback = i === f.overrides;
    const tag = clawback ? "CLAWBACK" : `OVR-${String(i).padStart(3, "0")}`;
    const merchantId = await add(
      open, ids.agent, tag,
      clawback ? 4000 : 10000 + i * 250,
      clawback ? -42.17 : heavyResidual(i),
    );
    const { error } = await asAdmin.rpc("set_merchant_override", {
      merchant_id_input: merchantId,
      recipient_id_input: ids.agent3,
      override_pct_input: f.pct,
      effective_from_input: period,
      funded_by_input: i % 2 === 1 ? "company" : "owner",
    });
    if (error) throw new Error(`heavy set_merchant_override ${tag}: ${error.message}`);
    overrideMerchants.push(merchantId);
  }

  const sharedId = await add(open, ids.agent, "SHARED", 75000, 1234.56);
  const { error: shareError } = await db.from("merchant_rep_shares").insert({
    merchant_id: sharedId,
    primary_agent_id: ids.agent,
    secondary_agent_id: ids.agent2,
    primary_rep_pct: 40,
    secondary_rep_pct: 10,
    effective_from: period,
  });
  if (shareError) throw new Error(`heavy share: ${shareError.message}`);
  await add(open, ids.agent2, "A2-OWN", 20000, 321.09);
  await add(open, ids.agent3, "A3-OWN", 9000, 77.77);

  const paidLines: Staged[] = [];
  await add(paidLines, ids.agent2, "PAID-1", 5000, 50.5);
  await add(paidLines, ids.agent2, "PAID-2", 6000, 60.6);
  await add(paidLines, ids.agent2, "PAID-3", 7000, 70.7);

  const commit = async (processor: string, file: string, lines: Staged[]): Promise<number> => {
    const { data: batch, error: batchError } = await db
      .from("rep_payout_batches")
      .insert({ imported_by: ids.admin, file_key: `e2e/${file}`, file_name: file, status: "review", processor, period })
      .select("id")
      .single();
    if (batchError || !batch) throw new Error(`heavy batch: ${batchError?.message ?? "no row"}`);
    const batchId = batch.id as number;
    const { error: rowsError } = await db.from("rep_payout_import_rows").insert(
      lines.map((line, index) => ({
        batch_id: batchId,
        period,
        processor_raw: processor,
        income_type_raw: "Residuals",
        row_number: index + 2,
        agent_id: line.agent,
        mid_raw: line.mid,
        merchant_name_raw: line.dba,
        merchant_id: line.merchantId,
        volume: line.volume,
        residual_income: line.residual,
      })),
    );
    if (rowsError) throw new Error(`heavy staging: ${rowsError.message}`);
    const { error } = await asAdmin.rpc("commit_residual_import_v3", { batch_id_input: batchId, confirmed_input: [] });
    if (error) throw new Error(`heavy commit ${processor}: ${error.message}`);
    return batchId;
  };

  const openBatchId = await commit(f.open.processor, f.open.file, open);
  const paidBatchId = await commit(f.paid.processor, f.paid.file, paidLines);

  const monthName = new Date(`${period}T00:00:00Z`).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  const { error: closeError } = await asAdmin.rpc("close_payout_period", {
    period_input: period,
    processor_input: f.paid.processor,
    confirmation_input: `${f.paid.processor} ${monthName} ${period.slice(0, 4)}`,
  });
  if (closeError) throw new Error(`heavy close: ${closeError.message}`);

  // One override's funding changes after its month was committed: the open
  // month now needs a replace. Nothing on the ledger moves.
  const { data: override, error: overrideError } = await db
    .from("merchant_overrides").select("id").eq("merchant_id", overrideMerchants[1]).single();
  if (overrideError || !override) throw new Error(`heavy override: ${overrideError?.message}`);
  const { error: fundingError } = await asAdmin.rpc("set_merchant_override_funding", {
    override_id_input: override.id,
    funded_by_input: "company",
    reason_input: "e2e heavy fixture: a funding change waiting on a replace",
  });
  if (fundingError) throw new Error(`heavy funding: ${fundingError.message}`);

  return { period: period.slice(0, 7), ids, openBatchId, paidBatchId };
}

/**
 * Part A, "Everyone / My accounts": a merchant, a lead and a ledger line
 * owned by the e2e ADMIN (who has an agent number, so has the switch) and
 * the same three owned by the e2e agent, so "My accounts" has something to
 * hide. The month is far out so it collides with no other spec's.
 */
export const SCOPE_FIXTURE = {
  prefix: "E2E Scope",
  adminMerchant: "E2E Scope Admin Co",
  agentMerchant: "E2E Scope Agent Co",
  adminLead: "E2E Scope Admin Lead",
  agentLead: "E2E Scope Agent Lead",
  midPrefix: "E2ESCOPE",
  period: "2031-01-01",
  /** The admin's line's payout: 123.45 x 50%. */
  adminPayout: "$61.73",
  /** The follow-up: one of each on Pre-apps, Ghost sheets and Support tickets. */
  adminApp: "E2E Scope Admin App",
  agentApp: "E2E Scope Agent App",
  adminSheet: "E2E Scope Admin Sheet",
  agentSheet: "E2E Scope Agent Sheet",
  adminTicket: "E2E Scope Admin Ticket",
  agentTicket: "E2E Scope Agent Ticket",
} as const;

export async function clearScopeFixture(): Promise<void> {
  const db = serviceClient();
  const del = async (table: string, column: string, pattern: string) => {
    const { error } = await db.from(table).delete().like(column, pattern);
    if (error) throw new Error(`scope fixture ${table}: ${error.message}`);
  };
  await del("rep_payout_rows", "mid", `${SCOPE_FIXTURE.midPrefix}%`);
  await del("leads", "dba", `${SCOPE_FIXTURE.prefix}%`);
  await del("pre_apps", "dba_name", `${SCOPE_FIXTURE.prefix}%`);
  await del("ghost_sheets", "dba", `${SCOPE_FIXTURE.prefix}%`);
  await del("support_tickets", "subject", `${SCOPE_FIXTURE.prefix}%`);
  const { data } = await db.from("merchants").select("id").like("dba", `${SCOPE_FIXTURE.prefix}%`);
  const ids = (data ?? []).map((r) => r.id as number);
  if (ids.length > 0) {
    await db.from("audit_log").delete().eq("table_name", "merchants").in("row_id", ids.map(String));
    const { error } = await db.from("merchants").delete().in("id", ids);
    if (error) throw new Error(`scope fixture merchants: ${error.message}`);
  }
}

export async function seedScopeFixture(): Promise<{ adminId: string; agentId: string }> {
  await clearScopeFixture();
  const db = serviceClient();
  const { data: people, error } = await db.from("profiles").select("id, email")
    .in("email", [PERSONAS.admin.email, PERSONAS.agent.email]);
  if (error || (people ?? []).length !== 2) throw new Error(`scope personas: ${error?.message}`);
  const adminId = people!.find((p) => p.email === PERSONAS.admin.email)!.id as string;
  const agentId = people!.find((p) => p.email === PERSONAS.agent.email)!.id as string;
  await fixtureMerchant(db, adminId, `${SCOPE_FIXTURE.midPrefix}1`, SCOPE_FIXTURE.adminMerchant);
  await fixtureMerchant(db, agentId, `${SCOPE_FIXTURE.midPrefix}2`, SCOPE_FIXTURE.agentMerchant);
  const { error: leadError } = await db.from("leads").insert([
    { agent_id: adminId, dba: SCOPE_FIXTURE.adminLead, status: "new" },
    { agent_id: agentId, dba: SCOPE_FIXTURE.agentLead, status: "new" },
  ]);
  if (leadError) throw new Error(`scope leads: ${leadError.message}`);
  const line = (agent: string, n: number, name: string) => ({
    line_kind: "import", agent_id: agent, period: SCOPE_FIXTURE.period, processor: "TSYS",
    mid: `${SCOPE_FIXTURE.midPrefix}${n}`, merchant_name: name,
    volume: 1000, residual_income: 123.45, rep_split_pct: 50,
  });
  const { error: lineError } = await db.from("rep_payout_rows").insert([
    line(adminId, 1, SCOPE_FIXTURE.adminMerchant),
    line(agentId, 2, SCOPE_FIXTURE.agentMerchant),
  ]);
  if (lineError) throw new Error(`scope lines: ${lineError.message}`);
  for (const [table, rows] of [
    ["pre_apps", [
      { agent_id: adminId, dba_name: SCOPE_FIXTURE.adminApp, legal_business_name: `${SCOPE_FIXTURE.adminApp} LLC` },
      { agent_id: agentId, dba_name: SCOPE_FIXTURE.agentApp, legal_business_name: `${SCOPE_FIXTURE.agentApp} LLC` },
    ]],
    ["ghost_sheets", [
      { agent_id: adminId, dba: SCOPE_FIXTURE.adminSheet },
      { agent_id: agentId, dba: SCOPE_FIXTURE.agentSheet },
    ]],
    ["support_tickets", [
      { agent_id: adminId, subject: SCOPE_FIXTURE.adminTicket },
      { agent_id: agentId, subject: SCOPE_FIXTURE.agentTicket },
    ]],
  ] as const) {
    const { error: e } = await db.from(table).insert(rows as unknown as Record<string, unknown>[]);
    if (e) throw new Error(`scope ${table}: ${e.message}`);
  }
  return { adminId, agentId };
}

/**
 * Part B, deleting a draft pre-app or a lost lead: the agent's lost lead, a
 * lost lead with a pre-app (refused), an open lead (no Delete), a draft, and
 * agent2's draft for the admin to delete. (A submitted pre-app needs the
 * state machine's transition flag, which a service client cannot set; the
 * refusal for every non-draft status is pinned in tests/rls and tests/live.) All named with the prefix so the
 * spec can clean up after itself even when a delete did not happen.
 */
export const DELETE_FIXTURE = {
  prefix: "E2E Delete",
  lostLead: "E2E Delete Lost Lead",
  lostLeadWithApp: "E2E Delete Lost With App",
  openLead: "E2E Delete Open Lead",
  draft: "E2E Delete Draft",
  otherDraft: "E2E Delete Other Draft",
} as const;

export async function clearDeleteFixture(): Promise<void> {
  const db = serviceClient();
  await db.from("pre_apps").delete().like("dba_name", `${DELETE_FIXTURE.prefix}%`);
  const { data } = await db.from("leads").select("id").like("dba", `${DELETE_FIXTURE.prefix}%`);
  const ids = (data ?? []).map((r) => r.id as number);
  if (ids.length > 0) {
    await db.from("notes").delete().eq("owner_type", "lead").in("owner_id", ids);
    await db.from("leads").delete().in("id", ids);
  }
  await db.from("audit_log").delete().in("action", ["lead_deleted", "pre_app_deleted"]);
}

export async function seedDeleteFixture(): Promise<Record<string, number>> {
  await clearDeleteFixture();
  const db = serviceClient();
  const { data: people, error } = await db.from("profiles").select("id, email")
    .in("email", [PERSONAS.agent.email, PERSONAS.agent2.email]);
  if (error || (people ?? []).length !== 2) throw new Error(`delete personas: ${error?.message}`);
  const agent = people!.find((p) => p.email === PERSONAS.agent.email)!.id as string;
  const agent2 = people!.find((p) => p.email === PERSONAS.agent2.email)!.id as string;
  const lead = async (dba: string, status: string) => {
    const { data, error: e } = await db.from("leads")
      .insert({ agent_id: agent, dba, status, lost_reason: status === "lost" ? "Chose another processor" : null })
      .select("id").single();
    if (e || !data) throw new Error(`delete lead ${dba}: ${e?.message}`);
    return data.id as number;
  };
  const app = async (owner: string, name: string, leadId: number | null = null) => {
    const { data, error: e } = await db.from("pre_apps")
      .insert({ agent_id: owner, dba_name: name, legal_business_name: `${name} LLC`, lead_id: leadId })
      .select("id").single();
    if (e || !data) throw new Error(`delete pre-app ${name}: ${e?.message}`);
    return data.id as number;
  };
  const lostLead = await lead(DELETE_FIXTURE.lostLead, "lost");
  const lostLeadWithApp = await lead(DELETE_FIXTURE.lostLeadWithApp, "lost");
  const openLead = await lead(DELETE_FIXTURE.openLead, "contacted");
  await db.from("notes").insert({ agent_id: agent, owner_type: "lead", owner_id: lostLead, body: "E2E delete note" });
  // A proposal on the lost lead: the dialog must count it, and the delete
  // removes it with the lead (the cascade as built).
  const { error: quoteError } = await db.from("quotes")
    .insert({ lead_id: lostLead, agent_id: agent, title: `${DELETE_FIXTURE.prefix} Proposal` });
  if (quoteError) throw new Error(`delete fixture proposal: ${quoteError.message}`);
  const draft = await app(agent, DELETE_FIXTURE.draft);
  const withApp = await app(agent, `${DELETE_FIXTURE.prefix} App For Lead`, lostLeadWithApp);
  const otherDraft = await app(agent2, DELETE_FIXTURE.otherDraft);
  return { lostLead, lostLeadWithApp, openLead, draft, withApp, otherDraft };
}

/**
 * Part C, the KPI cards: one month (far out, no other spec's) with known
 * figures for the agent, agent2 and the admin, so "a rep sees only their own
 * numbers" and the Agent filter are checked against fixed values.
 */
export const KPI_FIXTURE = {
  midPrefix: "E2EKPI",
  period: "2031-03-01",
  query: "period=custom&from=2031-03-01&to=2031-03-31",
  agent: { volume: 1000, residual: 123.45 },
  agent2: { volume: 5000, residual: 500 },
  admin: { volume: 2000, residual: 40 },
} as const;

export async function clearKpiFixture(): Promise<void> {
  const { error } = await serviceClient().from("rep_payout_rows").delete().like("mid", `${KPI_FIXTURE.midPrefix}%`);
  if (error) throw new Error(`kpi fixture: ${error.message}`);
}

export async function seedKpiFixture(): Promise<void> {
  await clearKpiFixture();
  const db = serviceClient();
  const { data: people, error } = await db.from("profiles").select("id, email")
    .in("email", [PERSONAS.admin.email, PERSONAS.agent.email, PERSONAS.agent2.email]);
  if (error || (people ?? []).length !== 3) throw new Error(`kpi personas: ${error?.message}`);
  const idOf = (email: string) => people!.find((p) => p.email === email)!.id as string;
  const line = (who: "agent" | "agent2" | "admin", n: number) => ({
    line_kind: "import", agent_id: idOf(PERSONAS[who].email), period: KPI_FIXTURE.period, processor: "TSYS",
    mid: `${KPI_FIXTURE.midPrefix}${n}`, merchant_name: `E2E KPI ${who}`,
    volume: KPI_FIXTURE[who].volume, residual_income: KPI_FIXTURE[who].residual, rep_split_pct: 50,
  });
  const { error: e } = await db.from("rep_payout_rows").insert([line("agent", 1), line("agent2", 2), line("admin", 3)]);
  if (e) throw new Error(`kpi lines: ${e.message}`);
}

/** How many proposals carry this title (the lost-lead delete removes its own). */
export async function proposalsTitled(title: string): Promise<number> {
  const { count, error } = await serviceClient().from("quotes").select("id", { count: "exact", head: true }).eq("title", title);
  if (error) throw new Error(`proposals ${title}: ${error.message}`);
  return count ?? 0;
}

/**
 * Manage Users' fixture rows (e2e/manage-users.spec.ts and the layout spec):
 * one of each state the list has to draw, all under one name prefix so a spec
 * can find them and clearImportedUsers() can remove them.
 *
 *   active      — signed in before, legal names set
 *   deactivated — is_active false (and banned in GoTrue, as deactivate-user does)
 *   newHire     — still on the temporary password, no legal names
 *   longText    — a long email and a long legal name, for the layout checks
 *
 * Written as the service role, the way create-user writes them.
 */
export type ManageUsersFixture = Record<
  "active" | "deactivated" | "newHire" | "longText",
  { id: string; email: string; fullName: string }
>;

export const MANAGE_USERS_LONG_LEGAL_NAME =
  "Extraordinarily Long Legal Business Name Merchant Services Holdings International LLC";

export async function seedManageUsersFixture(stamp: string): Promise<ManageUsersFixture> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const rows = {
    active: {
      email: `e2e-mu-active-${stamp}@tapswipe.test`,
      fullName: `E2E MU Active ${stamp}`,
      profile: { legal_name: "Ava Active", llc_legal_name: "Ava Active LLC", must_change_password: false, is_active: true },
    },
    deactivated: {
      email: `e2e-mu-gone-${stamp}@tapswipe.test`,
      fullName: `E2E MU Deactivated ${stamp}`,
      profile: { legal_name: "Dee Gone", llc_legal_name: "Dee Gone", must_change_password: false, is_active: false },
    },
    newHire: {
      email: `e2e-mu-new-${stamp}@tapswipe.test`,
      fullName: `E2E MU New Hire ${stamp}`,
      profile: { legal_name: null, llc_legal_name: null, must_change_password: true, is_active: true },
    },
    longText: {
      email: `e2e-mu-a-very-long-email-address-to-check-wrapping-${stamp}@tapswipe-long-subdomain.test`,
      fullName: `E2E MU Long Text ${stamp}`,
      profile: {
        legal_name: MANAGE_USERS_LONG_LEGAL_NAME,
        llc_legal_name: MANAGE_USERS_LONG_LEGAL_NAME,
        must_change_password: false,
        is_active: true,
      },
    },
  } as const;

  const out = {} as ManageUsersFixture;
  for (const [key, row] of Object.entries(rows) as [keyof ManageUsersFixture, (typeof rows)[keyof typeof rows]][]) {
    const { data: created, error } = await db.auth.admin.createUser({
      email: row.email,
      password: E2E_PASSWORD,
      email_confirm: true,
    });
    if (error || !created.user) throw new Error(`seedManageUsersFixture ${key}: ${error?.message}`);
    const { error: profileError } = await db.from("profiles").insert({
      id: created.user.id,
      full_name: row.fullName,
      email: row.email,
      role: "agent",
      ...row.profile,
    });
    if (profileError) throw new Error(`seedManageUsersFixture ${key} profile: ${profileError.message}`);
    if (!row.profile.is_active) {
      await db.auth.admin.updateUserById(created.user.id, { ban_duration: "876000h" });
    }
    out[key] = { id: created.user.id, email: row.email, fullName: row.fullName };
  }
  return out;
}

/**
 * A partner login's agent_delegates rows (live and revoked, oldest first) and
 * the partner-login audit verbs written by the admin persona about them.
 */
export async function partnerLoginState(delegateId: string): Promise<{
  rows: { id: number; principal_id: string; revoked_at: string | null }[];
  audit: string[];
  is_active: boolean;
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: rows, error } = await db
    .from("agent_delegates")
    .select("id, principal_id, revoked_at")
    .eq("delegate_id", delegateId)
    .order("id", { ascending: true });
  if (error) throw new Error(`partnerLoginState: ${error.message}`);
  const ids = (rows ?? []).map((r) => r.id as number);
  const { data: audit } = ids.length
    ? await db
        .from("audit_log")
        .select("action")
        .eq("table_name", "agent_delegates")
        .in("row_id", ids.map(String))
        .order("id", { ascending: true })
    : { data: [] };
  const { data: profile } = await db
    .from("profiles")
    .select("is_active")
    .eq("id", delegateId)
    .single();
  return {
    rows: (rows ?? []) as { id: number; principal_id: string; revoked_at: string | null }[],
    audit: (audit ?? []).map((a) => a.action as string),
    is_active: Boolean(profile?.is_active),
  };
}

/** One profile's role and active flag, and the audit verbs written about it. */
export async function manageUsersState(userId: string): Promise<{
  role: string;
  is_active: boolean;
  agent_number: string | null;
  audit: string[];
}> {
  const { apiUrl, serviceKey } = localStackConfig();
  const db = createClient(apiUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error } = await db
    .from("profiles")
    .select("role, is_active, agent_number")
    .eq("id", userId)
    .single();
  if (error || !profile) throw new Error(`manageUsersState: ${error?.message}`);
  const { data: audit } = await db
    .from("audit_log")
    .select("action")
    .eq("row_id", userId)
    .order("id", { ascending: true });
  return {
    ...(profile as { role: string; is_active: boolean; agent_number: string | null }),
    audit: (audit ?? []).map((row) => (row as { action: string }).action),
  };
}
