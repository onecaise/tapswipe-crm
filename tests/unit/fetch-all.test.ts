import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { ID_CHUNK, PAGE_SIZE, fetchAllByIds, fetchAllPages } from "@/lib/fetch-all";

/**
 * lib/fetch-all.ts: reading past PostgREST's silent max_rows cap
 * (docs/claude/row-cap-sweep.md). The fake `table` below behaves like
 * PostgREST: a range request answers at most `cap` rows and never says it
 * stopped.
 */

function table(total: number, cap = PAGE_SIZE) {
  const calls: [number, number][] = [];
  const page = (from: number, to: number) => {
    calls.push([from, to]);
    const end = Math.min(to + 1, from + cap, total);
    const data = Array.from({ length: Math.max(0, end - from) }, (_, i) => from + i);
    return Promise.resolve({ data, error: null });
  };
  return { page, calls };
}

describe("fetchAllPages", () => {
  it("reads every row past the cap, in order, with no repeats", async () => {
    const t = table(2345);
    const { data } = await fetchAllPages(t.page);
    expect(data).toEqual(Array.from({ length: 2345 }, (_, i) => i));
    expect(t.calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it("costs one request when the result fits in a page", async () => {
    const t = table(37);
    expect((await fetchAllPages(t.page)).data).toHaveLength(37);
    expect(t.calls).toHaveLength(1);
  });

  it("asks once more after an exactly full page, and stops on the empty one", async () => {
    const t = table(2000);
    expect((await fetchAllPages(t.page)).data).toHaveLength(2000);
    expect(t.calls).toHaveLength(3);
  });

  it("returns the error and no rows when any page fails", async () => {
    let n = 0;
    const result = await fetchAllPages((from) => {
      n += 1;
      return Promise.resolve(
        n === 2
          ? { data: null, error: { message: "boom" } }
          : { data: Array.from({ length: PAGE_SIZE }, (_, i) => from + i), error: null },
      );
    });
    expect(result).toEqual({ data: null, error: { message: "boom" } });
  });

  it("PAGE_SIZE equals the local stack's max_rows: a lower cap would end the loop after one page", async () => {
    const config = readFileSync("supabase/config.toml", "utf8");
    expect(Number(/^max_rows\s*=\s*(\d+)/m.exec(config)?.[1])).toBe(PAGE_SIZE);
    // What a lower cap would do, so the pin above is not decoration.
    expect((await fetchAllPages(table(2345, 500).page)).data).toHaveLength(500);
  });
});

describe("fetchAllByIds", () => {
  it("splits the ids into chunks and pages each one", async () => {
    const ids = Array.from({ length: ID_CHUNK * 2 + 7 }, (_, i) => i);
    const seen: number[][] = [];
    const { data } = await fetchAllByIds(ids, (part, from, to) => {
      seen.push(part);
      return Promise.resolve({ data: part.slice(from, to + 1), error: null });
    });
    expect(seen.map((p) => p.length)).toEqual([ID_CHUNK, ID_CHUNK, 7]);
    expect(data).toEqual(ids);
  });

  it("returns the error when a chunk fails", async () => {
    const result = await fetchAllByIds([1, 2, 3], () =>
      Promise.resolve({ data: null, error: { message: "nope" } }),
    );
    expect(result.error).toEqual({ message: "nope" });
  });
});
