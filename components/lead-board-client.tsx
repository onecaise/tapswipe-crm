"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import { CalendarIcon, ChevronDownIcon, GripVerticalIcon } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import {
  BOARD_CARD_COLUMNS,
  BOARD_PAGE_SIZE,
  BOARD_STAGES,
  appendPage,
  boardHref,
  cardName,
  initials,
  isOverdue,
  lostReasonProblem,
  moveCard,
  remaining,
  stageLabel,
  type BoardCard,
  type BoardParams,
  type BoardState,
} from "@/lib/lead-board";
import type { LeadStatus } from "@/lib/leads";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { STAGE_ACCENT } from "@/components/lead-board-stage-accent";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * The dashboard's lead board, interactive (phases 3a/3b of
 * docs/design/merchants-and-dashboard.md, §3.4-3.6).
 *
 * HOW A MOVE IS STORED. Every stage but Lost is the existing client UPDATE of
 * leads.status, conditional on the stage the board showed (`.eq("status",
 * from)`), with count: "exact": RLS ("update own or admin") decides whose lead
 * it is, the CHECKs decide what a stage may be, and zero rows means the lead
 * changed elsewhere. Lost asks for a reason first and goes through
 * move_lead_to_lost(), which saves the reason as a note in the same
 * transaction. Nothing here decides who may move what.
 *
 * OPTIMISTIC, WITH ROLLBACK. The card moves at once (lib/lead-board.ts's
 * reducer); a failure moves it back and says why in the live region, a stale
 * move moves it back and refreshes the board. One move per card at a time.
 *
 * DEVICES. One set of columns: below md only the stage in ?stage= is shown,
 * with the stage chips above it; from md all seven, scrolling sideways. The
 * drag handle exists only from md, so a phone never drags. Mouse drag starts
 * after 5px (a click on the DBA still navigates); touch drag after a 250ms
 * press (a swipe still scrolls the board); keyboard drag from the handle
 * (Space, then the arrow keys between columns, Space to drop, Escape to
 * cancel). "Move to…" on every card, every size, is the primary accessible
 * path.
 */

type InFlight = Set<number>;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/**
 * Keyboard drag moves a whole column per arrow press (the default moves 25px).
 *
 * The chosen column is RECORDED here, not left to collision detection: when
 * the next column sits past the middle of the scrolling board, the
 * KeyboardSensor scrolls the board instead of moving the card, so its "over"
 * can stay on the old column (measured: a keyboard drop from Contacted landed
 * back in Contacted). The column order is the board's, not the rects', so a
 * column scrolled out of view is still next.
 */
function columnKeyboardCoordinates(
  target: { current: LeadStatus | null },
  onChoose: (stage: LeadStatus) => void,
): KeyboardCoordinateGetter {
  return (event, { context }) => {
    if (event.code !== "ArrowRight" && event.code !== "ArrowLeft") return undefined;
    event.preventDefault();
    const from = (context.active?.data.current as { from?: LeadStatus } | undefined)?.from;
    const current = target.current ?? from;
    if (!current) return undefined;
    const at = BOARD_STAGES.indexOf(current);
    const next = BOARD_STAGES[event.code === "ArrowRight" ? at + 1 : at - 1];
    if (!next) return undefined;
    target.current = next;
    onChoose(next);
    const node = document.querySelector<HTMLElement>(`[data-stage="${next}"]`);
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
    const rect = context.droppableRects.get(next);
    return rect ? { x: rect.left + 8, y: rect.top + 48 } : undefined;
  };
}

/** The pointer's column for a mouse or a finger; the card's overlap for the keyboard. */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length > 0 ? hits : rectIntersection(args);
};

export function LeadBoardClient({
  initial,
  params,
  isAdmin,
  ownerId = null,
  repNames,
  today,
}: {
  initial: BoardState;
  params: BoardParams;
  isAdmin: boolean;
  /** An admin's "My accounts" narrowing; wins over params.rep, never in a URL. */
  ownerId?: string | null;
  /** Admin, all reps: each card's rep. Empty otherwise. */
  repNames: Record<string, string>;
  /** YYYY-MM-DD, for "overdue". */
  today: string;
}) {
  const router = useRouter();
  const filterRep = ownerId ?? params.rep;
  const [board, setBoard] = useState<BoardState>(initial);
  const [inFlight, setInFlight] = useState<InFlight>(() => new Set());
  const [message, setMessage] = useState("");
  const [lost, setLost] = useState<{ card: BoardCard; from: LeadStatus } | null>(null);
  const [dragging, setDragging] = useState<BoardCard | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [loadingMore, setLoadingMore] = useState<LeadStatus | null>(null);
  const [focusId, setFocusId] = useState<number | null>(null);
  const keyboardTarget = useRef<LeadStatus | null>(null);
  const draggingRef = useRef<BoardCard | null>(null);

  // Focus stays on the moved card in its new column (design §3.5): after the
  // render that put it there, on its Move to… button.
  // Waits for the card's save to finish: its Move to… button is disabled
  // while the move is in flight, and a disabled button cannot take focus.
  useEffect(() => {
    if (focusId === null || inFlight.has(focusId)) return;
    document.querySelector<HTMLElement>(`[data-card-id="${focusId}"] [data-card-focus]`)?.focus();
    setFocusId(null);
  }, [focusId, board, inFlight]);

  // A server refresh (after a stale move) hands down a new board.
  useEffect(() => setBoard(initial), [initial]);

  useEffect(() => {
    const query = window.matchMedia(REDUCED_MOTION);
    setReducedMotion(query.matches);
    const onChange = () => setReducedMotion(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: columnKeyboardCoordinates(keyboardTarget, (stage) => {
        const card = draggingRef.current;
        if (card) setMessage(`${cardName(card)} is over ${stageLabel(stage)}.`);
      }),
    }),
  );

  const focusCard = (id: number) => setFocusId(id);

  const setBusy = (id: number, busy: boolean) =>
    setInFlight((current) => {
      const next = new Set(current);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });

  const move = useCallback(
    async (card: BoardCard, from: LeadStatus, to: LeadStatus) => {
      if (from === to || inFlight.has(card.id)) return;
      if (to === "lost") {
        setLost({ card, from });
        return;
      }
      const name = cardName(card);
      setBusy(card.id, true);
      setBoard((state) => moveCard(state, card.id, from, to));
      focusCard(card.id);

      const { error, count } = await createClient()
        .from("leads")
        .update({ status: to, lost_reason: null }, { count: "exact" })
        .eq("id", card.id)
        .eq("status", from);

      setBusy(card.id, false);
      if (error) {
        setBoard((state) => moveCard(state, card.id, to, from));
        setMessage(`Could not move ${name}: ${error.message} It is back in ${stageLabel(from)}.`);
        return;
      }
      if (count === 0) {
        setBoard((state) => moveCard(state, card.id, to, from));
        setMessage("This lead was changed elsewhere. The board has been refreshed.");
        router.refresh();
        return;
      }
      setMessage(`Moved ${name} to ${stageLabel(to)}.`);
    },
    [inFlight, router],
  );

  const showMore = async (stage: LeadStatus) => {
    setLoadingMore(stage);
    // row-cap: ranged to one column page below
    let query = createClient()
      .from("leads")
      .select(BOARD_CARD_COLUMNS)
      .eq("status", stage);
    if (filterRep !== null) query = query.eq("agent_id", filterRep);
    const offset = board.columns[stage].length;
    const { data, error } = await query
      .order("next_followup_date", { ascending: true, nullsFirst: false })
      .order("id", { ascending: false })
      .range(offset, offset + BOARD_PAGE_SIZE - 1);
    setLoadingMore(null);
    if (error) {
      setMessage(`Could not load more ${stageLabel(stage)} leads: ${error.message}`);
      return;
    }
    setBoard((state) => appendPage(state, stage, (data ?? []) as BoardCard[]));
  };

  const cardOf = (id: unknown) => {
    for (const stage of BOARD_STAGES) {
      const found = board.columns[stage].find((c) => c.id === id);
      if (found) return found;
    }
    return null;
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const card = cardOf(active.id);
      return card ? `Picked up ${cardName(card)} from ${stageLabel(card.status as LeadStatus)}. Use the arrow keys to choose a stage.` : undefined;
    },
    onDragOver: ({ active, over }) => {
      const card = cardOf(active.id);
      return card && over ? `${cardName(card)} is over ${stageLabel(over.id as LeadStatus)}.` : undefined;
    },
    onDragEnd: ({ active, over }) => {
      const card = cardOf(active.id);
      if (!card) return undefined;
      if (!over || over.id === card.status) return `Move cancelled; ${cardName(card)} is still in ${stageLabel(card.status as LeadStatus)}.`;
      return over.id === "lost"
        ? `${cardName(card)} dropped on Lost. Say why it was lost.`
        : `Moving ${cardName(card)} to ${stageLabel(over.id as LeadStatus)}.`;
    },
    onDragCancel: ({ active }) => {
      const card = cardOf(active.id);
      return card ? `Move cancelled; ${cardName(card)} is still in ${stageLabel(card.status as LeadStatus)}.` : undefined;
    },
  };

  const onDragStart = (event: DragStartEvent) => {
    keyboardTarget.current = null;
    const card = cardOf(event.active.id);
    draggingRef.current = card;
    setDragging(card);
  };
  const onDragEnd = (event: DragEndEvent) => {
    const chosen = keyboardTarget.current;
    keyboardTarget.current = null;
    draggingRef.current = null;
    setDragging(null);
    const card = cardOf(event.active.id);
    // A keyboard drag's column is the one its arrows chose; a pointer's is
    // the one under it.
    const to = (chosen ?? event.over?.id) as LeadStatus | undefined;
    if (!card || !to) return;
    void move(card, card.status as LeadStatus, to);
  };
  const onDragCancel = () => {
    keyboardTarget.current = null;
    draggingRef.current = null;
    setDragging(null);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* The phone's stage chips: one column at a time, in the URL so Back works. */}
      <nav aria-label="Lead stages" className="md:hidden">
        <ul className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
          {BOARD_STAGES.map((stage) => (
            <li key={stage} className="shrink-0">
              <Link
                href={boardHref(params, { stage })}
                aria-current={params.stage === stage ? "page" : undefined}
                className={cn(
                  "inline-flex min-h-11 items-center rounded-full px-3.5 text-xs font-semibold",
                  params.stage === stage ? "bg-foreground text-card" : "bg-muted text-muted-foreground",
                )}
                scroll={false}
              >
                {stageLabel(stage)} {board.counts[stage]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragCancel={onDragCancel}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              "To move a lead, press Space to pick it up, the left and right arrow keys to choose a stage, and Space to drop it. Escape cancels. Or use the Move to menu on the card.",
          },
        }}
      >
        <div className="flex gap-3 md:snap-x md:overflow-x-auto md:pb-2" data-testid="lead-board">
          {BOARD_STAGES.map((stage) => (
            <BoardColumn
              key={stage}
              stage={stage}
              cards={board.columns[stage]}
              count={board.counts[stage]}
              hiddenOnPhone={stage !== params.stage}
              more={remaining(board, stage)}
              loadingMore={loadingMore === stage}
              onShowMore={() => void showMore(stage)}
            >
              {board.columns[stage].map((card) => (
                <BoardCardItem
                  key={card.id}
                  card={card}
                  stage={stage}
                  busy={inFlight.has(card.id)}
                  repName={isAdmin && filterRep === null ? (repNames[card.agent_id] ?? null) : null}
                  today={today}
                  onMove={(to) => void move(card, stage, to)}
                />
              ))}
            </BoardColumn>
          ))}
        </div>
        <DragOverlay dropAnimation={reducedMotion ? null : undefined}>
          {dragging ? (
            <div className="w-56 rounded-lg border bg-card p-3 text-sm shadow-lg">
              <p className="font-semibold">{cardName(dragging)}</p>
              {dragging.contact_name && <p className="text-muted-foreground">{dragging.contact_name}</p>}
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <p aria-live="polite" role="status" className="min-h-5 text-sm" data-testid="board-status">
        {message}
      </p>

      {lost && (
        <LostDialog
          card={lost.card}
          from={lost.from}
          onClose={(outcome) => {
            const { card, from } = lost;
            setLost(null);
            if (outcome === "saved") {
              setBoard((state) => moveCard(state, card.id, from, "lost"));
              setMessage(`Moved ${cardName(card)} to Lost.`);
              focusCard(card.id);
            } else if (outcome === "stale") {
              setMessage("This lead was changed elsewhere. The board has been refreshed.");
              router.refresh();
            } else {
              setMessage(`Move cancelled; ${cardName(card)} is still in ${stageLabel(from)}.`);
              focusCard(card.id);
            }
          }}
        />
      )}
    </div>
  );
}

function BoardColumn({
  stage,
  cards,
  count,
  hiddenOnPhone,
  more,
  loadingMore,
  onShowMore,
  children,
}: {
  stage: LeadStatus;
  cards: BoardCard[];
  count: number;
  hiddenOnPhone: boolean;
  more: number;
  loadingMore: boolean;
  onShowMore: () => void;
  children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  const headingId = `board-column-${stage}`;
  return (
    <section
      ref={setNodeRef}
      // The region's name stays "Stage (count)": the stage name and the count
      // pill are separate elements now, and every spec finds a column by it.
      aria-label={`${stageLabel(stage)} (${count})`}
      data-stage={stage}
      className={cn(
        // relative: the sr-only text inside ("No leads here.", an owner's
        // name) is absolutely positioned, and without a positioned column its
        // containing block sat outside the board's scroll box, so a column
        // scrolled out of view widened the whole page (ui-cleanup.spec).
        "relative w-full shrink-0 flex-col gap-2 rounded-xl border border-t-4 bg-muted/30 p-2 md:w-60 md:snap-start",
        STAGE_ACCENT[stage],
        hiddenOnPhone ? "hidden md:flex" : "flex",
        isOver && "border-foreground",
      )}
    >
      <div className="flex items-center justify-between gap-2 px-1 pt-1">
        <h3 id={headingId} className="truncate text-sm font-semibold">
          {stageLabel(stage)}
        </h3>
        <span className="shrink-0 rounded-full bg-card px-2 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground ring-1 ring-border" data-testid="stage-count">
          {count}
        </span>
      </div>
      {cards.length === 0 ? (
        <p className="px-1 pb-2 text-sm text-muted-foreground">
          <span aria-hidden>—</span>
          <span className="sr-only">No leads here.</span>
        </p>
      ) : (
        <ul className="flex flex-col gap-2">{children}</ul>
      )}
      {more > 0 && (
        <div className="flex items-center justify-between gap-2 px-1">
          {/* "+N more" opens the Leads list at this stage; "Show N more"
              loads the next 20 here, as it always has. */}
          <Link
            href={`/leads?status=${stage}`}
            className="text-xs font-medium underline-offset-4 hover:underline"
            aria-label={`${more} more ${stageLabel(stage)} leads in the Leads list`}
          >
            +{more} more
          </Link>
          <Button type="button" variant="ghost" size="sm" className="min-h-11" disabled={loadingMore} onClick={onShowMore}>
            {loadingMore ? "Loading…" : `Show ${Math.min(more, BOARD_PAGE_SIZE)} more`}
          </Button>
        </div>
      )}
    </section>
  );
}

function BoardCardItem({
  card,
  stage,
  busy,
  repName,
  today,
  onMove,
}: {
  card: BoardCard;
  stage: LeadStatus;
  busy: boolean;
  repName: string | null;
  today: string;
  onMove: (to: LeadStatus) => void;
}) {
  const name = cardName(card);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: card.id,
    data: { from: stage },
    disabled: busy,
  });
  const overdue = isOverdue(card.next_followup_date, today);
  // The stage chosen from the menu, applied once the menu has CLOSED: moving
  // the card while the menu is open unmounts it mid-close, and its focus
  // restore then lands after the board has focused the moved card.
  const chosen = useRef<LeadStatus | null>(null);

  return (
    <li
      ref={setNodeRef}
      data-card-id={card.id}
      className={cn("rounded-lg border bg-card p-3 text-sm shadow-sm", isDragging && "opacity-50")}
    >
      <div className="flex items-start gap-2">
        {/* The drag handle, from md only: a phone never drags (decision 12). */}
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Drag ${name}`}
          className="-ml-1 hidden min-h-11 min-w-8 touch-manipulation items-center justify-center rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:inline-flex"
        >
          <GripVerticalIcon size={16} aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <Link href={`/leads/${card.id}`} className="min-w-0 break-words font-semibold underline-offset-4 hover:underline">
              {name}
            </Link>
            {/* The owner, only when the viewer sees more than their own book
                (an admin, everyone, no rep filter). Initials on screen, the
                full name for a screen reader and on hover. */}
            {repName && (
              <span
                className="flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-[10px] font-semibold text-muted-foreground"
                title={repName}
                data-testid="owner-chip"
              >
                <span aria-hidden>{initials(repName)}</span>
                <span className="sr-only">{repName}</span>
              </span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{card.industry_vertical?.trim() || `Lead #${card.id}`}</p>
          {card.contact_name && <p className="text-muted-foreground">{card.contact_name}</p>}
          <p
            className={cn("mt-1 flex items-center gap-1 text-xs", overdue ? "text-destructive" : "text-muted-foreground")}
            data-testid="card-status-line"
          >
            <CalendarIcon size={12} aria-hidden className="shrink-0" />
            {card.next_followup_date
              ? overdue
                ? `Follow up · Overdue · ${formatDate(card.next_followup_date)}`
                : `Follow up · ${formatDate(card.next_followup_date)}`
              : stageLabel(stage)}
          </p>
        </div>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2 min-h-11 w-full justify-between"
            disabled={busy}
            aria-label={`Move ${name} to…`}
            data-card-focus
          >
            Move to…
            <ChevronDownIcon size={14} aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-52"
          onCloseAutoFocus={(event) => {
            const to = chosen.current;
            if (to === null) return;
            chosen.current = null;
            // No focus back to this trigger: the card is about to move, and
            // the board focuses it in its new column.
            event.preventDefault();
            onMove(to);
          }}
        >
          <DropdownMenuLabel>Move {name} to</DropdownMenuLabel>
          {BOARD_STAGES.filter((s) => s !== stage).map((to) => (
            <DropdownMenuItem
              key={to}
              className="min-h-11"
              onSelect={() => {
                chosen.current = to;
              }}
            >
              {stageLabel(to)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/**
 * "Why was it lost?" -- required, non-blank, at most 1000 characters. Saving
 * calls move_lead_to_lost(), so the stage and the note land together. Cancel
 * leaves the card where it was. A native <dialog>, as the merchants bulk
 * dialog is (focus kept inside, Escape closes, focus returned).
 */
function LostDialog({
  card,
  from,
  onClose,
}: {
  card: BoardCard;
  from: LeadStatus;
  onClose: (outcome: "saved" | "stale" | "cancelled") => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const outcome = useRef<"saved" | "stale" | "cancelled">("cancelled");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    const handleClose = () => onClose(outcome.current);
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
    // Opened once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    const problem = lostReasonProblem(reason);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    const { data, error: rpcError } = await createClient().rpc("move_lead_to_lost", {
      lead_id_input: card.id,
      from_status_input: from,
      reason_input: reason.trim(),
    });
    setBusy(false);
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    outcome.current = data === true ? "saved" : "stale";
    ref.current?.close();
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby="lost-dialog-title"
      className="w-full max-w-none rounded-none border bg-card p-0 text-foreground backdrop:bg-foreground/40 sm:max-w-md sm:rounded-xl"
    >
      <div className="flex flex-col gap-4 p-5">
        <h2 id="lost-dialog-title" className="text-lg font-semibold">
          Why was {cardName(card)} lost?
        </h2>
        <div className="grid gap-1.5">
          <Label htmlFor="lost-reason">Reason (required)</Label>
          <Textarea
            id="lost-reason"
            rows={3}
            maxLength={1000}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <p className="text-xs text-muted-foreground">Saved on the lead and as a note, with your name.</p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => ref.current?.close()}>
            Cancel
          </Button>
          <Button type="button" className="min-h-11" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Move to Lost"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
