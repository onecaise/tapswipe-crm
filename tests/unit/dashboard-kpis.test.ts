import { describe, expect, it } from "vitest";

import {
  addMonths,
  buildKpiCards,
  compareRange,
  dataFreshness,
  deltaPct,
  formatKpi,
  latestMonthIn,
  monthEnd,
  monthInRange,
  parseKpiParams,
  periodRange,
  residualSeries,
  type ResidualMonthRow,
} from "@/lib/dashboard-kpis";

const TODAY = "2026-12-04";
const row = (period: string, over: Partial<ResidualMonthRow> = {}): ResidualMonthRow => ({
  period,
  volume: 1000,
  iso_net: 10,
  net_yield_bps: 100,
  active_merchants: 2,
  new_live_merchants: 1,
  at_risk_merchants: 0,
  at_risk_amount: 0,
  last_line_at: `${period}T12:00:00Z`,
  ...over,
});

describe("parsing the filter row", () => {
  it("defaults to the last 3 months against the previous period", () => {
    expect(parseKpiParams({}, ["TSYS"])).toEqual({ period: "last_3", from: null, to: null, compare: "previous", processor: null });
  });

  it("drops anything malformed: an unknown period, a bad date, a processor not on the list", () => {
    expect(parseKpiParams({ period: "forever", processor: "Nope" }, ["TSYS"]).period).toBe("last_3");
    expect(parseKpiParams({ period: "custom", from: "2026-02-30", to: "2026-03-01" }, []).period).toBe("last_3");
    expect(parseKpiParams({ processor: "Nope" }, ["TSYS"]).processor).toBeNull();
    expect(parseKpiParams({ processor: "TSYS" }, ["TSYS"]).processor).toBe("TSYS");
  });

  it("custom keeps its dates, in order", () => {
    expect(parseKpiParams({ period: "custom", from: "2026-05-01", to: "2026-03-01" }, [])).toMatchObject({
      period: "custom",
      from: "2026-03-01",
      to: "2026-05-01",
    });
  });
});

describe("period arithmetic", () => {
  it("months", () => {
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-01");
    expect(monthEnd("2024-02-10")).toBe("2024-02-29");
  });

  it("each period", () => {
    expect(periodRange({ period: "this_month", from: null, to: null }, TODAY)).toEqual({ from: "2026-12-01", to: TODAY });
    expect(periodRange({ period: "last_month", from: null, to: null }, TODAY)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(periodRange({ period: "last_3", from: null, to: null }, TODAY)).toEqual({ from: "2026-10-01", to: TODAY });
    expect(periodRange({ period: "last_6", from: null, to: null }, TODAY)).toEqual({ from: "2026-07-01", to: TODAY });
    expect(periodRange({ period: "ytd", from: null, to: null }, TODAY)).toEqual({ from: "2026-01-01", to: TODAY });
  });

  it("the comparison: the same whole months before, or a year earlier", () => {
    expect(compareRange({ from: "2026-10-01", to: TODAY }, "previous")).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(compareRange({ from: "2026-11-01", to: "2026-11-30" }, "previous")).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(compareRange({ from: "2024-02-01", to: "2024-02-29" }, "last_year")).toEqual({ from: "2023-02-01", to: "2023-02-28" });
  });

  it("a month is in a range when it overlaps it", () => {
    expect(monthInRange("2026-10-01", { from: "2026-10-15", to: "2026-12-04" })).toBe(true);
    expect(monthInRange("2026-09-01", { from: "2026-10-01", to: "2026-12-04" })).toBe(false);
  });
});

describe("the cards", () => {
  const residual = [row("2026-08-01"), row("2026-09-01", { volume: 2000 }), row("2026-10-01", { volume: 3000, iso_net: 30, new_live_merchants: 2 })];
  const range = { from: "2026-10-01", to: TODAY };
  const compare = { from: "2026-07-01", to: "2026-09-30" };

  it("residual cards read the latest closed month inside the period and compare with the comparison's", () => {
    expect(latestMonthIn(residual, range)?.period).toBe("2026-10-01");
    const cards = buildKpiCards({ residual, preApps: [], tickets: [], range, compare });
    const volume = cards.find((c) => c.key === "volume")!;
    expect(volume.raw).toBe(3000);
    expect(volume.compareRaw).toBe(2000);
    expect(volume.caption).toBe("Oct 2026 · latest closed month");
    expect(volume.series).toEqual([null, null, null, 1000, 2000, 3000]);
    expect(deltaPct(volume.raw, volume.compareRaw)).toBe(50);
  });

  it("with no closed month in the period, every residual card says so and shows a dash", () => {
    const cards = buildKpiCards({ residual, preApps: [], tickets: [], range: { from: "2026-12-01", to: TODAY }, compare });
    const iso = cards.find((c) => c.key === "iso_net")!;
    expect(iso.value).toBe("—");
    expect(iso.caption).toBe("No closed month in Dec 2026");
  });

  it("new live sums every closed month in the period", () => {
    const cards = buildKpiCards({ residual, preApps: [], tickets: [], range: { from: "2026-08-01", to: TODAY }, compare });
    expect(cards.find((c) => c.key === "new_live")!.raw).toBe(1 + 1 + 2);
  });

  it("approval rate: approved / (approved + declined), dash when neither", () => {
    const preApps = [
      { month: "2026-10-01", submitted: 5, approved: 3, declined: 1 },
      { month: "2026-11-01", submitted: 1, approved: 0, declined: 0 },
      { month: "2026-08-01", submitted: 2, approved: 1, declined: 1 },
    ];
    const cards = buildKpiCards({ residual, preApps, tickets: [], range, compare });
    const approval = cards.find((c) => c.key === "approval")!;
    expect(approval.value).toBe("75%");
    expect(approval.detail).toBe("3 approved · 1 declined");
    expect(approval.compareRaw).toBe(50);
    const empty = buildKpiCards({ residual, preApps: [], tickets: [], range, compare }).find((c) => c.key === "approval")!;
    expect(empty.value).toBe("—");
    expect(empty.detail).toBe("0 approved · 0 declined");
  });

  it("open tickets sum every month's open count, with the high-priority count", () => {
    const tickets = [
      { month: "2026-12-01", opened: 2, open_now: 2, high_open_now: 1 },
      { month: "2026-06-01", opened: 4, open_now: 1, high_open_now: 0 },
      { month: null, opened: 1, open_now: 1, high_open_now: 1 },
    ];
    const card = buildKpiCards({ residual, preApps: [], tickets, range, compare }).find((c) => c.key === "tickets")!;
    expect(card.value).toBe("4");
    expect(card.detail).toBe("2 high priority");
  });

  it("revenue at risk: lower is better, and the rule is on the card", () => {
    const at = [row("2026-10-01", { at_risk_merchants: 3, at_risk_amount: 120.5 })];
    const card = buildKpiCards({ residual: at, preApps: [], tickets: [], range, compare }).find((c) => c.key === "at_risk")!;
    expect(card.higherIsBetter).toBe(false);
    expect(card.value).toBe("$121");
    expect(card.detail).toMatch(/^3 merchants · residual down more than 30%/);
  });

  it("freshness, formatting, series gaps", () => {
    expect(dataFreshness(residual)).toEqual({ asOf: "2026-10-01T12:00:00Z", through: "2026-10-01" });
    expect(formatKpi(null, "money")).toBe("—");
    expect(formatKpi(12.345, "bps")).toBe("12.3 bps");
    expect(residualSeries([row("2026-10-01")], "2026-10-01", (r) => Number(r.volume), 3)).toEqual([null, null, 1000]);
  });
});
