// Measures server time and database/auth round trips per page, for
// docs/claude/perf-audit.md. LOCAL STACK ONLY.
//
// Needs: the perf data (node scripts/perf-seed-local.mjs), and the app running
// with the tracer on and its stdout captured to a file, e.g.
//
//   PERF_TRACE=1 npx next start -p 3100 > "$LOG" 2>&1
//
// then:   node scripts/perf-measure.mjs <server-log> [base-url] [runs] [out.json]
//
// Each page is requested `runs` times per role, one request at a time, after
// one warm-up. Every [perf-trace] line the server logged between a request's
// start and the end of its body belongs to that request (nothing else is in
// flight). "Waves" is the length of the longest chain of round trips where
// each starts only after the previous one ended: the number of sequential
// network waits a request pays, which is what distance to the database
// multiplies.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServerClient } from "@supabase/ssr";

const [logPath, base = "http://localhost:3100", runsArg = "5", outPath] = process.argv.slice(2);
if (!logPath) throw new Error("usage: perf-measure.mjs <server-log> [base-url] [runs] [out.json]");
const RUNS = Number(runsArg);

const raw = execSync("npx supabase status -o env", { encoding: "utf8" });
const cfg = new Map();
for (const line of raw.split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)="?(.*?)"?$/.exec(line.trim());
  if (m) cfg.set(m[1], m[2]);
}
const API = cfg.get("API_URL");
const ANON = cfg.get("ANON_KEY");
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(API ?? "")) {
  throw new Error(`Refusing a non-local API URL: ${API}`);
}

async function cookieFor(email) {
  const jar = new Map();
  const client = createServerClient(API, ANON, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  const { error } = await client.auth.signInWithPassword({ email, password: "perf-local-only-123" });
  if (error) throw new Error(`${email}: ${error.message}`);
  return [...jar].map(([n, v]) => `${n}=${v}`).join("; ");
}

const merchantId = execSync(
  `docker exec -i supabase_db_tapswipe-crm psql -U postgres -d postgres -At -c "select id from merchants where mid='PF100000'"`,
  { encoding: "utf8" },
).trim();

const PAGES = [
  ["dashboard", "/dashboard"],
  ["leads", "/leads"],
  ["merchants list", "/merchants"],
  ["merchant: overview", `/merchants/${merchantId}`],
  ["merchant: activity", `/merchants/${merchantId}/activity`],
  ["merchant: notes", `/merchants/${merchantId}/notes`],
  ["merchant: residuals", `/merchants/${merchantId}/residuals`],
  ["merchant: overrides", `/merchants/${merchantId}/overrides`],
  ["merchant: tickets", `/merchants/${merchantId}/tickets`],
  ["merchant: pricing", `/merchants/${merchantId}/pricing`],
  ["merchant: proposals", `/merchants/${merchantId}/proposals`],
  ["payouts index", "/payouts"],
  ["payouts month", "/payouts/2026-08"],
  ["support tickets", "/support-tickets"],
  ["notes", "/notes"],
];

const ROLES = [
  ["admin", "perf-admin@tapswipe.test"],
  ["rep", "perf-agent1@tapswipe.test"],
];

function traces() {
  return readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.startsWith("[perf-trace] "))
    .map((l) => JSON.parse(l.slice("[perf-trace] ".length)));
}

function waves(list) {
  const sorted = [...list].sort((a, b) => a.start - b.start);
  const depth = [];
  sorted.forEach((t, i) => {
    let best = 0;
    for (let j = 0; j < i; j += 1) if (sorted[j].end <= t.start + 0.5) best = Math.max(best, depth[j]);
    depth[i] = best + 1;
  });
  return Math.max(0, ...depth);
}

const kind = (t) =>
  t.path.startsWith("/auth/") ? "auth" : t.path.startsWith("/rest/v1/rpc/") ? "rpc" : t.path.startsWith("/rest/") ? "rest" : t.path.split("/")[1];

async function once(path, cookie) {
  const seen = traces().length;
  const t0 = Date.now();
  const res = await fetch(base + path, { headers: { cookie }, redirect: "manual" });
  const ttfb = Date.now() - t0;
  const body = await res.text();
  const total = Date.now() - t0;
  await new Promise((r) => setTimeout(r, 150)); // let the tracer's body reads land
  const mine = traces().slice(seen);
  return { status: res.status, ttfb, total, html: body.length, mine };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const results = [];
for (const [role, email] of ROLES) {
  const cookie = await cookieFor(email);
  for (const [name, path] of PAGES) {
    await once(path, cookie); // warm-up
    const runs = [];
    for (let i = 0; i < RUNS; i += 1) runs.push(await once(path, cookie));
    const last = runs[runs.length - 1];
    const byKind = {};
    for (const t of last.mine) byKind[kind(t)] = (byKind[kind(t)] ?? 0) + 1;
    const r = {
      role,
      page: name,
      path,
      status: last.status,
      ttfbMs: median(runs.map((x) => x.ttfb)),
      totalMs: median(runs.map((x) => x.total)),
      htmlKB: Math.round(last.html / 1024),
      roundTrips: last.mine.length,
      byKind,
      waves: waves(last.mine),
      dbKB: Math.round(last.mine.reduce((s, t) => s + t.bytes, 0) / 1024),
      rows: last.mine.reduce((s, t) => s + (t.rows ?? 0), 0),
      calls: last.mine
        .sort((a, b) => a.start - b.start)
        .map((t) => ({
          at: Math.round(t.start - last.mine[0].start),
          ms: Math.round(t.end - t.start),
          what: `${t.method} ${t.path}${t.query}`.slice(0, 160),
          rows: t.rows,
          kb: Math.round(t.bytes / 102.4) / 10,
          status: t.status,
        })),
    };
    results.push(r);
    console.log(
      `${role.padEnd(5)} ${name.padEnd(20)} ${String(r.status).padEnd(4)} total ${String(r.totalMs).padStart(5)}ms  ttfb ${String(r.ttfbMs).padStart(4)}ms  trips ${String(r.roundTrips).padStart(2)} waves ${r.waves}  db ${r.dbKB}KB rows ${r.rows}  html ${r.htmlKB}KB  ${JSON.stringify(byKind)}`,
    );
  }
}
if (outPath) writeFileSync(outPath, JSON.stringify(results, null, 2));
