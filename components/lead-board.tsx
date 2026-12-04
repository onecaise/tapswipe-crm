import Link from "next/link";

import { createClient } from "@/lib/supabase/server";
import {
  BOARD_CARD_COLUMNS,
  BOARD_PAGE_SIZE,
  BOARD_STAGES,
  countsFromRows,
  emptyColumns,
  openDeals,
  type BoardCard,
  type BoardParams,
} from "@/lib/lead-board";
import { FilterSelect } from "@/components/filter-select";
import { LeadBoardClient } from "@/components/lead-board-client";
import { Button } from "@/components/ui/button";
import { PipelineMenu } from "@/components/pipeline-menu";

/**
 * The lead board's server half (phase 3a of
 * docs/design/merchants-and-dashboard.md, §3.3): the column counts from the
 * invoker lead_board_counts(), and the first 20 cards of each column in the
 * leads list's order -- seven reads in parallel, every one RLS-scoped, so a
 * rep's board is their own leads and an admin's is everyone's (or one rep's,
 * from ?rep=). No agent filter in application code for a rep.
 */
export async function LeadBoard({
  params,
  isAdmin,
  ownerId = null,
}: {
  params: BoardParams;
  isAdmin: boolean;
  /** An admin's "My accounts" narrowing (lib/account-scope.ts); wins over ?rep=. */
  ownerId?: string | null;
}) {
  const supabase = await createClient();
  const filterRep = ownerId ?? params.rep;

  const column = (stage: string) => {
    // row-cap: ranged to one column page below
    let query = supabase.from("leads").select(BOARD_CARD_COLUMNS).eq("status", stage);
    if (filterRep !== null) query = query.eq("agent_id", filterRep);
    return query
      .order("next_followup_date", { ascending: true, nullsFirst: false })
      .order("id", { ascending: false })
      .range(0, BOARD_PAGE_SIZE - 1);
  };

  const [countsResult, people, ...columns] = await Promise.all([
    supabase.rpc("lead_board_counts", { agent_id_input: filterRep }),
    isAdmin
      ? supabase.from("profiles").select("id, full_name, is_active").order("full_name")
      : Promise.resolve({ data: [] as { id: string; full_name: string; is_active: boolean }[], error: null }),
    ...BOARD_STAGES.map(column),
  ]);

  const failed = countsResult.error ?? columns.find((c) => c.error)?.error ?? null;
  if (failed) {
    return <p className="text-sm text-destructive">Could not load the lead board: {failed.message}</p>;
  }

  const { counts, needsReview } = countsFromRows((countsResult.data ?? []) as { status: string; n: number }[]);
  const cards = emptyColumns();
  BOARD_STAGES.forEach((stage, i) => {
    cards[stage] = (columns[i].data ?? []) as BoardCard[];
  });

  const profiles = (people.data ?? []) as { id: string; full_name: string; is_active: boolean }[];
  const repNames = Object.fromEntries(profiles.map((p) => [p.id, p.full_name]));
  const today = new Date().toISOString().slice(0, 10);
  const deals = openDeals(counts);

  // One rounded card, ISO Hub's structure in TapSwipe's tokens (Part C): the
  // title and a "…" menu, the summary line, the columns, a footer. Cosmetic
  // only -- every read, control and selector below is the board as built.
  return (
    <section
      aria-labelledby="lead-board-heading"
      className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:p-5"
      data-testid="sales-pipeline"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="lead-board-heading" className="text-lg font-semibold">
            Sales pipeline
          </h2>
          {/* No "est. monthly volume": leads store no estimated volume. */}
          <p className="text-sm text-muted-foreground" data-testid="pipeline-summary">
            {deals} open {deals === 1 ? "deal" : "deals"}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
        {isAdmin && ownerId === null && (
          // A plain GET form, like the merchants filters: works without JS,
          // and the rep lives in the URL. The stage rides along for a phone.
          <form method="get" action="/dashboard" className="flex items-end gap-2">
            <FilterSelect
              idPrefix="board"
              name="rep"
              label="Rep"
              value={params.rep ?? ""}
              anyLabel="All reps"
              options={profiles.filter((p) => p.is_active).map((p) => ({ value: p.id, label: p.full_name }))}
            />
            {params.stage !== "new" && <input type="hidden" name="stage" value={params.stage} />}
            <Button type="submit" size="sm" variant="outline" className="min-h-9">
              Show
            </Button>
          </form>
        )}
          <PipelineMenu />
        </div>
      </div>

      {needsReview > 0 && (
        <p className="text-sm" data-testid="needs-review">
          {needsReview} {needsReview === 1 ? "lead needs" : "leads need"} a stage —{" "}
          <Link href="/leads" className="underline underline-offset-4">
            review
          </Link>
        </p>
      )}

      <LeadBoardClient
        // A new board for a new rep filter; a refresh hands the same key new props.
        key={filterRep ?? "all"}
        initial={{ columns: cards, counts }}
        params={params}
        isAdmin={isAdmin}
        ownerId={ownerId}
        repNames={repNames}
        today={today}
      />

      <p className="border-t pt-3 text-xs text-muted-foreground" data-testid="pipeline-footer">
        Current as of {new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${today}T00:00:00Z`))}
      </p>
    </section>
  );
}
