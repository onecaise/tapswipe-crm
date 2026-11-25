// Downloads the merchants an admin selected on /merchants as an .xlsx (phase
// 1b of docs/design/merchants-and-dashboard.md, §1.5 "Status and export").
//
// Built exactly the way export-report is, for the same reasons: the audit row
// needs a write no client role holds, and the Next app holds no service key.
//
// verify_jwt = false in config.toml, so this function authenticates the caller
// itself, in the fixed order: withSupabase (401) -> callerIsActive ->
// callerIsAdmin (both through the CALLER-scoped client, 403, before the body
// is read) -> the reads -> the audit row.
//
// THE ROWS ARE READ AS THE CALLER, through the security_invoker merchant_list
// view, so RLS decides what comes back: an id the caller cannot see is simply
// absent, and nothing visible at all is a 404. supabaseAdmin is reached for
// exactly one thing, the audit_log insert, which no client role may do.
//
// AUDITED, failing closed: one audit_log row (export_merchants, table_name
// merchants, detail the count), written after the reads and before the
// response. If it cannot be written, no file leaves.

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";
import * as XLSX from "xlsx";

import { callerIsActive, callerIsAdmin, json } from "../_shared/admin-users.ts";
import {
  MERCHANT_EXPORT_SELECT,
  buildMerchantSheet,
  merchantExportFileName,
  parseMerchantExportIds,
  type MerchantExportRow,
} from "../_shared/merchant-sheet.ts";

/**
 * Ids per read. An `in.(...)` filter travels in the URL; 200 ids keeps each
 * request far under any proxy's URL limit while 1000 ids is still five reads.
 */
const READ_CHUNK = 200;

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    const userId = ctx.userClaims?.id;
    if (!userId) {
      return json({ error: "Not authenticated" }, 401);
    }

    // Before the body is even parsed: nothing is read for a non-admin.
    if (!(await callerIsActive(ctx.supabase))) {
      return json({ error: "Account is not active" }, 403);
    }
    if (!(await callerIsAdmin(ctx.supabase))) {
      return json({ error: "Admin only" }, 403);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Body must be JSON" }, 400);
    }
    const parsed = parseMerchantExportIds(body);
    if ("error" in parsed) {
      return json({ error: parsed.error }, 400);
    }

    const rows: MerchantExportRow[] = [];
    for (let at = 0; at < parsed.ids.length; at += READ_CHUNK) {
      const { data, error } = await ctx.supabase
        .from("merchant_list")
        .select(MERCHANT_EXPORT_SELECT)
        .in("id", parsed.ids.slice(at, at + READ_CHUNK));
      if (error) {
        console.error(`[export-merchants] read: ${error.message}`);
        return json({ error: "Could not read the merchants" }, 500);
      }
      rows.push(...((data ?? []) as MerchantExportRow[]));
    }
    if (rows.length === 0) {
      return json({ error: "None of those merchants can be exported." }, 404);
    }
    // One order whatever the chunking: DBA, case-insensitive, then id.
    rows.sort((a, b) => {
      const byName = a.dba.toLowerCase().localeCompare(b.dba.toLowerCase());
      return byName !== 0 ? byName : a.id - b.id;
    });

    let built;
    try {
      built = buildMerchantSheet(rows);
    } catch (err) {
      console.error(`[export-merchants] build: ${err instanceof Error ? err.message : err}`);
      return json({ error: "Could not build the export" }, 500);
    }

    const { error: auditError } = await ctx.supabaseAdmin.from("audit_log").insert({
      actor_id: userId,
      action: "export_merchants",
      table_name: "merchants",
      detail: `${rows.length} merchants`,
    });
    if (auditError) {
      console.error(`[export-merchants] audit write: ${auditError.message}`);
      return json({ error: "Could not record the export" }, 500);
    }

    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, built.sheet as XLSX.WorkSheet, built.sheetName);
    const bytes = XLSX.write(book, { type: "array", bookType: "xlsx" });
    const fileName = merchantExportFileName(new Date().toISOString().slice(0, 10), rows.length);

    // application/octet-stream, not the spreadsheet media type: supabase-js
    // reads only that (or JSON/PDF/...) as a Blob (export-residuals explains).
    return new Response(bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "no-store",
      },
    });
  }),
};

/* To invoke locally:

  1. Run `supabase start` and `supabase functions serve`
  2. Sign in as an admin to get an access token, then:

  curl -i --location --request POST 'http://127.0.0.1:54321/functions/v1/export-merchants' \
    --header 'Authorization: Bearer <ACCESS_TOKEN>' \
    --header 'Content-Type: application/json' \
    --data '{"merchant_ids":[1,2,3]}' \
    --output merchants.xlsx

  Expected: 200 with an .xlsx body, and one audit_log row (export_merchants)
            404 if none of the ids is a merchant the caller can see
            400 for no ids, more than 1000, a duplicate or a non-id
            403 for a rep or a deactivated admin; 401 with no valid JWT
*/
