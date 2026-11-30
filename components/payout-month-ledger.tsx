"use client";

import { createContext, useContext, useId, useState } from "react";
import { ChevronRightIcon, SearchIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * The interactive shell of the monthly payout page (docs/design/payouts-month-page.md):
 * the filter, Expand all / Collapse all, a disclosure per rep and per override
 * group, and rows that hide when the filter does not match them.
 *
 * Every line is still rendered on the SERVER and passed in as children; this
 * file only decides what is hidden. Collapsed and filtered-out content stays
 * in the DOM with `hidden` rather than unmounting, for one reason that is not
 * cosmetic: the privacy specs assert "this page never shows X" with
 * toHaveCount(0), and an unmounted group would make that pass for the wrong
 * reason. Nothing here computes a figure; every total arrives as rendered text.
 */

type MonthState = {
  query: string;
  /** Incremented by Expand all / Collapse all; a rep's own toggle made at an older value is overridden. */
  bulk: { version: number; open: boolean };
};

const MonthContext = createContext<MonthState>({ query: "", bulk: { version: 0, open: false } });
const MonthSetters = createContext<{
  setQuery: (query: string) => void;
  setAll: (open: boolean) => void;
}>({ setQuery: () => {}, setAll: () => {} });

/** What a rep's lines are filtered by: empty when the rep itself matched, so every line shows. */
const LineQuery = createContext("");

const normalise = (value: string) => value.trim().toLocaleLowerCase();
const matches = (text: string, query: string) => query === "" || normalise(text).includes(query);

export function PayoutMonthProvider({ children }: { children: React.ReactNode }) {
  const [query, setRawQuery] = useState("");
  const [bulk, setBulk] = useState({ version: 0, open: false });
  return (
    <MonthSetters.Provider
      value={{
        setQuery: (next) => setRawQuery(normalise(next)),
        setAll: (open) => setBulk((current) => ({ version: current.version + 1, open })),
      }}
    >
      <MonthContext.Provider value={{ query, bulk }}>{children}</MonthContext.Provider>
    </MonthSetters.Provider>
  );
}

/** The filter box and the two bulk toggles. Only worth showing when there is more than one rep. */
export function PayoutMonthToolbar({ showBulk }: { showBulk: boolean }) {
  const { setQuery, setAll } = useContext(MonthSetters);
  const id = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full min-w-0 sm:w-auto sm:max-w-xs sm:flex-1">
        <SearchIcon
          size={16}
          aria-hidden
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
        />
        <label htmlFor={id} className="sr-only">
          Filter by rep, MID or merchant
        </label>
        {/* type=search: role "searchbox", so the "no figure is a textbox" checks still mean what they say. */}
        <input
          id={id}
          type="search"
          placeholder="Filter by rep, MID or merchant"
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
          className="flex h-9 w-full rounded-md border border-input bg-transparent py-1 pl-8 pr-3 text-base transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:text-sm"
        />
      </div>
      {showBulk && (
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={() => setAll(true)}>
            Expand all
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setAll(false)}>
            Collapse all
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * One rep: a compact row (the h2 is the disclosure button) and, when open,
 * their lines. `summary` is the row's figures, rendered by the page.
 *
 * Open is decided in this order: a filter that matched one of the rep's
 * lines (not the rep's name) forces it open; otherwise the latest of the
 * rep's own toggle and Expand / Collapse all wins; otherwise `defaultOpen`.
 */
export function PayoutRepGroup({
  name,
  agentNumber,
  repText,
  lineTexts,
  defaultOpen,
  summary,
  children,
}: {
  name: string;
  agentNumber: string;
  /** What the filter matches the rep by: the name and agent number. */
  repText: string;
  /** What the filter matches each line by: MID and merchant name. */
  lineTexts: readonly string[];
  defaultOpen: boolean;
  summary: React.ReactNode;
  children: React.ReactNode;
}) {
  const { query, bulk } = useContext(MonthContext);
  const [own, setOwn] = useState<{ open: boolean; version: number } | null>(null);
  const bodyId = useId();

  const repMatch = matches(repText, query);
  const lineMatch = query !== "" && lineTexts.some((text) => matches(text, query));
  const chosen =
    own !== null && own.version === bulk.version
      ? own.open
      : bulk.version > 0
        ? bulk.open
        : defaultOpen;
  const open = (!repMatch && lineMatch) || chosen;

  return (
    <section
      data-testid="payout-rep"
      hidden={!repMatch && !lineMatch}
      className="rounded-xl border bg-card"
    >
      <div className="relative flex flex-col gap-2 p-4 lg:flex-row lg:items-center lg:justify-between lg:gap-6">
        <h2 className="min-w-0 text-base font-semibold tracking-tight">
          {/* The button's ::after covers the whole row, so the row is the
              target; the statement link in the summary sits above it. */}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOwn({ open: !open, version: bulk.version })}
            className="inline-flex max-w-full items-center gap-2 text-left after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-1 focus-visible:after:ring-ring"
          >
            <ChevronRightIcon
              size={16}
              aria-hidden
              className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
            />
            {/* One inline run, as the old heading was: flex items would join
                the name and number with a space in the accessible name.
                The agent number, because it is what the processor's report
                says and what an admin reconciles against. Monospace so 0/O
                and 1/l are separable. */}
            <span className="min-w-0 truncate">
              {name}
              <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">
                {agentNumber}
              </span>
            </span>
          </button>
        </h2>
        {summary}
      </div>
      {/* `hidden` alone is not enough here: the `flex` utility would beat the
          [hidden] rule and leave a collapsed rep on screen. */}
      <div
        id={bodyId}
        hidden={!open}
        className={cn("min-w-0 flex-col gap-4 border-t p-4", open ? "flex" : "hidden")}
      >
        <LineQuery.Provider value={repMatch ? "" : query}>{children}</LineQuery.Provider>
      </div>
    </section>
  );
}

/** A table row that hides when the filter matched lines but not this one. */
export function PayoutFilterRow({
  text,
  className,
  testId,
  children,
}: {
  text: string;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  const query = useContext(LineQuery);
  return (
    <TableRow data-testid={testId} hidden={!matches(text, query)} className={className}>
      {children}
    </TableRow>
  );
}

/**
 * A collapsed group of override lines: its header is the count and the
 * subtotal, its body the lines. Opens by itself while a filter matches one
 * of its lines, and hides entirely while a filter matches none of them.
 */
export function PayoutLineGroup({
  label,
  count,
  subtotal,
  lineTexts,
  children,
}: {
  label: string;
  count: number;
  subtotal: React.ReactNode;
  lineTexts: readonly string[];
  children: React.ReactNode;
}) {
  const query = useContext(LineQuery);
  const [own, setOwn] = useState(false);
  const bodyId = useId();
  const lineMatch = query !== "" && lineTexts.some((text) => matches(text, query));
  const open = lineMatch || own;

  return (
    <div
      data-testid="payout-line-group"
      hidden={query !== "" && !lineMatch}
      className="rounded-lg border"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOwn(!open)}
        className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <ChevronRightIcon
          size={16}
          aria-hidden
          className={cn("shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
        />
        <span className="font-medium">{label}</span>
        <span className="text-muted-foreground">{count}</span>
        <span className="ml-auto font-medium tabular-nums">{subtotal}</span>
      </button>
      <div id={bodyId} hidden={!open} className="border-t">
        {children}
      </div>
    </div>
  );
}
