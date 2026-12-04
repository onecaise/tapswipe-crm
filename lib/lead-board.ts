/**
 * The dashboard's lead board, pure (phases 3a/3b of
 * docs/design/merchants-and-dashboard.md, §3): the columns, the URL, and the
 * reducer the client applies optimistically and rolls back. No Supabase and
 * no React here, so tests/unit/lead-board.test.ts pins all of it.
 *
 * One column per stage in LEAD_STATUSES. There is NO "won" column, and the
 * board cannot make a lead won: a win is derived from an approved pre-app or a
 * merchant pointing back at the lead (lib/leads.ts), never stored. Leads whose
 * status is outside the vocabulary (the NOT VALID rows) are on no column --
 * there is nowhere to drop them back -- and are counted as needs_review.
 */

import { LEAD_STATUSES, LEAD_STATUS_LABELS, type LeadStatus } from "@/lib/leads";

/** Cards per column on first load, and per "Show more" (decision 11). */
export const BOARD_PAGE_SIZE = 20;

export const BOARD_STAGES = LEAD_STATUSES;

/** The columns a board read asks for. */
export const BOARD_CARD_COLUMNS = "id, agent_id, dba, contact_name, industry_vertical, next_followup_date, status, updated_at";

export type BoardCard = {
  id: number;
  agent_id: string;
  dba: string | null;
  contact_name: string | null;
  /** The card's second line (Part C). There is no estimated volume on a lead. */
  industry_vertical: string | null;
  next_followup_date: string | null;
  status: string;
  updated_at: string | null;
};

export type BoardState = {
  columns: Record<LeadStatus, BoardCard[]>;
  counts: Record<LeadStatus, number>;
};

/** A card's name everywhere it is spoken: the DBA, or a fallback that still identifies it. */
export function cardName(card: Pick<BoardCard, "dba" | "id">): string {
  return card.dba?.trim() ? card.dba.trim() : `Lead #${card.id}`;
}

export function stageLabel(stage: LeadStatus): string {
  return LEAD_STATUS_LABELS[stage];
}

/**
 * The leads list's order: next follow-up first (none last), then newest id.
 * The board reads in this order, and a moved card is placed by it.
 */
export function compareCards(a: BoardCard, b: BoardCard): number {
  const da = a.next_followup_date;
  const db = b.next_followup_date;
  if (da !== db) {
    if (da === null) return 1;
    if (db === null) return -1;
    return da < db ? -1 : 1;
  }
  return b.id - a.id;
}

/** Zeros for every stage, then the function's rows; strays go to needsReview. */
export function countsFromRows(rows: readonly { status: string; n: number | string }[]): {
  counts: Record<LeadStatus, number>;
  needsReview: number;
} {
  const counts = Object.fromEntries(BOARD_STAGES.map((s) => [s, 0])) as Record<LeadStatus, number>;
  let needsReview = 0;
  for (const row of rows) {
    const n = Number(row.n);
    if ((BOARD_STAGES as readonly string[]).includes(row.status)) counts[row.status as LeadStatus] += n;
    else needsReview += n;
  }
  return { counts, needsReview };
}

export function emptyColumns(): Record<LeadStatus, BoardCard[]> {
  return Object.fromEntries(BOARD_STAGES.map((s) => [s, [] as BoardCard[]])) as Record<LeadStatus, BoardCard[]>;
}

/**
 * Moves a card: out of `from`, into `to` at its sorted place, counts adjusted.
 * A card not in `from` (moved meanwhile) leaves the state as it was -- the
 * caller then treats the move as stale.
 */
export function moveCard(state: BoardState, id: number, from: LeadStatus, to: LeadStatus): BoardState {
  if (from === to) return state;
  const card = state.columns[from].find((c) => c.id === id);
  if (!card) return state;
  const moved: BoardCard = { ...card, status: to };
  return {
    columns: {
      ...state.columns,
      [from]: state.columns[from].filter((c) => c.id !== id),
      [to]: [...state.columns[to].filter((c) => c.id !== id), moved].sort(compareCards),
    },
    counts: {
      ...state.counts,
      [from]: Math.max(0, state.counts[from] - 1),
      [to]: state.counts[to] + 1,
    },
  };
}

/**
 * "Show more": the next page for one column, de-duplicated by id. Offsets can
 * shift by one when a card moves between fetches; skipping a card already on
 * the board makes that harmless.
 */
export function appendPage(state: BoardState, stage: LeadStatus, cards: readonly BoardCard[]): BoardState {
  const have = new Set(BOARD_STAGES.flatMap((s) => state.columns[s].map((c) => c.id)));
  const fresh = cards.filter((c) => !have.has(c.id) && c.status === stage);
  return {
    ...state,
    columns: { ...state.columns, [stage]: [...state.columns[stage], ...fresh] },
  };
}

/** How many of a column's leads are not on the board yet. */
export function remaining(state: BoardState, stage: LeadStatus): number {
  return Math.max(0, state.counts[stage] - state.columns[stage].length);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BoardParams = {
  /** An admin's one rep; always null for a rep (RLS is their filter). */
  rep: string | null;
  /** The one column a phone shows. */
  stage: LeadStatus;
};

/** The dashboard's untrusted query string, narrowed; anything malformed is dropped. */
export function parseBoardParams(
  raw: { rep?: string | string[]; stage?: string | string[] },
  isAdmin: boolean,
): BoardParams {
  const rep = typeof raw.rep === "string" && UUID.test(raw.rep) && isAdmin ? raw.rep.toLowerCase() : null;
  const stage =
    typeof raw.stage === "string" && (BOARD_STAGES as readonly string[]).includes(raw.stage)
      ? (raw.stage as LeadStatus)
      : "new";
  return { rep, stage };
}

/** A /dashboard href with the board's params; defaults omitted. */
export function boardHref(params: BoardParams, changes: Partial<BoardParams> = {}): string {
  const next = { ...params, ...changes };
  const query = new URLSearchParams();
  if (next.rep !== null) query.set("rep", next.rep);
  if (next.stage !== "new") query.set("stage", next.stage);
  const text = query.toString();
  return text === "" ? "/dashboard" : `/dashboard?${text}`;
}

/** The Lost reason's problem, or null. The database checks the same (22023). */
export function lostReasonProblem(reason: string): string | null {
  const trimmed = reason.trim();
  if (trimmed === "") return "Say why the lead was lost.";
  if (trimmed.length > 1000) return "Keep the reason to 1000 characters.";
  return null;
}

/** Open deals: every lead on a stage but Lost. */
export function openDeals(counts: Record<LeadStatus, number>): number {
  return BOARD_STAGES.filter((s) => s !== "lost").reduce((a, s) => a + counts[s], 0);
}

/** "Jane Q. Rep" -> "JR"; one name -> its first two letters; nothing -> "?". */
export function initials(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts.at(-1)![0]).toUpperCase();
}

/** "2026-11-24" is before today (local calendar). */
export function isOverdue(date: string | null, today: string): boolean {
  return date !== null && date.slice(0, 10) < today;
}
