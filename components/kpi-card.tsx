import {
  ActivityIcon,
  AlertTriangleIcon,
  BadgeCheckIcon,
  GaugeIcon,
  LifeBuoyIcon,
  type LucideIcon,
  SparklesIcon,
  StoreIcon,
  WalletIcon,
  InfoIcon,
} from "lucide-react";

import { deltaPct, KPI_DEFINITIONS, type KpiCard as KpiCardData, type KpiKey } from "@/lib/dashboard-kpis";
import { cn } from "@/lib/utils";
import { Sparkline } from "@/components/sparkline";

const ICONS: Record<KpiKey, LucideIcon> = {
  volume: ActivityIcon,
  iso_net: WalletIcon,
  active: StoreIcon,
  yield: GaugeIcon,
  new_live: SparklesIcon,
  at_risk: AlertTriangleIcon,
  approval: BadgeCheckIcon,
  tickets: LifeBuoyIcon,
};

/**
 * One KPI card: an icon chip, the figure, the change against the comparison
 * period, a sparkline and a caption naming the month or span it reflects.
 * The definition sits behind the info button (hover or keyboard focus shows
 * it; it is also the button's accessible description), so every figure says
 * how it is computed.
 *
 * Colours are the app's tokens only: the chip and the line in brand red at a
 * low tint and neutrals; the change in success / destructive text, never a
 * filled status colour.
 */
export function KpiCard({ card, compareLabel }: { card: KpiCardData; compareLabel: string }) {
  const Icon = ICONS[card.key];
  const delta = deltaPct(card.raw, card.compareRaw);
  const good = delta === null ? null : card.higherIsBetter ? delta >= 0 : delta <= 0;
  const tipId = `kpi-tip-${card.key}`;

  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4"
      aria-labelledby={`kpi-${card.key}`}
      data-testid="kpi-card"
      data-kpi={card.key}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon size={16} aria-hidden />
          </span>
          <h3 id={`kpi-${card.key}`} className="truncate text-sm font-medium text-muted-foreground">
            {card.label}
          </h3>
        </div>
        <span className="group relative shrink-0">
          <button
            type="button"
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            aria-label={`How ${card.label} is calculated`}
            aria-describedby={tipId}
          >
            <InfoIcon size={14} aria-hidden />
          </button>
          <span
            id={tipId}
            role="tooltip"
            className="pointer-events-none invisible absolute right-0 top-8 z-20 w-64 rounded-lg border bg-popover p-3 text-xs leading-relaxed text-popover-foreground shadow-lg group-focus-within:visible group-hover:visible"
            data-testid="kpi-definition"
          >
            {KPI_DEFINITIONS[card.key]}
          </span>
        </span>
      </div>

      {/* Wraps rather than truncating: a seven-figure volume must never be
          cut to "$525,0…" to make room for the line. */}
      <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <p className="whitespace-nowrap text-2xl font-semibold tabular-nums tracking-tight" data-testid="kpi-value">
            {card.value}
          </p>
          {delta !== null && (
            <p
              className={cn("text-xs font-medium tabular-nums", good ? "text-success" : "text-destructive")}
              data-testid="kpi-delta"
            >
              {delta >= 0 ? "▲" : "▼"} {Math.abs(delta).toFixed(1)}%{" "}
              <span className="font-normal text-muted-foreground">vs {compareLabel.toLowerCase()}</span>
            </p>
          )}
        </div>
        <Sparkline values={card.series} width={80} className="shrink-0 text-primary" />
      </div>

      {card.detail && (
        <p className="text-xs text-muted-foreground" data-testid="kpi-detail">
          {card.detail}
        </p>
      )}
      <p className="mt-auto border-t pt-2 text-xs text-muted-foreground" data-testid="kpi-caption">
        {card.caption}
      </p>
    </section>
  );
}
