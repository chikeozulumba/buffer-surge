import type { ActualDay, ForecastView } from "@surge/shared/forecasts";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "recharts";
import { compact, metricName } from "@/lib/format";

const FORECAST = "var(--color-chart-forecast)";
const ACTUAL = "var(--color-chart-actual)";

type Row = {
  label: string;
  day: number;
  band: [number, number];
  p10: number;
  p50: number;
  p90: number;
  actual: number | null;
};

export function chartRows(forecast: ForecastView, actual: readonly ActualDay[]): Row[] {
  const byDay = new Map(actual.map((a) => [a.day, a.value]));
  return forecast.days.map((d) => ({
    label: `Day ${d.day}`,
    day: d.day,
    band: [d.p10, d.p90],
    p10: d.p10,
    p50: d.p50,
    p90: d.p90,
    actual: byDay.get(d.day) ?? null,
  }));
}

function ChartTooltip({ active, payload, metric }: TooltipContentProps & { metric: string }) {
  const row = payload?.[0]?.payload as Row | undefined;
  if (!active || !row) return null;
  return (
    <div className="rounded-tile border border-line bg-paper px-3 py-2 text-sm shadow-sm">
      <p className="mb-1 font-semibold text-ink">
        {row.label} · {metricName(metric)}
      </p>
      <p className="text-ink-2">
        Forecast <span className="font-semibold text-ink tabular-nums">{compact(row.p50)}</span>{" "}
        <span className="tabular-nums">
          ({compact(row.p10)}–{compact(row.p90)})
        </span>
      </p>
      {row.actual !== null && (
        <p className="text-ink-2">
          Actual <span className="font-semibold text-ink tabular-nums">{compact(row.actual)}</span>
        </p>
      )}
    </div>
  );
}

function LegendKey({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <svg aria-hidden height="8" width="18">
        <line
          stroke={color}
          strokeDasharray={dashed ? "4 3" : undefined}
          strokeLinecap="round"
          strokeWidth="2"
          x1="1"
          x2="17"
          y1="4"
          y2="4"
        />
      </svg>
      {label}
    </span>
  );
}

/** The 7-day band (P10–P90), the median, and actuals once they arrive. */
export default function ForecastChart({
  forecast,
  actual,
}: {
  forecast: ForecastView;
  actual: readonly ActualDay[];
}) {
  const rows = chartRows(forecast, actual);
  const metric = metricName(forecast.targetMetric);
  const last = forecast.days.at(-1);
  return (
    <figure className="m-0">
      <figcaption className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-2 text-xs">
        <LegendKey color={FORECAST} label="Forecast (median)" />
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="h-2.5 w-[18px] rounded-sm bg-chart-forecast/15" />
          Likely range (P10–P90)
        </span>
        {actual.length > 0 && <LegendKey color={ACTUAL} label="Actual" />}
      </figcaption>
      <div
        aria-label={
          last
            ? `Cumulative ${metric} forecast: about ${compact(last.p50)} by day 7, likely ${compact(last.p10)} to ${compact(last.p90)}.`
            : undefined
        }
        className="h-[260px] w-full"
        role="img"
      >
        <ResponsiveContainer height="100%" width="100%">
          <ComposedChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--color-line)" vertical={false} />
            <XAxis
              tickMargin={8}
              axisLine={false}
              dataKey="label"
              tick={{ fill: "var(--color-ink-3)", fontSize: 12 }}
              tickLine={false}
            />
            <YAxis
              axisLine={false}
              tick={{ fill: "var(--color-ink-3)", fontSize: 12 }}
              tickFormatter={(v: number) => compact(v)}
              tickLine={false}
              width={44}
            />
            <Tooltip
              content={(props) => <ChartTooltip {...props} metric={forecast.targetMetric} />}
              cursor={{ stroke: "var(--color-line-strong)" }}
            />
            {forecast.days.length > 8 && (
              // Past day 7 the model's curve is extended, not learned.
              <ReferenceLine
                label={{
                  value: "Extended",
                  position: "insideTopRight",
                  fill: "var(--color-ink-3)",
                  fontSize: 11,
                }}
                stroke="var(--color-line-strong)"
                strokeDasharray="4 4"
                x="Day 7"
              />
            )}
            <Area
              activeDot={false}
              dataKey="band"
              fill={FORECAST}
              fillOpacity={0.15}
              isAnimationActive={false}
              stroke="none"
              type="monotone"
            />
            <Line
              dataKey="p50"
              dot={false}
              isAnimationActive={false}
              stroke={FORECAST}
              strokeWidth={2}
              type="monotone"
            />
            {actual.length > 0 && (
              <Line
                activeDot={{ r: 5, stroke: "var(--color-paper)", strokeWidth: 2 }}
                connectNulls={false}
                dataKey="actual"
                dot={{ r: 4, fill: ACTUAL, stroke: "var(--color-paper)", strokeWidth: 2 }}
                isAnimationActive={false}
                stroke={ACTUAL}
                strokeWidth={2}
                type="monotone"
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <ForecastTable actual={actual} forecast={forecast} />
    </figure>
  );
}

/** The chart's numbers, for screen readers and anyone who'd rather read them. */
function ForecastTable({
  forecast,
  actual,
}: {
  forecast: ForecastView;
  actual: readonly ActualDay[];
}) {
  const rows = chartRows(forecast, actual);
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-ink-3 text-xs">Show as a table</summary>
      <table className="mt-2 w-full text-left tabular-nums">
        <thead className="text-ink-3 text-xs">
          <tr>
            <th className="py-1 font-semibold">Day</th>
            <th className="py-1 text-right font-semibold">Low (P10)</th>
            <th className="py-1 text-right font-semibold">Median</th>
            <th className="py-1 text-right font-semibold">High (P90)</th>
            {actual.length > 0 && <th className="py-1 text-right font-semibold">Actual</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr className="border-line border-t" key={r.day}>
              <td className="py-1">{r.day}</td>
              <td className="py-1 text-right">{compact(r.p10)}</td>
              <td className="py-1 text-right">{compact(r.p50)}</td>
              <td className="py-1 text-right">{compact(r.p90)}</td>
              {actual.length > 0 && (
                <td className="py-1 text-right">{r.actual === null ? "—" : compact(r.actual)}</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
