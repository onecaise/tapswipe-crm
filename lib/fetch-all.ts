/**
 * Reads every row of a query, past PostgREST's silent row cap.
 *
 * PostgREST returns at most `max_rows` rows per request (1000:
 * `supabase/config.toml`, and the hosted default) and says nothing when it
 * stops there — no error, no header unless a count was asked for. A page that
 * reads "every ledger line" therefore shows the first thousand as if they were
 * all of them. That is how /payouts came to list July 2026 at $27,491.93
 * instead of $36,678.73 and drop two months entirely
 * (docs/claude/perf-audit.md §5.1, docs/claude/row-cap-sweep.md).
 *
 * `page(from, to)` builds the query afresh for each page and ends with
 * `.range(from, to)`. Its order MUST be total — end on a unique column (`id`)
 * — or rows can repeat or vanish between pages. Stops at the first short page,
 * so a result under one page costs exactly the one request it cost before.
 *
 * PAGE_SIZE must not exceed max_rows: a cap below it makes every page "short"
 * and the loop would stop after the first. tests/unit/fetch-all.test.ts pins
 * the local config to it; the hosted value is a dashboard setting (Settings →
 * API → Max rows) that must stay at 1000 or above.
 *
 * Each page is its own request, so a write landing between two pages can be
 * seen half. Every caller is a read-only page render; a commit mid-render
 * shows correctly on the next load.
 */
export const PAGE_SIZE = 1000;

type PageResult<T> = PromiseLike<{
  data: T[] | null;
  error: { message: string } | null;
}>;

export async function fetchAllPages<T>(
  page: (from: number, to: number) => PageResult<T>,
): Promise<{ data: T[]; error: null } | { data: null; error: { message: string } }> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return { data: rows, error: null };
  }
}

/**
 * fetchAllPages for an `.in()` lookup by id, in chunks of ID_CHUNK ids. A
 * filter of a thousand ids is a URL of several kilobytes; chunking keeps each
 * request well under the gateway's limit, and each chunk is still paged. The
 * chunks run together; rows come back in chunk order.
 */
export const ID_CHUNK = 200;

export async function fetchAllByIds<T, I>(
  ids: readonly I[],
  page: (chunk: I[], from: number, to: number) => PageResult<T>,
): Promise<{ data: T[]; error: null } | { data: null; error: { message: string } }> {
  const chunks: I[][] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
  const results = await Promise.all(
    chunks.map((part) => fetchAllPages((from, to) => page(part, from, to))),
  );
  const rows: T[] = [];
  for (const result of results) {
    if (result.error) return result;
    rows.push(...result.data);
  }
  return { data: rows, error: null };
}
