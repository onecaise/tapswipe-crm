/**
 * Round-trip tracer for the performance audit (docs/claude/perf-audit.md).
 *
 * Off unless PERF_TRACE=1 is in the server's environment, which nothing sets
 * outside a measurement run: on Vercel this function returns at its first line.
 * When on, every server-side fetch (PostgREST, GoTrue, Storage, Edge Functions)
 * is logged as one `[perf-trace]` JSON line on stdout with its start and end
 * times, so scripts/perf-measure.mjs can count a page's round trips and tell
 * the sequential ones from the parallel ones. URLs are logged without their
 * query string's values being anything but column lists and filters; no header
 * is logged, so no key or token reaches the log.
 */
export async function register() {
  if (process.env.PERF_TRACE !== "1") return;

  const original = globalThis.fetch;
  globalThis.fetch = async function tracedFetch(input, init) {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method =
      init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET");
    const start = performance.timeOrigin + performance.now();
    const response = await original(input, init);
    const headersAt = performance.timeOrigin + performance.now();
    // The body is measured from a clone, off the caller's path.
    response
      .clone()
      .arrayBuffer()
      .then((body) => {
        let rows: number | null = null;
        if ((response.headers.get("content-type") ?? "").includes("json")) {
          try {
            const parsed = JSON.parse(new TextDecoder().decode(body));
            if (Array.isArray(parsed)) rows = parsed.length;
          } catch {}
        }
        console.log(
          `[perf-trace] ${JSON.stringify({
            start,
            end: headersAt,
            method,
            path: url.pathname,
            query: decodeURIComponent(url.search).slice(0, 300),
            status: response.status,
            bytes: body.byteLength,
            rows,
            range: response.headers.get("content-range"),
            runtime: process.env.NEXT_RUNTIME,
          })}`,
        );
      })
      .catch(() => {});
    return response;
  };
}
