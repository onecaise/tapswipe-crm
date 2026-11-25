// The merchants list as a spreadsheet (phase 1b of
// docs/design/merchants-and-dashboard.md, §1.5 "Status and export"): the
// sheet export-merchants writes for the merchants an admin selected.
//
// Dependency-free, like the rest of _shared: it builds a SheetJS-shaped
// worksheet object out of plain cells (sheet-cells.ts), and the function hands
// that to SheetJS only to zip it. So every rule below is unit-tested in Node
// (tests/unit/merchant-sheet.test.ts), and the Next app reads the limit and
// the file name from here (lib/merchant-bulk.ts re-exports them).
//
// The owner chose Excel over CSV (decision 6) because Excel opening a CSV
// drops a MID's leading zeros. So:
//   - every text cell is t: "s" with no formula -- MIDs, agent codes and ZIPs
//     keep their leading zeros and letters;
//   - a text starting like a formula gets a visible leading quote;
//   - the rep's rate and the company rate are NUMBER cells, format 0.00;
//   - the date added is TEXT yyyy-mm-dd (the Reports file's month rule: a
//     date cell would be re-rendered in the reader's locale).

import { columnName, numberCell, textCell, type NumberCell, type TextCell } from "./sheet-cells.ts";

/** At most this many merchants per export (decision 4). */
export const MERCHANT_EXPORT_LIMIT = 1000;

export const RATE_FORMAT = "0.00";

/** One merchant as the file needs it: a row of the merchant_list view. */
export type MerchantExportRow = {
  id: number;
  dba: string;
  legal_business_name: string | null;
  mid: string | null;
  status: string;
  processor: string | null;
  split_agent_pct: number | string | null;
  split_company_pct: number | string | null;
  agent_name: string | null;
  agent_code: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  date_added: string | null;
};

/** The view's columns the function selects, in one place for the function and its tests. */
export const MERCHANT_EXPORT_SELECT =
  "id, dba, legal_business_name, mid, status, processor, split_agent_pct, split_company_pct, agent_name, agent_code, street, city, state, zip, date_added";

type Column = [header: string, cell: (row: MerchantExportRow) => TextCell | NumberCell | null];

/** The file's columns, in the design's order. */
export const MERCHANT_EXPORT_COLUMNS: readonly Column[] = [
  ["DBA", (r) => textCell(r.dba)],
  ["Legal name", (r) => textCell(r.legal_business_name)],
  ["MID", (r) => textCell(r.mid)],
  ["Status", (r) => textCell(r.status)],
  ["Processor", (r) => textCell(r.processor)],
  ["Rate", (r) => numberCell(r.split_agent_pct, RATE_FORMAT)],
  ["Company rate", (r) => numberCell(r.split_company_pct, RATE_FORMAT)],
  ["Owner name", (r) => textCell(r.agent_name)],
  ["Owner agent code", (r) => textCell(r.agent_code)],
  ["Street", (r) => textCell(r.street)],
  ["City", (r) => textCell(r.city)],
  ["State", (r) => textCell(r.state)],
  ["ZIP", (r) => textCell(r.zip)],
  ["Date added", (r) => textCell(r.date_added ? r.date_added.slice(0, 10) : null)],
];

export const MERCHANT_EXPORT_HEADERS = MERCHANT_EXPORT_COLUMNS.map(([header]) => header);

/** merchants-2026-11-25-14.xlsx: the day (UTC, yyyy-mm-dd) and how many merchants. */
export function merchantExportFileName(day: string, count: number): string {
  return `merchants-${day}-${count}.xlsx`;
}

/**
 * The request body's ids: 1 to MERCHANT_EXPORT_LIMIT distinct positive
 * integers. Returns the ids, or the message the function sends with its 400.
 */
export function parseMerchantExportIds(body: unknown): { ids: number[] } | { error: string } {
  const ids = (body as { merchant_ids?: unknown } | null)?.merchant_ids;
  if (!Array.isArray(ids) || ids.length === 0) {
    return { error: "merchant_ids must list at least one merchant" };
  }
  if (ids.length > MERCHANT_EXPORT_LIMIT) {
    return { error: `At most ${MERCHANT_EXPORT_LIMIT} merchants can be exported at once.` };
  }
  if (!ids.every((id) => Number.isSafeInteger(id) && (id as number) > 0)) {
    return { error: "merchant_ids must be merchant ids" };
  }
  if (new Set(ids).size !== ids.length) {
    return { error: "A merchant is listed twice." };
  }
  return { ids: ids as number[] };
}

export type MerchantSheet = {
  sheetName: string;
  /** A SheetJS worksheet: cells keyed A1, B1, ..., plus "!ref" and "!cols". */
  sheet: Record<string, unknown>;
};

/** The header row, then one row per merchant, in the order given. */
export function buildMerchantSheet(rows: readonly MerchantExportRow[]): MerchantSheet {
  const sheet: Record<string, unknown> = {};
  MERCHANT_EXPORT_COLUMNS.forEach(([header], c) => {
    sheet[`${columnName(c)}1`] = textCell(header);
  });
  rows.forEach((row, r) => {
    MERCHANT_EXPORT_COLUMNS.forEach(([, cell], c) => {
      const value = cell(row);
      if (value !== null) sheet[`${columnName(c)}${r + 2}`] = value;
    });
  });
  sheet["!ref"] = `A1:${columnName(MERCHANT_EXPORT_COLUMNS.length - 1)}${rows.length + 1}`;
  sheet["!cols"] = MERCHANT_EXPORT_COLUMNS.map(([header]) => ({
    wch: header === "Rate" || header === "Company rate" || header === "State" ? 12 : 24,
  }));
  return { sheetName: "Merchants", sheet };
}
