// Spreadsheet cell helpers shared by the two Excel exports: the Reports
// (report-sheets.ts, export-report) and the merchants list
// (merchant-sheet.ts, export-merchants). Moved out of report-sheets.ts in
// phase 1b of docs/design/merchants-and-dashboard.md rather than copied, so
// the two files cannot drift on the rule that matters most:
//
//   - every text cell is typed string (t: "s") and never carries a formula
//     (`f`), so an MID or agent code keeps its leading zeros and its letters;
//   - text whose first character is a formula trigger (FORMULA_TRIGGERS) is
//     ALSO prefixed with a single quote. A string cell is not evaluated on
//     open, but Excel re-parses it as a formula when someone edits the cell,
//     and a copy to CSV would carry it raw. The quote is visible in the cell;
//     that is the price of the guard.
//
// Dependency-free, like the rest of _shared: plain SheetJS-shaped cell
// objects, so the rules are unit-tested in Node without a Deno runtime.

/** A first character Excel, LibreOffice or Sheets may read as the start of a formula. */
export const FORMULA_TRIGGERS = ["=", "+", "-", "@", "\t", "\r"] as const;

export type TextCell = { t: "s"; v: string };
export type NumberCell = { t: "n"; v: number; z: string };

/**
 * A text cell: typed string whatever it looks like, so "000123" stays
 * "000123", and quoted when it starts like a formula. Blank for null or "".
 */
export function textCell(value: string | null | undefined): TextCell | null {
  if (value === null || value === undefined || value === "") return null;
  const triggered = (FORMULA_TRIGGERS as readonly string[]).includes(value[0]);
  return { t: "s", v: triggered ? `'${value}` : value };
}

/**
 * A number cell with a display format. A value that is not a finite number
 * throws, so a broken row stops the export rather than writing NaN. Blank for
 * null; a blank string throws too (Number("") would be 0).
 */
export function numberCell(value: number | string | null | undefined, format: string): NumberCell | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") {
    throw new Error("A figure came back blank.");
  }
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`A figure is not a number: ${String(value)}`);
  return { t: "n", v: n, z: format };
}

/** A1-style column letters: 0 -> A, 25 -> Z, 26 -> AA. */
export function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}
