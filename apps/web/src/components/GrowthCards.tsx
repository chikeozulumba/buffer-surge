import {
  ArrowDownRight01Icon,
  ArrowUpRight01Icon,
  MinusSignIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { countryName } from "@surge/shared/countries";
import { forecastVsActual, type PostForecastResponse } from "@surge/shared/forecasts";
import { card } from "@surge/ui";
import { compact, metricName, signedPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

export type Direction = "up" | "down" | "flat";

/** Changes within ±2% read as flat. */
export function direction(change: number): Direction {
  if (change > 0.02) return "up";
  if (change < -0.02) return "down";
  return "flat";
}

const DIRECTION = {
  up: { color: "var(--color-success)", text: "text-success", icon: ArrowUpRight01Icon },
  down: { color: "var(--color-danger)", text: "text-danger", icon: ArrowDownRight01Icon },
  flat: { color: "var(--color-ink-3)", text: "text-ink-3", icon: MinusSignIcon },
} as const;

/** A relative line: shape only (no axes), coloured by the card's direction. */
export function Sparkline({
  values,
  dir,
  baseline,
  color: override,
  edge = false,
}: {
  values: readonly number[];
  dir: Direction;
  /** Optional reference level (e.g. 1 = on forecast), drawn as a dashed line. */
  baseline?: number;
  /** Overrides the direction colour (the forecast's own series colour, when nothing is compared). */
  color?: string;
  /** Edge-to-edge along a card's bottom: taller, the area fills to the edge. */
  edge?: boolean;
}) {
  const W = 120;
  const H = 40;
  const all = baseline === undefined ? values : [...values, baseline];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const y = (v: number) => (hi - lo < 1e-9 ? H / 2 : H - 3 - ((v - lo) / (hi - lo)) * (H - 6));
  const x = (i: number) => (values.length < 2 ? W / 2 : (i / (values.length - 1)) * W);
  const line = values
    .map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(" ");
  const color = override ?? DIRECTION[dir].color;
  const last = values.length - 1;
  return (
    <div aria-hidden className={cn("relative w-full", edge ? "h-14" : "h-10")}>
      <svg
        aria-hidden
        className="h-full w-full overflow-visible"
        preserveAspectRatio="none"
        viewBox={`0 0 ${W} ${H}`}
      >
        {baseline !== undefined && (
          <line
            stroke="var(--color-line-strong)"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
            x1="0"
            x2={W}
            y1={y(baseline)}
            y2={y(baseline)}
          />
        )}
        {values.length > 1 && (
          <path
            d={`${line} L${W},${H} L0,${H} Z`}
            fill={color}
            fillOpacity={edge ? 0.12 : 0.08}
            stroke="none"
          />
        )}
        <path
          d={line}
          fill="none"
          stroke={color}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {/* The end point, outside the stretched SVG so it stays round. */}
      {last >= 0 && !edge && (
        <span
          className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-paper"
          style={{
            left: `${(x(last) / W) * 100}%`,
            top: `${(y(values[last] ?? 0) / H) * 100}%`,
            background: color,
          }}
        />
      )}
    </div>
  );
}

type Growth = {
  title: string;
  value: string;
  unit: string;
  change: number | null;
  changeLabel: string;
  values: number[];
  baseline?: number;
  /** Shown instead of a change when there's nothing to compare yet. */
  note?: string;
};

const PILL = {
  up: "bg-success/10 text-success",
  down: "bg-danger/10 text-danger",
  flat: "bg-fill text-ink-2",
} as const;

/**
 * A metric card: title and growth/fall pill on top, the figure, then the
 * relative line along the card's bottom edge. Cards in a row share a height,
 * so their charts line up.
 */
function GrowthCard({ g }: { g: Growth }) {
  const dir = g.change === null ? "flat" : direction(g.change);
  const d = DIRECTION[dir];
  return (
    <section
      className={cn(card({ flush: true }), "flex h-full min-w-0 flex-col")}
      aria-label={g.title}
    >
      <div className="flex flex-col gap-2 px-5 pt-4">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 truncate pt-0.5 font-semibold text-ink-2 text-sm">{g.title}</h3>
          {g.change !== null && (
            <span
              className={cn(
                "inline-flex flex-none items-center gap-0.5 rounded-full px-2 py-0.5 font-bold text-xs tabular-nums",
                PILL[dir],
              )}
              title={`${signedPercent(g.change)} ${g.changeLabel}`}
            >
              <HugeiconsIcon
                aria-hidden
                color="currentColor"
                icon={d.icon}
                size={13}
                strokeWidth={2.2}
              />
              {signedPercent(g.change)}
            </span>
          )}
        </div>
        <p className="flex items-baseline gap-1.5">
          <span className="font-bold font-display text-[28px] text-pitch leading-none tracking-[-0.02em] tabular-nums">
            {g.value}
          </span>
          <span className="truncate text-ink-3 text-sm">{g.unit}</span>
        </p>
        <p className="min-h-4 truncate text-ink-3 text-xs">
          {g.change === null ? g.note : g.changeLabel}
        </p>
      </div>
      {/* The chart runs edge to edge along the bottom. */}
      <div className="mt-auto pt-3">
        <Sparkline
          baseline={g.baseline}
          color={g.change === null ? "var(--color-chart-forecast)" : undefined}
          dir={dir}
          edge
          values={g.values}
        />
      </div>
    </section>
  );
}

/** The cards at the top of a post's page: forecast, its changes, actuals and trend momentum. */
export function growthCards(data: PostForecastResponse): Growth[] {
  const f = data.forecast;
  if (!f) return [];
  const out: Growth[] = [];
  const metric = metricName(f.targetMetric);
  const medians = f.days.map((d) => d.p50);
  const d7 = medians.at(-1) ?? 0;

  // Cumulative, so it always rises: shown neutral, with when half of it arrives.
  const half = medians.findIndex((v) => v >= d7 / 2);
  out.push({
    title: "7-day forecast",
    value: compact(d7),
    unit: metric,
    change: null,
    changeLabel: "",
    values: medians,
    note: half <= 0 ? "Most of it on the first day" : `Half of it by day ${half}`,
  });

  const revs = data.revisions.map((r) => r.p50);
  const first = revs[0];
  const latest = revs.at(-1);
  out.push({
    title: "Forecast changes",
    value: compact(latest ?? d7),
    unit: "latest estimate",
    change: revs.length > 1 && first ? (latest ?? 0) / first - 1 : null,
    changeLabel: `since the first of ${revs.length} forecasts`,
    values: revs.length > 1 ? revs : [d7, d7],
    note: "One forecast so far: re-forecasts after edits and the pre-publish check.",
  });

  const vs = forecastVsActual(f.days, data.actual);
  if (vs) {
    const byDay = new Map(f.days.map((d) => [d.day, d.p50]));
    const ratios = [...data.actual]
      .sort((a, b) => a.day - b.day)
      .map((a) => {
        const p = byDay.get(a.day) ?? 0;
        return p > 0 ? a.value / p : 1;
      });
    out.push({
      title: "Actual vs forecast",
      value: compact(vs.actual),
      unit: `by day ${vs.day}`,
      change: vs.error,
      changeLabel: "vs the median",
      values: ratios.length > 1 ? ratios : [1, ratios[0] ?? 1],
      baseline: 1,
    });
  }

  const momentum = data.trendMomentum.find((m) => m.points.length > 0);
  if (momentum) {
    const pts = momentum.points.map((p) => p.value);
    const latestPt = momentum.points.at(-1);
    const dayAgo = latestPt
      ? [...momentum.points]
          .reverse()
          .find((p) => Date.parse(latestPt.ts) - Date.parse(p.ts) >= 20 * 3_600_000)
      : undefined;
    const base = dayAgo ?? momentum.points[0];
    out.push({
      title: `“${momentum.term}” in ${countryName(momentum.country)}`,
      value: compact(latestPt?.value ?? 0),
      unit: "searches",
      change:
        base && base.value > 0 && base !== latestPt
          ? (latestPt?.value ?? 0) / base.value - 1
          : null,
      changeLabel: dayAgo ? "in the last day" : "since first seen",
      values: pts.length > 1 ? pts : [pts[0] ?? 0, pts[0] ?? 0],
      note: "Just started trending",
    });
  }
  return out;
}

export function GrowthCards({ data }: { data: PostForecastResponse }) {
  const cards = growthCards(data);
  if (!cards.length) return null;
  return (
    <section
      aria-label="Post summary"
      data-tour="growth"
      className="grid auto-rows-fr grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4"
    >
      {cards.map((g) => (
        <GrowthCard g={g} key={g.title} />
      ))}
    </section>
  );
}
