import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The guard against PostgREST's silent 1,000-row cap
 * (docs/claude/row-cap-sweep.md).
 *
 * PostgREST answers at most max_rows (1000) rows per request and says nothing
 * when it stops. Every read in app/, lib/ and components/ of a table that can
 * pass 1,000 rows (or of a report function returning a row per merchant)
 * must therefore be one of:
 *   * bounded by the request itself: `.range(`, `.limit(`, `.single()`,
 *     `.maybeSingle()`, or a `head: true` count;
 *   * inside fetchAllPages( / fetchAllByIds( (lib/fetch-all.ts);
 *   * a write (`.insert(`, `.update(`, `.upsert(`, `.delete(`);
 *   * or annotated `// row-cap: <why it stays small>` on one of the four lines
 *     above it, e.g. "one merchant's audit rows". The reason is the review.
 *
 * A new unpaged select fails here, naming the file and line.
 */

const LARGE_TABLES = [
  "audit_log",
  "ghost_sheets",
  "leads",
  "marketing_material_events",
  "merchant_import_rows",
  "merchant_list",
  "merchants",
  "notes",
  "pre_apps",
  "quote_line_items",
  "quotes",
  "rep_payout_import_rows",
  "rep_payout_rows",
  "support_ticket_replies",
  "support_tickets",
  "tasks",
  "user_import_rows",
];

/** Set-returning functions whose row count grows with the data. */
const LARGE_RPCS = ["rep_payout_summary", "merchant_processor_summary", "payout_period_summary"];

const BOUNDED = /\.range\(|\.limit\(|\.single\(\)|\.maybeSingle\(\)|head:\s*true/;
const WRITE = /^\.from\(\s*["'`][a-z_]+["'`]\s*\)\s*\.(insert|update|upsert|delete)\(/;

/** The statement from `index` on: to a `;` at depth 0, or the paren that closes around it. */
function statementFrom(source: string, index: number): string {
  let depth = 0;
  for (let i = index; i < source.length; i += 1) {
    const c = source[i];
    if (c === "(" || c === "[" || c === "{") depth += 1;
    else if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      if (depth < 0) return source.slice(index, i);
    } else if (c === ";" && depth === 0) return source.slice(index, i);
  }
  return source.slice(index);
}

/** Whether `index` sits inside a fetchAllPages(/fetchAllByIds( call's arguments. */
function insidePager(source: string, index: number): boolean {
  for (const name of ["fetchAllPages(", "fetchAllByIds("]) {
    let at = source.lastIndexOf(name, index);
    while (at !== -1) {
      // Unclosed at `index` means we are inside it.
      let depth = 0;
      for (let i = at + name.length - 1; i < index; i += 1) {
        if (source[i] === "(") depth += 1;
        else if (source[i] === ")") depth -= 1;
      }
      if (depth > 0) return true;
      at = source.lastIndexOf(name, at - 1);
    }
  }
  return false;
}

export function unpagedReads(source: string): { line: number; target: string }[] {
  const found: { line: number; target: string }[] = [];
  const pattern = /\.(from|rpc)\(\s*["'`]([a-z_]+)["'`]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const [, kind, name] = match;
    if (kind === "from" && !LARGE_TABLES.includes(name)) continue;
    if (kind === "rpc" && !LARGE_RPCS.includes(name)) continue;
    // supabase.storage.from("bucket") is not a table.
    if (/storage\s*$/.test(source.slice(Math.max(0, match.index - 12), match.index))) continue;

    const statement = statementFrom(source, match.index);
    if (WRITE.test(statement)) continue;
    if (BOUNDED.test(statement)) continue;
    if (insidePager(source, match.index)) continue;

    const line = source.slice(0, match.index).split("\n").length;
    const above = source.split("\n").slice(Math.max(0, line - 5), line).join("\n");
    if (/\/\/[ \t]*row-cap:[ \t]*\S/.test(above)) continue;

    found.push({ line, target: `${kind}:${name}` });
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe("the row-cap guard", () => {
  it("no unpaged read of a large table in app/, lib/ or components/", () => {
    const offenders = ["app", "lib", "components"]
      .flatMap(sourceFiles)
      .flatMap((file) =>
        unpagedReads(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).map(
          ({ line, target }) => `${file.replace(/\\/g, "/")}:${line} ${target}`,
        ),
      );
    expect(
      offenders,
      "Page it with fetchAllPages() (lib/fetch-all.ts), bound it, or say why it stays small with `// row-cap: <reason>`",
    ).toEqual([]);
  });

  describe("the detector", () => {
    it("flags an unpaged select of a large table", () => {
      expect(
        unpagedReads(`const { data } = await supabase.from("leads").select("*").order("id");`),
      ).toEqual([{ line: 1, target: "from:leads" }]);
    });

    it("flags a query built in steps and awaited bare", () => {
      expect(
        unpagedReads(`let query = supabase.from("rep_payout_rows").select("*");\nquery = query.eq("period", p);\nconst { data } = await query;`),
      ).toHaveLength(1);
    });

    it("flags a report function read in one request", () => {
      expect(unpagedReads(`await supabase.rpc("merchant_processor_summary", args);`)).toHaveLength(1);
    });

    it("passes a ranged, limited, single, counted or paged read, and a write", () => {
      for (const ok of [
        `supabase.from("leads").select("*").range(0, 19);`,
        `supabase.from("notes").select("*").limit(51);`,
        `supabase.from("merchants").select("*").eq("id", 1).maybeSingle();`,
        `supabase.from("merchants").select("id", { count: "exact", head: true });`,
        `fetchAllPages((from, to) => supabase.from("leads").select("*").order("id").range(from, to));`,
        `fetchAllPages((from, to) => {\n  let q = supabase.from("leads").select("*");\n  return q.range(from, to);\n});`,
        `supabase.from("notes").insert({ body }).select("id").single();`,
        `supabase.from("leads").update({ status }).eq("id", 1);`,
        `supabase.storage.from("documents").createSignedUrl(key, 60);`,
        `supabase.from("profiles").select("*");`,
      ]) {
        expect(unpagedReads(ok), ok).toEqual([]);
      }
    });

    it("passes an annotated read, and only with a reason", () => {
      expect(unpagedReads(`// row-cap: one ticket's replies\nsupabase.from("support_ticket_replies").select("*");`)).toEqual([]);
      expect(unpagedReads(`// row-cap:\nsupabase.from("support_ticket_replies").select("*");`)).toHaveLength(1);
    });
  });
});
