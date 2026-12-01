import { PageShell, type PageWidth } from "@/components/page-shell";

/**
 * The shapes the route-level loading.tsx files show while a page's data is on
 * its way (docs/claude/perf-audit.md, priority 1).
 *
 * Why they exist at all: for a dynamic route, a <Link> prefetch fetches the
 * route only down to the nearest loading.tsx. With none in the app, a click had
 * nothing it could paint until the server's whole answer arrived (320-730 ms
 * measured on production, 30 Nov 2026), so the old page just sat there. With
 * one, the shell and this skeleton are already in the browser and paint on the
 * click.
 *
 * Plain blocks in the muted token, no text and no figures: a skeleton must not
 * look like data. role="status" so a screen reader hears that something is
 * loading rather than silence.
 */
function Block({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-md bg-muted ${className}`} />;
}

function Header() {
  return (
    <div className="flex items-end justify-between gap-4">
      <div className="flex flex-col gap-2">
        <Block className="h-7 w-56" />
        <Block className="h-4 w-80 max-w-full" />
      </div>
      <Block className="hidden h-9 w-28 sm:block" />
    </div>
  );
}

function Rows({ count }: { count: number }) {
  return (
    <div className="flex flex-col divide-y rounded-xl border bg-card">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-4 p-4">
          <Block className="h-4 w-1/3" />
          <Block className="h-4 w-1/5" />
          <Block className="ml-auto h-4 w-16" />
        </div>
      ))}
    </div>
  );
}

function Cards({ count }: { count: number }) {
  return (
    <div className="grid gap-3 sm:grid-cols-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="h-[74px] animate-pulse rounded-xl border bg-card" />
      ))}
    </div>
  );
}

/** A whole page: header, then the shape its content takes. */
export function PageSkeleton({
  width = "list",
  shape = "list",
}: {
  width?: PageWidth;
  shape?: "list" | "dashboard" | "ledger";
}) {
  return (
    <PageShell width={width}>
      <div role="status" aria-label="Loading" className="flex flex-col gap-6">
        <Header />
        {shape === "dashboard" && (
          <>
            <Cards count={4} />
            <div className="flex gap-3 overflow-hidden">
              {Array.from({ length: 4 }, (_, i) => (
                <Block key={i} className="h-64 w-64 shrink-0 rounded-xl" />
              ))}
            </div>
          </>
        )}
        {shape === "ledger" && (
          <>
            <Cards count={4} />
            <Rows count={6} />
          </>
        )}
        {shape === "list" && (
          <>
            <Block className="h-9 w-72 max-w-full" />
            <Rows count={8} />
          </>
        )}
      </div>
    </PageShell>
  );
}

/** One merchant tab's body: the layout's header and tabs stay on screen above it. */
export function TabSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-4">
      <Rows count={5} />
    </div>
  );
}
