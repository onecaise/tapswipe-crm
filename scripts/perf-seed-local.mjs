// Realistic-volume data for the performance audit (docs/claude/perf-audit.md).
// LOCAL STACK ONLY: refuses any API URL that is not 127.0.0.1/localhost.
//
//   node scripts/perf-seed-local.mjs            seed (removes an earlier run first)
//   node scripts/perf-seed-local.mjs --teardown remove everything this script made
//
// What it makes, all tagged so teardown finds it again: one admin and eight
// reps (perf-*@tapswipe.test), 450 merchants ("Perf Merchant NNN", MIDs PF...),
// 300 leads, 2,000 notes, 300 tasks, 250 support tickets, 40 overrides (half
// owner-funded, half company-funded), and three committed months (June-August
// 2026) for three processors -- 1,350 import lines plus their override lines --
// committed through the real commit_residual_import_v3() as the perf admin, so
// the ledger is exactly what the app would have written.
//
// The e2e suite counts some of these tables, so tear down before running it.
import { execSync } from "node:child_process";
import { createClient } from "@supabase/supabase-js";

const raw = execSync("npx supabase status -o env", { encoding: "utf8" });
const cfg = new Map();
for (const line of raw.split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim());
  if (m) cfg.set(m[1], m[2]);
}
const API = cfg.get("API_URL");
const ANON = cfg.get("ANON_KEY");
const SRK = cfg.get("SERVICE_ROLE_KEY");
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(API ?? "")) {
  throw new Error(`Refusing to seed a non-local host: ${API}`);
}

export const PERF_PASSWORD = "perf-local-only-123";
const ADMIN_EMAIL = "perf-admin@tapswipe.test";
const AGENT_COUNT = 8;
const MERCHANTS = 450;
const PROCESSORS = ["TSYS", "Red Fynn", "PayBright"];
const PERIODS = ["2026-06-01", "2026-07-01", "2026-08-01"];
const FILE_PREFIX = "perf-seed-";

const db = createClient(API, SRK, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const must = (label, { data, error }) => {
  if (error) throw new Error(`${label}: ${error.message}`);
  return data;
};

// Deterministic, so two runs seed the same figures.
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const chunk = (xs, n) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function perfUsers() {
  const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
  return (data?.users ?? []).filter((u) => /^perf-.*@tapswipe\.test$/.test(u.email ?? ""));
}

async function teardown() {
  const users = await perfUsers();
  const ids = users.map((u) => u.id);
  const batches = must(
    "batches",
    await db.from("rep_payout_batches").select("id").like("file_name", `${FILE_PREFIX}%`),
  ).map((b) => b.id);
  const merchantIds = must(
    "merchants",
    await db.from("merchants").select("id").like("mid", "PF%"),
  ).map((m) => m.id);

  for (const part of chunk(batches, 50)) {
    must("ledger", await db.from("rep_payout_rows").delete().in("batch_id", part));
    must("staged", await db.from("rep_payout_import_rows").delete().in("batch_id", part));
  }
  for (const part of chunk(merchantIds, 100)) {
    must("override lines", await db.from("rep_payout_rows").delete().in("merchant_id", part));
    must("overrides", await db.from("merchant_overrides").delete().in("merchant_id", part));
  }
  for (const part of chunk(batches, 50)) {
    await db.from("audit_log").delete().eq("table_name", "rep_payout_batches").in("row_id", part.map(String));
    must("batches", await db.from("rep_payout_batches").delete().in("id", part));
  }
  if (ids.length > 0) {
    for (const t of ["notes", "tasks", "support_tickets", "leads"]) {
      must(t, await db.from(t).delete().in("agent_id", ids));
    }
  }
  for (const part of chunk(merchantIds, 100)) {
    must("merchants", await db.from("merchants").delete().in("id", part));
  }
  if (ids.length > 0) {
    must("audit", await db.from("audit_log").delete().in("actor_id", ids));
    must("profiles", await db.from("profiles").delete().in("id", ids));
    for (const id of ids) await db.auth.admin.deleteUser(id);
  }
  console.log(`teardown: ${ids.length} users, ${merchantIds.length} merchants, ${batches.length} batches`);
}

async function createPerson(email, fullName, role, agentNumber) {
  const created = must(
    email,
    await db.auth.admin.createUser({ email, password: PERF_PASSWORD, email_confirm: true }),
  );
  must(
    `${email} profile`,
    await db.from("profiles").insert({
      id: created.user.id,
      full_name: fullName,
      email,
      role,
      is_active: true,
      must_change_password: false,
      agent_number: agentNumber,
      territory: role === "agent" ? pick(["North", "South", "East", "West"]) : null,
      split_rate_pct: 40,
    }),
  );
  return created.user.id;
}

async function seedAll() {
  const adminId = await createPerson(ADMIN_EMAIL, "Perf Admin", "admin", "P900");
  const agents = [];
  for (let i = 1; i <= AGENT_COUNT; i += 1) {
    agents.push(
      await createPerson(`perf-agent${i}@tapswipe.test`, `Perf Rep ${i}`, "agent", `P90${i}`),
    );
  }

  const cities = [["Nashville", "TN"], ["Austin", "TX"], ["Denver", "CO"], ["Tampa", "FL"], ["Boise", "ID"]];
  const merchantRows = Array.from({ length: MERCHANTS }, (_, i) => {
    const [city, state] = pick(cities);
    return {
      agent_id: agents[i % AGENT_COUNT],
      mid: `PF${String(100000 + i)}`,
      dba: `Perf Merchant ${String(i + 1).padStart(3, "0")}`,
      legal_business_name: `Perf Merchant ${i + 1} LLC`,
      status: i % 15 === 0 ? "inactive" : "active",
      processor: PROCESSORS[i % PROCESSORS.length],
      street: `${100 + i} Main St`,
      city,
      state,
      zip: String(37000 + i),
    };
  });
  const merchants = [];
  for (const part of chunk(merchantRows, 150)) {
    merchants.push(...must("merchants", await db.from("merchants").insert(part).select("id, mid, dba, agent_id, processor")));
  }

  const leadStatuses = ["new", "contacted", "qualified", "proposal_sent", "application_sent", "nurturing"];
  const leads = must(
    "leads",
    await db.from("leads").insert(
      Array.from({ length: 300 }, (_, i) => ({
        agent_id: agents[i % AGENT_COUNT],
        dba: `Perf Lead ${i + 1}`,
        merchant_legal_name: `Perf Lead ${i + 1} Inc`,
        contact_name: `Contact ${i + 1}`,
        contact_email: `lead${i + 1}@perf.test`,
        city: "Nashville",
        state: "TN",
        status: i % 20 === 0 ? "lost" : pick(leadStatuses),
        lost_reason: i % 20 === 0 ? "Went with another processor" : null,
        next_followup_date: i % 3 === 0 ? `2026-12-${String((i % 28) + 1).padStart(2, "0")}` : null,
      })),
    ).select("id, agent_id"),
  );

  const owners = [
    ...merchants.map((m) => ({ owner_type: "merchant", owner_id: m.id, agent_id: m.agent_id })),
    ...leads.map((l) => ({ owner_type: "lead", owner_id: l.id, agent_id: l.agent_id })),
  ];
  const notes = Array.from({ length: 2000 }, (_, i) => {
    const o = owners[i % owners.length];
    return { ...o, body: `Perf note ${i + 1}: called the merchant, discussed rates and next steps.` };
  });
  for (const part of chunk(notes, 500)) must("notes", await db.from("notes").insert(part));
  must(
    "tasks",
    await db.from("tasks").insert(
      Array.from({ length: 300 }, (_, i) => {
        const o = owners[(i * 7) % owners.length];
        return { ...o, title: `Perf task ${i + 1}`, due_date: `2026-12-${String((i % 28) + 1).padStart(2, "0")}`, completed: i % 4 === 0 };
      }),
    ),
  );
  must(
    "tickets",
    await db.from("support_tickets").insert(
      Array.from({ length: 250 }, (_, i) => {
        const m = merchants[(i * 3) % merchants.length];
        return {
          agent_id: m.agent_id,
          merchant_id: m.id,
          category: "Terminal",
          priority: pick(["low", "medium", "high"]),
          subject: `Perf ticket ${i + 1}`,
          message: "Terminal will not batch out.",
          status: i % 3 === 0 ? "closed" : "open",
        };
      }),
    ),
  );

  // The admin's own session, for the two admin-only RPCs.
  const asAdmin = createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false } });
  must("admin sign-in", await asAdmin.auth.signInWithPassword({ email: ADMIN_EMAIL, password: PERF_PASSWORD }));

  for (let i = 0; i < 40; i += 1) {
    const m = merchants[i * 11];
    const recipient = agents[(agents.indexOf(m.agent_id) + 1) % AGENT_COUNT];
    must(
      `override ${m.mid}`,
      await asAdmin.rpc("set_merchant_override", {
        merchant_id_input: m.id,
        recipient_id_input: recipient,
        override_pct_input: 5,
        effective_from_input: PERIODS[0],
        funded_by_input: i % 2 === 0 ? "owner" : "company",
      }),
    );
  }

  let lines = 0;
  for (const period of PERIODS) {
    for (const processor of PROCESSORS) {
      const batch = must(
        "batch",
        await db.from("rep_payout_batches").insert({
          imported_by: adminId,
          file_key: `perf/${processor}-${period}.xlsx`,
          file_name: `${FILE_PREFIX}${processor}-${period}.xlsx`,
          status: "review",
          processor,
          period,
        }).select("id").single(),
      );
      const staged = merchants
        .filter((m) => m.processor === processor)
        .map((m, i) => {
          const volume = Math.round(5000 + rand() * 95000);
          return {
            batch_id: batch.id,
            row_number: i + 2,
            mid_raw: m.mid,
            merchant_name_raw: m.dba,
            processor_raw: processor,
            income_type_raw: "Residuals",
            period,
            agent_id: m.agent_id,
            merchant_id: m.id,
            volume,
            residual_income: Math.round(volume * 0.004 * 100) / 100,
            warnings: [],
          };
        });
      must("staging", await db.from("rep_payout_import_rows").insert(staged));
      must(
        `commit ${processor} ${period}`,
        await asAdmin.rpc("commit_residual_import_v3", { batch_id_input: batch.id, confirmed_input: ["inactive_merchant"] }),
      );
      lines += staged.length;
    }
  }
  console.log(`seeded: 1 admin + ${AGENT_COUNT} reps, ${merchants.length} merchants, ${leads.length} leads, 2000 notes, 300 tasks, 250 tickets, 40 overrides, ${lines} import lines`);
}

await teardown();
if (!process.argv.includes("--teardown")) await seedAll();
