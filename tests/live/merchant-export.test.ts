import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import {
  PERSONA_AGENT_NUMBERS,
  adminClient,
  getStackConfig,
  provisionFixtures,
  skipWhenFunctionsDown,
  teardownFixtures,
  userClient,
  warmFunctions,
  type Fixtures,
} from "./helpers/stack";
import { MERCHANT_EXPORT_HEADERS } from "../../supabase/functions/_shared/merchant-sheet.ts";

/**
 * export-merchants (phase 1b of docs/design/merchants-and-dashboard.md):
 * the merchants an admin selected, as an .xlsx, against the real running
 * function.
 *
 * The file is opened with SheetJS and compared with the merchants cell for
 * cell -- MIDs with leading zeros and letters stay text. Then the refusals:
 * no session, a forged token, a rep, a deactivated rep, a bad body, ids the
 * caller cannot see -- none of which gets a file or writes an audit row --
 * and fail-closed: with the audit insert made to fail (a trigger planted
 * through `docker exec psql` and removed afterwards), no file leaves.
 */

const FUNCTIONS = ["export-merchants"] as const;
const FUNCTIONS_DOWN = skipWhenFunctionsDown();

const CONTAINER = `supabase_db_${/^project_id\s*=\s*"([^"]+)"/m.exec(
  readFileSync("supabase/config.toml", "utf8"),
)![1]}`;

function psql(sql: string): { ok: boolean; err: string } {
  const r = spawnSync(
    "docker",
    ["exec", "-i", CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-X", "-q", "-v", "ON_ERROR_STOP=1"],
    { input: sql, encoding: "utf8", env: { ...process.env, MSYS_NO_PATHCONV: "1" }, timeout: 60_000 },
  );
  if (r.error) throw r.error;
  return { ok: r.status === 0, err: r.stderr };
}

const RUN = String(Date.now()).slice(-6);
const HOSTILE = '=HYPERLINK("http://evil.example","x")';
let fx: Fixtures;
const ids: number[] = [];

beforeAll(async () => {
  if (FUNCTIONS_DOWN) return;
  await warmFunctions(FUNCTIONS);
  fx = await provisionFixtures();
  const { error: codeError } = await adminClient().from("profiles")
    .update({ agent_number: `00${RUN.slice(-2)}` }).eq("id", fx.userIds.owner);
  if (codeError) throw new Error(`agent number: ${codeError.message}`);
  const { data, error } = await adminClient().from("merchants").insert([
    { agent_id: fx.userIds.owner, mid: `000${RUN}`, dba: "Live Export Acme", legal_business_name: "Acme LLC",
      status: "active", processor: "TSYS", split_agent_pct: 40, split_company_pct: 60,
      street: "1 Main St", city: "Nashville", state: "TN", zip: "07201", date_added: "2026-10-12" },
    { agent_id: fx.userIds.intruder, mid: `AB0${RUN}`, dba: HOSTILE, legal_business_name: null,
      status: "inactive", processor: null, split_agent_pct: 12.5, split_company_pct: 87.5,
      city: "Memphis", state: "TN", date_added: "2026-11-01" },
  ]).select("id");
  if (error) throw new Error(`merchants: ${error.message}`);
  ids.push(...(data ?? []).map((r) => r.id as number));
});

afterAll(async () => {
  if (FUNCTIONS_DOWN) return;
  psql(`drop trigger if exists live_refuse_export_audit on audit_log;
        drop function if exists public.live_refuse_export_audit();`);
  await teardownFixtures();
});

async function download(token: string | null, body: unknown) {
  const { apiUrl, anonKey } = getStackConfig();
  const headers: Record<string, string> = { "Content-Type": "application/json", apikey: anonKey };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${apiUrl}/functions/v1/export-merchants`, {
    method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, bytes };
}

async function auditCount(): Promise<number> {
  const { count } = await adminClient().from("audit_log").select("id", { count: "exact", head: true })
    .eq("action", "export_merchants");
  return count ?? 0;
}

describe.skipIf(FUNCTIONS_DOWN)("export-merchants", () => {
  it("returns the selected merchants cell for cell, MIDs as text, and one audit row", async () => {
    const before = await auditCount();
    const res = await download(fx.tokens.admin, { merchant_ids: ids });
    expect(res.status, res.bytes.toString("utf8").slice(0, 200)).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toMatch(/merchants-\d{4}-\d{2}-\d{2}-2\.xlsx/);

    const book = XLSX.read(res.bytes, { cellNF: true, cellFormula: true });
    expect(book.SheetNames).toEqual(["Merchants"]);
    const sheet = book.Sheets.Merchants;
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null });
    expect(grid[0]).toEqual(MERCHANT_EXPORT_HEADERS);
    // DBA order, case-insensitive: "=HYPERLINK" sorts before "Live".
    expect(grid.slice(1)).toEqual([
      [`'${HOSTILE}`, null, `AB0${RUN}`, "inactive", null, 12.5, 87.5, "Live Intruder Agent", PERSONA_AGENT_NUMBERS.intruder,
       null, "Memphis", "TN", null, "2026-11-01"],
      ["Live Export Acme", "Acme LLC", `000${RUN}`, "active", "TSYS", 40, 60, "Live Owner Agent", `00${RUN.slice(-2)}`,
       "1 Main St", "Nashville", "TN", "07201", "2026-10-12"],
    ]);
    for (const [address, cell] of Object.entries(sheet).filter(([k]) => !k.startsWith("!")) as [string, XLSX.CellObject][]) {
      expect(cell.f, address).toBeUndefined();
    }
    expect(sheet.C3).toMatchObject({ t: "s", v: `000${RUN}` });

    expect(await auditCount()).toBe(before + 1);
    const { data: audit } = await adminClient().from("audit_log").select("actor_id, table_name, detail")
      .eq("action", "export_merchants").order("id", { ascending: false }).limit(1).single();
    expect(audit).toEqual({ actor_id: fx.userIds.admin, table_name: "merchants", detail: "2 merchants" });
  });

  it("refuses a rep and a deactivated rep with 403 -- even for their own merchant -- and writes nothing", async () => {
    const before = await auditCount();
    for (const persona of ["owner", "deactivated"] as const) {
      const res = await download(fx.tokens[persona], { merchant_ids: [ids[0]] });
      expect(res.status, persona).toBe(403);
      expect(JSON.parse(res.bytes.toString("utf8")).error).toBe(persona === "owner" ? "Admin only" : "Account is not active");
    }
    expect(await auditCount()).toBe(before);
  });

  it("refuses no session and a forged token with 401", async () => {
    expect((await download(null, { merchant_ids: ids })).status).toBe(401);
    const [h, p] = fx.tokens.admin.split(".");
    expect((await download(`${h}.${p}.AAAA`, { merchant_ids: ids })).status).toBe(401);
  });

  it("refuses a bad body with 400", async () => {
    for (const body of ["not json", {}, { merchant_ids: [] }, { merchant_ids: [ids[0], ids[0]] },
      { merchant_ids: Array.from({ length: 1001 }, (_, i) => i + 1) }, { merchant_ids: ["1"] }]) {
      expect((await download(fx.tokens.admin, body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
  });

  it("answers 404 when no id names a merchant", async () => {
    const before = await auditCount();
    expect((await download(fx.tokens.admin, { merchant_ids: [fx.missingId] })).status).toBe(404);
    expect(await auditCount()).toBe(before);
  });

  it("fails closed: when the audit row cannot be written, no file leaves", async () => {
    const planted = psql(`
      create or replace function public.live_refuse_export_audit() returns trigger language plpgsql as $$
      begin
        if new.action = 'export_merchants' then raise exception 'audit refused by the live test'; end if;
        return new;
      end $$;
      drop trigger if exists live_refuse_export_audit on audit_log;
      create trigger live_refuse_export_audit before insert on audit_log
        for each row execute function public.live_refuse_export_audit();`);
    expect(planted.ok, planted.err).toBe(true);
    try {
      const res = await download(fx.tokens.admin, { merchant_ids: ids });
      expect(res.status).toBe(500);
      expect(JSON.parse(res.bytes.toString("utf8")).error).toBe("Could not record the export");
    } finally {
      const dropped = psql(`drop trigger if exists live_refuse_export_audit on audit_log;
                            drop function if exists public.live_refuse_export_audit();`);
      expect(dropped.ok, dropped.err).toBe(true);
    }
    // And with the trigger gone, the same request succeeds again: the 500 was the audit.
    expect((await download(fx.tokens.admin, { merchant_ids: ids })).status).toBe(200);
  });
});
