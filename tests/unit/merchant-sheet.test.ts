import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import {
  MERCHANT_EXPORT_HEADERS,
  MERCHANT_EXPORT_LIMIT,
  RATE_FORMAT,
  buildMerchantSheet,
  merchantExportFileName,
  parseMerchantExportIds,
  type MerchantExportRow,
} from "../../supabase/functions/_shared/merchant-sheet.ts";
import { FORMULA_TRIGGERS, numberCell, textCell } from "../../supabase/functions/_shared/sheet-cells.ts";
import * as reportSheets from "../../supabase/functions/_shared/report-sheets.ts";

/**
 * The merchants export's sheet (phase 1b of
 * docs/design/merchants-and-dashboard.md). The download against the running
 * function is tests/live/merchant-export.test.ts; this pins the cells: every
 * text cell t "s" with no formula, the two rates as 0.00 number cells, the
 * date as text, the formula guard, and the body rules.
 */

const row = (over: Partial<MerchantExportRow> = {}): MerchantExportRow => ({
  id: 1,
  dba: "Acme Pizza",
  legal_business_name: "Acme Pizza LLC",
  mid: "000123",
  status: "active",
  processor: "TSYS",
  split_agent_pct: "40.00",
  split_company_pct: "60.00",
  agent_name: "Jordan Ortiz",
  agent_code: "0103",
  street: "1 Main St",
  city: "Nashville",
  state: "TN",
  zip: "07201",
  date_added: "2026-10-12",
  ...over,
});

function roundTrip(rows: MerchantExportRow[]) {
  const built = buildMerchantSheet(rows);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, built.sheet as XLSX.WorkSheet, built.sheetName);
  const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
  const read = XLSX.read(bytes, { cellNF: true, cellFormula: true });
  return { name: read.SheetNames[0], sheet: read.Sheets[read.SheetNames[0]] };
}

describe("buildMerchantSheet", () => {
  it("writes the design's columns in order, then one row per merchant", () => {
    expect(MERCHANT_EXPORT_HEADERS).toEqual([
      "DBA", "Legal name", "MID", "Status", "Processor", "Rate", "Company rate",
      "Owner name", "Owner agent code", "Street", "City", "State", "ZIP", "Date added",
    ]);
    const { name, sheet } = roundTrip([row(), row({ id: 2, dba: "Bob's Deli", mid: "AB00123" })]);
    expect(name).toBe("Merchants");
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null });
    expect(grid[0]).toEqual(MERCHANT_EXPORT_HEADERS);
    expect(grid[1]).toEqual([
      "Acme Pizza", "Acme Pizza LLC", "000123", "active", "TSYS", 40, 60,
      "Jordan Ortiz", "0103", "1 Main St", "Nashville", "TN", "07201", "2026-10-12",
    ]);
    expect(grid[2][2]).toBe("AB00123");
  });

  it("keeps MIDs, agent codes and ZIPs as text with leading zeros, and no formula anywhere", () => {
    const { sheet } = roundTrip([row({ mid: "0004417", agent_code: "007", zip: "01234" })]);
    for (const [address, cell] of Object.entries(sheet).filter(([k]) => !k.startsWith("!")) as [string, XLSX.CellObject][]) {
      expect(cell.f, address).toBeUndefined();
    }
    expect(sheet.C2).toMatchObject({ t: "s", v: "0004417" });
    expect(sheet.I2).toMatchObject({ t: "s", v: "007" });
    expect(sheet.M2).toMatchObject({ t: "s", v: "01234" });
  });

  it("writes the two rates as number cells formatted 0.00, blank when null", () => {
    const built = buildMerchantSheet([row({ split_agent_pct: 12.5, split_company_pct: null })]);
    expect(built.sheet.F2).toEqual({ t: "n", v: 12.5, z: RATE_FORMAT });
    expect(built.sheet.G2).toBeUndefined();
  });

  it("writes the date added as yyyy-mm-dd text", () => {
    const built = buildMerchantSheet([row({ date_added: "2026-01-05T00:00:00+00:00" })]);
    expect(built.sheet.N2).toEqual({ t: "s", v: "2026-01-05" });
  });

  it("quotes a text that starts like a formula", () => {
    for (const trigger of FORMULA_TRIGGERS) {
      const built = buildMerchantSheet([row({ dba: `${trigger}HYPERLINK("x")` })]);
      expect(built.sheet.A2).toEqual({ t: "s", v: `'${trigger}HYPERLINK("x")` });
    }
  });

  it("stops on a rate that is not a number", () => {
    expect(() => buildMerchantSheet([row({ split_agent_pct: "abc" })])).toThrow();
    expect(() => buildMerchantSheet([row({ split_agent_pct: " " })])).toThrow();
  });

  it("sets the sheet range to the rows written", () => {
    expect(buildMerchantSheet([row(), row({ id: 2 })]).sheet["!ref"]).toBe("A1:N3");
    expect(buildMerchantSheet([]).sheet["!ref"]).toBe("A1:N1");
  });
});

describe("the shared cell helpers", () => {
  it("are the same functions report-sheets.ts exports", () => {
    expect(reportSheets.textCell).toBe(textCell);
    expect(reportSheets.FORMULA_TRIGGERS).toBe(FORMULA_TRIGGERS);
  });

  it("numberCell keeps the value as given and throws on NaN", () => {
    expect(numberCell("40.00", "0.00")).toEqual({ t: "n", v: 40, z: "0.00" });
    expect(numberCell(null, "0.00")).toBeNull();
    expect(() => numberCell("x", "0.00")).toThrow();
  });
});

describe("parseMerchantExportIds", () => {
  it("accepts 1 to 1000 distinct positive integer ids", () => {
    expect(parseMerchantExportIds({ merchant_ids: [3, 1] })).toEqual({ ids: [3, 1] });
    const limit = Array.from({ length: MERCHANT_EXPORT_LIMIT }, (_, i) => i + 1);
    expect(parseMerchantExportIds({ merchant_ids: limit })).toEqual({ ids: limit });
  });

  it("refuses everything else with a message", () => {
    for (const body of [
      null, {}, { merchant_ids: [] }, { merchant_ids: "1,2" },
      { merchant_ids: Array.from({ length: MERCHANT_EXPORT_LIMIT + 1 }, (_, i) => i + 1) },
      { merchant_ids: [1, 1] }, { merchant_ids: [0] }, { merchant_ids: [-2] }, { merchant_ids: [1.5] },
      { merchant_ids: ["1"] }, { merchant_ids: [null] },
    ]) {
      expect("error" in parseMerchantExportIds(body), JSON.stringify(body)?.slice(0, 60)).toBe(true);
    }
  });
});

describe("merchantExportFileName", () => {
  it("names the day and the count", () => {
    expect(merchantExportFileName("2026-11-25", 14)).toBe("merchants-2026-11-25-14.xlsx");
  });
});
