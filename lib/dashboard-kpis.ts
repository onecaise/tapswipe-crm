/**
 * The dashboard's KPI cards (Part C, docs/design/dashboard-kpis.md): the
 * filter row's URL, the period arithmetic, and turning the three invoker
 * aggregates' month rows into cards. Pure -- no Supabase, no React -- so
 * tests/unit/dashboard-kpis.test.ts pins all of it.
 *
 * Every figure is summed in Postgres (kpi_residual_months,
 * kpi_pre_app_months, kpi_ticket_months). What happens here is choosing
 * WHICH month rows a card reads, a division for the approval rate and the
 * sums across a few month rows -- never a ledger line.
 */

export const KPI_PERIODS = ["this_month", "last_month", "last_3", "last_6", "ytd", "custom"] as const;
export type KpiPeriod = (typeof KPI_PERIODS)[number];

export const KPI_PERIOD_LABELS: Record<KpiPeriod, string> = {
  this_month: "This month",
  last_month: "Last month",
  last_3: "Last 3 months",
  last_6: "Last 6 months",
  ytd: "Year to date",
  custom: "Custom",
};

export const KPI_COMPARES = ["previous", "last_year"] as const;
export type KpiCompare = (typeof KPI_COMPARES)[number];

export const KPI_COMPARE_LABELS: Record<KpiCompare, string> = {
  previous: "Previous period",
  last_year: "Same period last year",
};

/**
 * Last 3 months by default: residuals arrive a month or more after the month
 * they pay for, so "this month" usually has no closed residual month yet and
 * the residual cards would open empty.
 */
export const DEFAULT_KPI_PERIOD: KpiPeriod = "last_3";
export const DEFAULT_KPI_COMPARE: KpiCompare = "previous";

export type DateRange = { from: string; to: string };

export type KpiParams = {
  period: KpiPeriod;
  /** Custom only; YYYY-MM-DD. */
  from: string | null;
  to: string | null;
  compare: KpiCompare;
  processor: string | null;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value: unknown): string | null {
  if (typeof value !== "string" || !ISO_DATE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value;
}

/** The dashboard's untrusted query string, narrowed. Processors are validated against the list. */
export function parseKpiParams(
  raw: Record<string, string | string[] | undefined>,
  processors: readonly string[],
): KpiParams {
  const one = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : undefined);
  let period = (KPI_PERIODS as readonly string[]).includes(one("period") ?? "") ? (one("period") as KpiPeriod) : DEFAULT_KPI_PERIOD;
  let from = validDate(one("from"));
  let to = validDate(one("to"));
  if (period === "custom") {
    if (from === null || to === null) period = DEFAULT_KPI_PERIOD;
    else if (from > to) [from, to] = [to, from];
  }
  if (period !== "custom") {
    from = null;
    to = null;
  }
  const compare = (KPI_COMPARES as readonly string[]).includes(one("compare") ?? "") ? (one("compare") as KpiCompare) : DEFAULT_KPI_COMPARE;
  const p = one("processor");
  const processor = p !== undefined && processors.includes(p) ? p : null;
  return { period, from, to, compare, processor };
}

// --- month arithmetic, on YYYY-MM-DD strings, in UTC --------------------

export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

export function addMonths(date: string, n: number): string {
  const [y, m] = date.slice(0, 7).split("-").map(Number);
  const index = y * 12 + (m - 1) + n;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return `${year}-${String(month).padStart(2, "0")}-01`;
}

export function monthEnd(date: string): string {
  const next = new Date(`${addMonths(date, 1)}T00:00:00Z`);
  next.setUTCDate(0);
  return next.toISOString().slice(0, 10);
}

/** Whole months between two first-of-month dates, inclusive. */
function monthsSpanned(range: DateRange): number {
  const [fy, fm] = range.from.split("-").map(Number);
  const [ty, tm] = range.to.split("-").map(Number);
  return (ty * 12 + tm) - (fy * 12 + fm) + 1;
}

/** The selected period as dates, given today (YYYY-MM-DD). */
export function periodRange(params: Pick<KpiParams, "period" | "from" | "to">, today: string): DateRange {
  const thisMonth = monthStart(today);
  switch (params.period) {
    case "this_month":
      return { from: thisMonth, to: today };
    case "last_month":
      return { from: addMonths(thisMonth, -1), to: monthEnd(addMonths(thisMonth, -1)) };
    case "last_3":
      return { from: addMonths(thisMonth, -2), to: today };
    case "last_6":
      return { from: addMonths(thisMonth, -5), to: today };
    case "ytd":
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
    case "custom":
      return { from: params.from!, to: params.to! };
  }
}

/**
 * The comparison period: the same span immediately before (by whole months,
 * so "last 3 months" compares with the three before them), or the same dates a
 * year earlier.
 */
export function compareRange(range: DateRange, compare: KpiCompare): DateRange {
  if (compare === "last_year") {
    return { from: shiftYear(range.from), to: shiftYear(range.to) };
  }
  const months = monthsSpanned({ from: monthStart(range.from), to: monthStart(range.to) });
  const from = addMonths(monthStart(range.from), -months);
  return { from, to: monthEnd(addMonths(from, months - 1)) };
}

function shiftYear(date: string): string {
  const y = Number(date.slice(0, 4)) - 1;
  const rest = date.slice(4);
  // 29 Feb a year back is 28 Feb.
  return rest === "-02-29" ? `${y}-02-28` : `${y}${rest}`;
}

/** A month (its first day) overlaps the range. */
export function monthInRange(month: string, range: DateRange): boolean {
  return month <= range.to && monthEnd(month) >= range.from;
}

// --- the cards -----------------------------------------------------------

export type ResidualMonthRow = {
  period: string;
  volume: number | string | null;
  iso_net: number | string | null;
  net_yield_bps: number | string | null;
  active_merchants: number | string | null;
  new_live_merchants: number | string | null;
  at_risk_merchants: number | string | null;
  at_risk_amount: number | string | null;
  last_line_at: string | null;
};
export type PreAppMonthRow = { month: string; submitted: number | string; approved: number | string; declined: number | string };
export type TicketMonthRow = { month: string | null; opened: number | string; open_now: number | string; high_open_now: number | string };

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** The latest residual month inside a range, or null. Rows may come in any order. */
export function latestMonthIn(rows: readonly ResidualMonthRow[], range: DateRange): ResidualMonthRow | null {
  let best: ResidualMonthRow | null = null;
  for (const row of rows) {
    if (monthInRange(row.period, range) && (best === null || row.period > best.period)) best = row;
  }
  return best;
}

/** "Data as of" and "Residuals through", from every month the caller can see. */
export function dataFreshness(rows: readonly ResidualMonthRow[]): { asOf: string | null; through: string | null } {
  let asOf: string | null = null;
  let through: string | null = null;
  for (const row of rows) {
    if (row.last_line_at && (asOf === null || row.last_line_at > asOf)) asOf = row.last_line_at;
    if (through === null || row.period > through) through = row.period;
  }
  return { asOf, through };
}

/** Six months ending at `month`, oldest first; a month with no row is null. */
export function residualSeries(
  rows: readonly ResidualMonthRow[],
  month: string,
  pick: (row: ResidualMonthRow) => number | null,
  length = 6,
): (number | null)[] {
  const byMonth = new Map(rows.map((r) => [r.period, r]));
  return Array.from({ length }, (_, i) => {
    const row = byMonth.get(addMonths(month, i - (length - 1)));
    return row ? pick(row) : null;
  });
}

export type KpiKey =
  | "volume"
  | "iso_net"
  | "active"
  | "yield"
  | "new_live"
  | "at_risk"
  | "approval"
  | "tickets";

export type KpiCard = {
  key: KpiKey;
  label: string;
  /** Formatted for display; "—" when there is nothing to show. */
  value: string;
  /** The raw number the delta was computed from, or null. */
  raw: number | null;
  /** The comparison period's raw number, or null. */
  compareRaw: number | null;
  /** Below the number: a breakdown or the rule. */
  detail: string | null;
  /** Names the month or span the card reflects. */
  caption: string;
  series: (number | null)[];
  /** Up is good for every card but Revenue at risk. */
  higherIsBetter: boolean;
  format: "money" | "count" | "bps" | "pct";
};

export const MONTH_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
export const DAY_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export const monthLabel = (month: string) => MONTH_FORMAT.format(new Date(`${month.slice(0, 7)}-01T00:00:00Z`));
export const dayLabel = (day: string) => DAY_FORMAT.format(new Date(`${day.slice(0, 10)}T00:00:00Z`));

const MONEY = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const COUNT = new Intl.NumberFormat("en-US");

export function formatKpi(value: number | null, format: KpiCard["format"]): string {
  if (value === null || !Number.isFinite(value)) return "—";
  switch (format) {
    case "money":
      return MONEY.format(value);
    case "count":
      return COUNT.format(value);
    case "bps":
      return `${value.toFixed(1)} bps`;
    case "pct":
      return `${Math.round(value)}%`;
  }
}

/** The change against the comparison, as a signed percent, or null when there is none to state. */
export function deltaPct(raw: number | null, compareRaw: number | null): number | null {
  if (raw === null || compareRaw === null || compareRaw === 0) return null;
  return ((raw - compareRaw) / Math.abs(compareRaw)) * 100;
}

function spanLabel(range: DateRange): string {
  const a = monthLabel(range.from);
  const b = monthLabel(range.to);
  return a === b ? a : `${a} – ${b}`;
}

/** Revenue at risk's rule, stated on the card and in the design doc. */
export const AT_RISK_RULE = "Residual down more than 30% vs. its prior 3-month average";

export function buildKpiCards(input: {
  residual: readonly ResidualMonthRow[];
  preApps: readonly PreAppMonthRow[];
  tickets: readonly TicketMonthRow[];
  range: DateRange;
  compare: DateRange;
}): KpiCard[] {
  const { residual, range, compare } = input;
  const month = latestMonthIn(residual, range);
  const cmp = latestMonthIn(residual, compare);
  const residualCaption = month ? `${monthLabel(month.period)} · latest closed month` : `No closed month in ${spanLabel(range)}`;

  const residualCard = (
    key: KpiKey,
    label: string,
    pick: (row: ResidualMonthRow) => number | null,
    format: KpiCard["format"],
    extra: Partial<KpiCard> = {},
  ): KpiCard => {
    const raw = month ? pick(month) : null;
    return {
      key,
      label,
      value: formatKpi(raw, format),
      raw,
      compareRaw: cmp ? pick(cmp) : null,
      detail: null,
      caption: residualCaption,
      series: month ? residualSeries(residual, month.period, pick) : [],
      higherIsBetter: true,
      format,
      ...extra,
    };
  };

  // New live: every residual month inside the period, summed (a merchant has
  // one first month, so the sum is a count of merchants).
  const newLive = (r: DateRange) => {
    const months = residual.filter((row) => monthInRange(row.period, r));
    return months.length === 0 ? null : months.reduce((a, row) => a + num(row.new_live_merchants), 0);
  };
  const newLiveRaw = newLive(range);
  const residualMonthsIn = residual.filter((row) => monthInRange(row.period, range)).map((r) => r.period).sort();

  // Approval rate: pre-apps SUBMITTED in the period that are now decided.
  const decided = (r: DateRange) =>
    input.preApps
      .filter((row) => monthInRange(row.month, r))
      .reduce((a, row) => ({ approved: a.approved + num(row.approved), declined: a.declined + num(row.declined) }), { approved: 0, declined: 0 });
  const now = decided(range);
  const before = decided(compare);
  const rate = (d: { approved: number; declined: number }) =>
    d.approved + d.declined === 0 ? null : (d.approved / (d.approved + d.declined)) * 100;
  const approvalSeries = Array.from({ length: 6 }, (_, i) => {
    const m = addMonths(monthStart(range.to), i - 5);
    return rate(decided({ from: m, to: monthEnd(m) }));
  });

  const open = input.tickets.reduce((a, row) => a + num(row.open_now), 0);
  const high = input.tickets.reduce((a, row) => a + num(row.high_open_now), 0);
  const byMonth = new Map(input.tickets.filter((t) => t.month).map((t) => [t.month!, num(t.opened)]));
  const ticketSeries = Array.from({ length: 6 }, (_, i) => byMonth.get(addMonths(monthStart(range.to), i - 5)) ?? 0);

  return [
    residualCard("volume", "Processing volume", (r) => num(r.volume), "money"),
    residualCard("iso_net", "ISO Net", (r) => num(r.iso_net), "money"),
    residualCard("active", "Active merchants", (r) => num(r.active_merchants), "count"),
    residualCard("yield", "Net yield", (r) => numOrNull(r.net_yield_bps), "bps"),
    {
      key: "new_live",
      label: "New live merchants",
      value: formatKpi(newLiveRaw, "count"),
      raw: newLiveRaw,
      compareRaw: newLive(compare),
      detail: null,
      caption:
        residualMonthsIn.length === 0
          ? `No closed month in ${spanLabel(range)}`
          : `First residual in ${spanLabel({ from: residualMonthsIn[0], to: residualMonthsIn.at(-1)! })}`,
      series: month ? residualSeries(residual, month.period, (r) => num(r.new_live_merchants)) : [],
      higherIsBetter: true,
      format: "count",
    },
    residualCard("at_risk", "Revenue at risk", (r) => num(r.at_risk_amount), "money", {
      detail: month
        ? `${COUNT.format(num(month.at_risk_merchants))} ${num(month.at_risk_merchants) === 1 ? "merchant" : "merchants"} · ${AT_RISK_RULE.toLowerCase()}`
        : AT_RISK_RULE,
      higherIsBetter: false,
    }),
    {
      key: "approval",
      label: "Approval rate",
      value: formatKpi(rate(now), "pct"),
      raw: rate(now),
      compareRaw: rate(before),
      detail: `${COUNT.format(now.approved)} approved · ${COUNT.format(now.declined)} declined`,
      caption: `Pre-apps submitted ${dayLabel(range.from)} – ${dayLabel(range.to)}`,
      series: approvalSeries,
      higherIsBetter: true,
      format: "pct",
    },
    {
      key: "tickets",
      label: "Open support tickets",
      value: formatKpi(open, "count"),
      raw: open,
      compareRaw: null,
      detail: `${COUNT.format(high)} high priority`,
      caption: "Open now · sparkline: opened per month",
      series: ticketSeries,
      higherIsBetter: false,
      format: "count",
    },
  ];
}

/** Each card's definition, for its tooltip. The long form is docs/design/dashboard-kpis.md. */
export const KPI_DEFINITIONS: Record<KpiKey, string> = {
  volume:
    "Sum of volume on the residual import lines of the latest closed month in the period (adjustments and overrides excluded).",
  iso_net:
    "Sum of residual income (the ISO's residual) on the residual import lines of the latest closed month in the period.",
  active:
    "Merchants (by MID) with volume or residual other than zero in the latest closed month in the period. A shared account counts once.",
  yield: "ISO Net ÷ processing volume × 10,000, for the latest closed month in the period, in basis points.",
  new_live:
    "Merchants whose first month with volume or residual is a closed month inside the period. The earliest month on the system is a baseline and counts no one as new: those merchants were already live, and the CRM cannot know since when.",
  at_risk:
    "For the latest closed month: merchants whose residual is more than 30% below their average over the three months before it, at a processor that has lines that month. The average is over the prior months the merchant actually has (one or two if that is all there is); a merchant with no prior month is never flagged. The figure is the sum of (average − this month).",
  approval:
    "Approved ÷ (approved + declined), for pre-apps submitted in the period. Pre-apps still waiting count in neither. The CRM stores no decision date, so the cohort is the submission date.",
  tickets:
    "Support tickets whose status is open right now (the period does not apply), and how many of those are High or Urgent. There is no SLA data on tickets.",
};

/** A /dashboard href keeping the board's params; defaults omitted. */
export function kpiHref(
  base: { rep: string | null; stage: string; scope?: string | null },
  params: KpiParams,
): string {
  const q = new URLSearchParams();
  if (params.period !== DEFAULT_KPI_PERIOD) q.set("period", params.period);
  if (params.period === "custom" && params.from && params.to) {
    q.set("from", params.from);
    q.set("to", params.to);
  }
  if (params.compare !== DEFAULT_KPI_COMPARE) q.set("compare", params.compare);
  if (params.processor) q.set("processor", params.processor);
  if (base.rep) q.set("rep", base.rep);
  if (base.stage !== "new") q.set("stage", base.stage);
  if (base.scope) q.set("scope", base.scope);
  const text = q.toString();
  return text === "" ? "/dashboard" : `/dashboard?${text}`;
}
