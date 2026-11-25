"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";

import { createClient } from "@/lib/supabase/client";
import { loadMerchantIds } from "@/lib/merchants-data";
import type { MerchantListParams } from "@/lib/merchants";
import { MERCHANT_BULK_LIMIT, MERCHANT_EXPORT_LIMIT } from "@/lib/merchant-bulk";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  MerchantBulkDialog,
  type BulkAction,
  type MerchantAgentChoice,
} from "@/components/merchant-bulk-dialog";

/**
 * Selection and the bulk bar for the merchants list (admin only; phases 1b/1c
 * of docs/design/merchants-and-dashboard.md, §1.5). The page renders this
 * provider only for an admin, so a rep has no checkboxes at all; the
 * functions behind every action refuse a non-admin regardless.
 *
 * SELECTION IS PAGE STATE. The page keys this provider by its URL, so a
 * filter, sort, size or page change mounts a fresh one with nothing selected
 * (the bar says so). "Select all N matching" selects the FILTER, not ids: the
 * ids are resolved through the same filters, with the caller's own session,
 * when the admin acts (loadMerchantIds), and a preview then lists exactly
 * those merchants; the apply sends the previewed ids, never the filter again.
 */

type Selection = {
  isSelected: (id: number) => boolean;
  toggle: (id: number, on: boolean) => void;
  pageState: boolean | "indeterminate";
  setPage: (on: boolean) => void;
};

const SelectionContext = createContext<Selection | null>(null);

function useSelection(): Selection {
  const value = useContext(SelectionContext);
  if (!value) throw new Error("Merchant selection controls must sit inside MerchantBulkProvider.");
  return value;
}

export function MerchantBulkProvider({
  params,
  total,
  pageIds,
  agents,
  processors,
  children,
}: {
  params: MerchantListParams;
  /** The filtered total the page counted. */
  total: number;
  /** The merchants on this page, in order. */
  pageIds: number[];
  agents: MerchantAgentChoice[];
  processors: { code: string }[];
  children: React.ReactNode;
}) {
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [action, setAction] = useState<BulkAction | null>(null);

  const toggle = useCallback(
    (id: number, on: boolean) => {
      if (allMatching) {
        // Unticking one row of "all matching" leaves this page's rows, less that one.
        setAllMatching(false);
        setSelected(new Set(pageIds.filter((pageId) => on || pageId !== id)));
        return;
      }
      setSelected((current) => {
        const next = new Set(current);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      });
    },
    [allMatching, pageIds],
  );

  const onPage = pageIds.filter((id) => selected.has(id)).length;
  const pageState: Selection["pageState"] =
    allMatching || (pageIds.length > 0 && onPage === pageIds.length)
      ? true
      : onPage > 0
        ? "indeterminate"
        : false;

  const setPage = useCallback(
    (on: boolean) => {
      setAllMatching(false);
      setSelected(on ? new Set(pageIds) : new Set());
    },
    [pageIds],
  );

  const clear = () => {
    setAllMatching(false);
    setSelected(new Set());
  };

  const count = allMatching ? total : selected.size;

  const resolveIds = useCallback(
    async (limit: number): Promise<{ ids: number[] } | { error: string }> => {
      if (!allMatching) return { ids: [...selected].sort((a, b) => a - b) };
      try {
        const result = await loadMerchantIds(createClient(), params, limit);
        if (result.total > limit) {
          return { error: `${result.total} merchants match now. Narrow the filters to ${limit} or fewer.` };
        }
        return { ids: result.ids };
      } catch (error) {
        return { error: error instanceof Error ? error.message : "Could not load the matching merchants." };
      }
    },
    [allMatching, params, selected],
  );

  const selection = useMemo<Selection>(
    () => ({ isSelected: (id) => allMatching || selected.has(id), toggle, pageState, setPage }),
    [allMatching, selected, toggle, pageState, setPage],
  );

  const tooManyToChange = count > MERCHANT_BULK_LIMIT;
  const tooManyToExport = count > MERCHANT_EXPORT_LIMIT;
  const pageFull = pageIds.length > 0 && onPage === pageIds.length;

  return (
    <SelectionContext.Provider value={selection}>
      {/* The page checkbox for the card layout, which has no header row. */}
      <label className="flex min-h-11 items-center gap-3 text-sm lg:hidden">
        <Checkbox
          checked={pageState}
          onCheckedChange={(checked) => setPage(checked === true)}
          aria-label="Select every merchant on this page"
        />
        Select this page
      </label>

      {children}

      {/* Room for the fixed bar below lg, so it never covers the last card. */}
      {count > 0 && <div aria-hidden className="h-56 lg:hidden" />}

      {count > 0 && (
        <section
          aria-label="Bulk actions"
          className={cn(
            // A sticky bar at the bottom of the viewport on a phone and iPad;
            // inline under the table on lg, where there is room.
            "fixed inset-x-0 bottom-0 z-30 border-t bg-card px-4 py-3 shadow-lg",
            "lg:static lg:z-auto lg:rounded-xl lg:border lg:shadow-none",
          )}
        >
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span aria-live="polite" className="font-semibold" data-testid="bulk-count">
                {allMatching
                  ? `All ${total} matching selected`
                  : `${count} selected`}
              </span>
              {!allMatching && pageFull && total > pageIds.length && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto min-h-11 px-0"
                  disabled={total > MERCHANT_EXPORT_LIMIT}
                  onClick={() => setAllMatching(true)}
                >
                  Select all {total} matching the filters
                </Button>
              )}
              <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={clear}>
                Clear selection
              </Button>
            </div>
            {!allMatching && pageFull && total > MERCHANT_EXPORT_LIMIT && (
              <p className="text-xs text-muted-foreground">
                {total} match. Narrow the filters to {MERCHANT_EXPORT_LIMIT} or fewer to select them all.
              </p>
            )}
            {tooManyToChange && (
              <p className="text-xs text-muted-foreground" data-testid="bulk-limit-note">
                {count} selected. Narrow the filters to {MERCHANT_BULK_LIMIT} or fewer to change them together;
                up to {MERCHANT_EXPORT_LIMIT} can be exported.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className="min-h-11" disabled={tooManyToChange} onClick={() => setAction("move")}>
                Assign agent
              </Button>
              <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={tooManyToChange} onClick={() => setAction("status")}>
                Change status
              </Button>
              <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={tooManyToChange} onClick={() => setAction("processor")}>
                Update processor
              </Button>
              <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={tooManyToExport} onClick={() => setAction("export")}>
                Export Excel
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              The selection clears when you change the filters, sort or page.
            </p>
          </div>
        </section>
      )}

      {action && (
        <MerchantBulkDialog
          action={action}
          count={count}
          resolveIds={resolveIds}
          agents={agents}
          processors={processors}
          onClose={(changed) => {
            setAction(null);
            if (changed) clear();
          }}
        />
      )}
    </SelectionContext.Provider>
  );
}

/** One row's checkbox: the list's leading column (the /tasks pattern). */
export function MerchantSelectBox({ id, dba }: { id: number; dba: string }) {
  const { isSelected, toggle } = useSelection();
  return (
    <Checkbox
      checked={isSelected(id)}
      onCheckedChange={(checked) => toggle(id, checked === true)}
      aria-label={`Select ${dba}`}
      // A 44×44 hit area around the 16px box, as on /tasks.
      className="relative after:absolute after:-inset-[15px] after:content-['']"
    />
  );
}

/** The table header's "this page" checkbox. */
export function MerchantSelectPageBox() {
  const { pageState, setPage } = useSelection();
  return (
    <Checkbox
      checked={pageState}
      onCheckedChange={(checked) => setPage(checked === true)}
      aria-label="Select every merchant on this page"
    />
  );
}
