import type { AlertEvent, AlertView, KeywordScore } from "@surge/shared/alerts";
import { ALERT_ACTION_NAMES } from "@surge/shared/alerts";
import { countryName } from "@surge/shared/countries";
import { trendSourceName } from "@surge/shared/trends";
import { badge, button, cardTitle, panel, panelCell } from "@surge/ui";
import { useCallback, useEffect, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "recharts";
import { Segmented } from "@/components/Dialog";
import { StateView } from "@/components/StateView";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { compact, fullTime, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const LINE = "var(--color-chart-forecast)";
const timeFmt = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  hour: "numeric",
  minute: "2-digit",
});

type Point = { at: number; score: number };

function ScoreTooltip({ active, payload }: TooltipContentProps) {
  const p = payload?.[0]?.payload as Point | undefined;
  if (!active || !p) return null;
  return (
    <div className="rounded-tile bg-paper px-3 py-2 text-sm shadow-[0_8px_24px_-8px_rgb(15_23_42/0.35)]">
      <p className="font-semibold text-ink tabular-nums">Score {p.score}</p>
      <p className="text-ink-3 text-xs">{timeFmt.format(p.at)}</p>
    </div>
  );
}

/** The score per check, each trigger's threshold, and where triggers fired. */
function ScoreChart({ alert, points }: { alert: AlertView; points: Point[] }) {
  if (points.length < 2) {
    return (
      <p className="text-ink-3 text-sm">
        The chart fills in as checks run (every {alert.intervalMinutes} minutes).
      </p>
    );
  }
  const fired = alert.triggers.flatMap((t) => (t.lastFiredAt ? [Date.parse(t.lastFiredAt)] : []));
  return (
    <figure>
      <div aria-hidden className="h-[220px]">
        <ResponsiveContainer height="100%" width="100%">
          <LineChart data={points} margin={{ top: 8, right: 16, bottom: 0, left: -16 }}>
            <CartesianGrid stroke="var(--color-line)" strokeDasharray="0" vertical={false} />
            <XAxis
              dataKey="at"
              domain={["dataMin", "dataMax"]}
              scale="time"
              stroke="var(--color-ink-3)"
              tick={{ fontSize: 12 }}
              tickFormatter={(v: number) => timeFmt.format(v)}
              type="number"
            />
            <YAxis
              domain={[0, 99]}
              stroke="var(--color-ink-3)"
              tick={{ fontSize: 12 }}
              ticks={[0, 25, 50, 75, 99]}
            />
            <Tooltip content={(p) => <ScoreTooltip {...p} />} />
            {alert.triggers.map((t) => (
              <ReferenceLine
                key={t.id}
                stroke="var(--color-accent)"
                strokeDasharray="5 4"
                y={t.threshold}
              />
            ))}
            <Line
              dataKey="score"
              dot={false}
              isAnimationActive={false}
              stroke={LINE}
              strokeWidth={2}
              type="monotone"
            />
            {fired.map((at) => {
              const near = points.reduce((a, b) =>
                Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a,
              );
              return (
                <ReferenceDot
                  fill="var(--color-accent)"
                  key={at}
                  r={5}
                  stroke="var(--color-paper)"
                  strokeWidth={2}
                  x={near.at}
                  y={near.score}
                />
              );
            })}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="mt-2 text-ink-3 text-xs">
        Score over the last {spanDays(points)} day(s); dashed lines are trigger thresholds, dots are
        where a trigger fired.
        <span className="sr-only">
          {" "}
          Latest score {points.at(-1)?.score}, lowest {Math.min(...points.map((p) => p.score))},
          highest {Math.max(...points.map((p) => p.score))}.
        </span>
      </figcaption>
    </figure>
  );
}

function spanDays(points: readonly Point[]): number {
  const first = points[0]?.at ?? 0;
  const last = points.at(-1)?.at ?? first;
  return Math.max(1, Math.round((last - first) / 86_400_000));
}

const MOMENTUM = { rising: "Rising", steady: "Steady", falling: "Falling" } as const;

function KeywordRows({ keywords }: { keywords: readonly KeywordScore[] }) {
  return (
    <ul aria-label="Keywords" className="flex flex-col gap-2">
      {[...keywords]
        .sort((a, b) => a.rank - b.rank)
        .map((k) => (
          <li
            className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-tile bg-fill px-3 py-2.5"
            key={k.keyword}
          >
            <span className="text-center font-bold text-pitch text-sm tabular-nums">{k.rank}</span>
            <div className="min-w-0">
              <p className="truncate font-semibold text-sm">{k.keyword}</p>
              <p className="truncate text-ink-3 text-xs">
                {k.trend
                  ? `Closest trend: “${k.trend.term}” on ${trendSourceName(k.trend.source)} in ${countryName(k.trend.country)}${k.trend.volume ? `, ${compact(k.trend.volume)}+` : ""}`
                  : "No matching trend right now"}
                {k.momentum && ` · Searches ${MOMENTUM[k.momentum].toLowerCase()}`}
              </p>
            </div>
            <span className="text-right">
              <span className="block font-bold text-lg text-pitch tabular-nums leading-none">
                {k.score}
              </span>
              <span className="text-ink-3 text-xs">of 99</span>
            </span>
          </li>
        ))}
    </ul>
  );
}

const FILTERS = ["all", "triggers", "notifications", "changes"] as const;
const FILTER_NAMES: Record<(typeof FILTERS)[number], string> = {
  all: "All",
  triggers: "Triggers",
  notifications: "Notifications",
  changes: "Changes",
};

function Activity({ alertId, refreshKey }: { alertId: string; refreshKey: number }) {
  const [kind, setKind] = useState<(typeof FILTERS)[number]>("all");
  const [events, setEvents] = useState<AlertEvent[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey reloads after changes
  useEffect(() => {
    setEvents(null);
    void api
      .alertEvents(alertId, kind)
      .then((r) => {
        setEvents(r.events);
        setCursor(r.nextCursor);
      })
      .catch(() => setEvents([]));
  }, [alertId, kind, refreshKey]);
  const more = async () => {
    if (!cursor) return;
    const r = await api.alertEvents(alertId, kind, cursor);
    setEvents((prev) => [...(prev ?? []), ...r.events]);
    setCursor(r.nextCursor);
  };
  return (
    <section aria-label="Activity" className={cn(panelCell, "col-span-full flex flex-col gap-4")}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className={cn(cardTitle, "mr-auto")}>Activity</h2>
        <Segmented
          format={(k) => FILTER_NAMES[k]}
          label="Show"
          onChange={setKind}
          options={FILTERS}
          value={kind}
        />
      </div>
      {events === null ? (
        <Spinner />
      ) : events.length ? (
        <ol className="flex flex-col">
          {events.map((e) => (
            <li
              className="flex items-baseline justify-between gap-4 border-line border-b py-2.5 text-sm last:border-b-0"
              key={e.id}
            >
              <span className="flex items-center gap-2">
                {e.kind === "fired" && (
                  <span className={badge("brand", { dot: false })}>Fired</span>
                )}
                {e.kind === "failed" && (
                  <span className={badge("danger", { dot: false })}>Failed</span>
                )}
                {e.summary}
              </span>
              <time
                className="whitespace-nowrap text-ink-3 text-xs"
                dateTime={e.at}
                title={fullTime(e.at)}
              >
                {relativeTime(e.at)}
              </time>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-ink-3 text-sm">Nothing here yet.</p>
      )}
      {cursor && (
        <button
          className={cn(button({ size: "sm", variant: "secondary" }), "self-start")}
          onClick={() => void more()}
          type="button"
        >
          Show older
        </button>
      )}
    </section>
  );
}

/**
 * The post's alert: its state and score, the score over time with the
 * triggers, each keyword's part, and the activity feed. Or, with no alert,
 * a prompt to create one.
 */
export function AlertPanel({
  alert,
  onEdit,
  onCreate,
  onChanged,
  canCreate,
}: {
  alert: AlertView | null;
  onEdit: () => void;
  onCreate: () => void;
  onChanged: (alert: AlertView | null) => void;
  canCreate: boolean;
}) {
  const [points, setPoints] = useState<Point[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const load = useCallback(() => {
    if (!alert) return;
    void api
      .alertChecks(alert.id)
      .then((r) =>
        setPoints(r.checks.map((c) => ({ at: Date.parse(c.checkedAt), score: c.score }))),
      )
      .catch(() => setPoints([]));
  }, [alert]);
  useEffect(load, [load]);

  if (!alert) {
    return (
      <div className={panel}>
        <div className={panelCell}>
          <StateView
            actions={
              canCreate && (
                <button className={button({ variant: "primary" })} onClick={onCreate} type="button">
                  Create alert
                </button>
              )
            }
            art="no-trends"
            title="No alert on this post"
          >
            {canCreate
              ? "Pick keywords from the post and Forecast watches the trends for them, telling you when to post."
              : "Alerts are for scheduled posts whose time hasn't passed."}
          </StateView>
        </div>
      </div>
    );
  }

  async function act(kind: "pause" | "resume" | "delete") {
    if (!alert) return;
    setBusy(true);
    try {
      if (kind === "delete") {
        await api.deleteAlert(alert.id);
        toast.success("Alert deleted");
        onChanged(null);
        return;
      }
      const { alert: next } =
        kind === "pause" ? await api.pauseAlert(alert.id) : await api.resumeAlert(alert.id);
      toast.success(kind === "pause" ? "Alert paused" : "Alert resumed");
      onChanged(next);
      setRefreshKey((k) => k + 1);
    } catch {
      toast.error("Couldn't update the alert", { description: "Try again in a moment." });
    } finally {
      setBusy(false);
    }
  }

  const latest = alert.latest;
  return (
    <div className={cn(panel, "grid-cols-[minmax(0,3fr)_minmax(0,2fr)] max-[960px]:grid-cols-1")}>
      <section aria-label="Alert" className={cn(panelCell, "col-span-full flex flex-col gap-4")}>
        <div className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2">
              <span
                className={badge(alert.status === "active" ? "success" : "neutral", { dot: true })}
              >
                {alert.status === "active"
                  ? "Watching"
                  : alert.status === "paused"
                    ? "Paused"
                    : "Ended"}
              </span>
              {alert.lastCheckedAt && (
                <span className="text-ink-3 text-xs">
                  Checked {relativeTime(alert.lastCheckedAt)}
                  {alert.nextCheckAt &&
                    alert.status === "active" &&
                    `, next ${relativeTime(alert.nextCheckAt)}`}
                </span>
              )}
            </p>
            <p className="mt-2 text-ink-2 text-sm">
              {alert.triggers
                .map(
                  (t) =>
                    `When the score ${t.direction === "rising" ? "reaches" : "falls below"} ${t.threshold}: ${t.actions.map((a) => ALERT_ACTION_NAMES[a].toLowerCase()).join(", ")}`,
                )
                .join(". ")}
              .
            </p>
          </div>
          <p className="text-right">
            <span className="block font-bold font-display text-[40px] text-pitch tabular-nums leading-none">
              {alert.lastScore ?? "—"}
            </span>
            <span className="text-ink-3 text-xs">score now, of 99</span>
          </p>
        </div>
        {latest?.sensitive && (
          <p className="rounded-tile bg-butter/20 px-3 py-2 text-sm text-warn">
            {latest.sensitiveReason ?? "A sensitive story is trending near these keywords."}
          </p>
        )}
        {alert.status !== "ended" && (
          <div className="flex flex-wrap gap-2">
            <button
              className={button({ size: "sm", variant: "secondary" })}
              disabled={busy}
              onClick={onEdit}
              type="button"
            >
              Edit
            </button>
            <button
              className={button({ size: "sm", variant: "secondary" })}
              disabled={busy}
              onClick={() => void act(alert.status === "paused" ? "resume" : "pause")}
              type="button"
            >
              {alert.status === "paused" ? "Resume" : "Pause"}
            </button>
            <button
              className={button({ size: "sm", variant: "danger" })}
              disabled={busy}
              onClick={() => void act("delete")}
              type="button"
            >
              Delete
            </button>
          </div>
        )}
        {alert.status === "ended" && alert.endedReason && (
          <p className="text-ink-3 text-sm">
            This alert has ended. Its history stays here for a week.
          </p>
        )}
      </section>

      <section aria-label="Score over time" className={cn(panelCell, "flex flex-col gap-3")}>
        <h2 className={cardTitle}>Score over time</h2>
        {points === null ? <Spinner /> : <ScoreChart alert={alert} points={points} />}
      </section>
      <section aria-label="Keywords" className={cn(panelCell, "flex flex-col gap-3")}>
        <h2 className={cardTitle}>Keywords</h2>
        {latest ? (
          <KeywordRows keywords={latest.keywords} />
        ) : (
          <ol className="flex flex-col gap-1.5 text-sm">
            {alert.keywords.map((k) => (
              <li className="flex gap-3 rounded-tile bg-fill px-3 py-2" key={k.keyword}>
                <span className="font-bold tabular-nums">{k.rank}</span>
                {k.keyword}
              </li>
            ))}
          </ol>
        )}
        {latest && (
          <p className="text-ink-3 text-xs">
            From {latest.sourcesUsed.map((s) => SOURCE_LABEL[s] ?? s).join(", ") || "no sources"}.
          </p>
        )}
      </section>

      <Activity alertId={alert.id} refreshKey={refreshKey} />
    </div>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  google: "Google Trends",
  x: "X",
  search: "search interest",
  news: "news",
};
