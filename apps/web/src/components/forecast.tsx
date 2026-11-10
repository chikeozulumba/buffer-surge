import {
  type ActualDay,
  type ForecastView,
  forecastVsActual,
  type PostForecastResponse,
} from "@surge/shared/forecasts";
import { alert, badge, cardTitle } from "@surge/ui";
import { lazy, Suspense } from "react";
import { compact, fullTime, metricName, postTime, relativeTime, signedPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { IconCheck, IconClock, IconWarning } from "./icons";

const TrendMap = lazy(() => import("./TrendMap"));

// Recharts is big: load it with the first forecast, not with the app.
const LazyChart = lazy(() => import("./ForecastChart"));

export function ForecastChart(props: { forecast: ForecastView; actual: readonly ActualDay[] }) {
  return (
    <Suspense fallback={<div className="h-[284px] w-full rounded-tile bg-canvas-strong" />}>
      <LazyChart {...props} />
    </Suspense>
  );
}

const VERDICT_TEXT = {
  below: "below the likely range",
  within: "inside the likely range",
  above: "above the likely range",
} as const;

export function ActualSummary({
  forecast,
  actual,
}: {
  forecast: ForecastView;
  actual: readonly ActualDay[];
}) {
  const vs = forecastVsActual(forecast.days, actual);
  if (!vs) {
    return (
      <p className="text-ink-2 text-sm">
        Actuals appear here a day after posting, then daily for a week.
      </p>
    );
  }
  const tone = vs.verdict === "within" ? "success" : vs.verdict === "above" ? "brand" : "warn";
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
      <span className={badge(tone)}>{VERDICT_TEXT[vs.verdict]}</span>
      <span className="text-ink-2">
        Day {vs.day}:{" "}
        <span className="font-semibold text-ink tabular-nums">{compact(vs.actual)}</span>{" "}
        {metricName(forecast.targetMetric)} vs{" "}
        <span className="tabular-nums">{compact(vs.forecast.p50)}</span> forecast (
        {signedPercent(vs.error)}). {vs.within} of {vs.of} days inside the range.
      </span>
    </div>
  );
}

export function Drivers({ forecast }: { forecast: ForecastView }) {
  if (!forecast.drivers.length) return null;
  return (
    <ul aria-label="What drives this forecast" className="grid gap-2">
      {forecast.drivers.map((d) => (
        <li className="flex items-center justify-between gap-3 text-sm" key={d.feature + d.label}>
          <span>{d.label}</span>
          {d.effect !== 0 && (
            <span
              className={cn(
                badge(d.effect > 0 ? "success" : "warn", { dot: false }),
                "tabular-nums",
              )}
            >
              {signedPercent(d.effect)}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function SensitiveFlag({ forecast }: { forecast: ForecastView }) {
  if (!forecast.sensitive) return null;
  return (
    <div className={cn(alert("warn"), "flex items-start gap-2.5")} role="alert">
      <span className="mt-0.5 flex-none">
        <IconWarning />
      </span>
      <div>
        <p className="font-semibold">Sensitive moment</p>
        <p className="text-sm">
          {forecast.sensitiveReason ?? "This post touches something sensitive right now."} Check the
          tone against today's news before it goes out, or hold it in Buffer.
        </p>
      </div>
    </div>
  );
}

export function BestSlots({ forecast, dueAt }: { forecast: ForecastView; dueAt: string | null }) {
  return (
    <section>
      <h3 className="mb-2 font-semibold text-sm">Best times to post</h3>
      {forecast.bestSlots.length === 0 ? (
        <p className="flex items-center gap-1.5 text-ink-2 text-sm">
          <IconCheck className="text-success" />
          {dueAt ? "Its current time is already one of the best this week." : "No clear winner."}
        </p>
      ) : (
        <ol className="grid gap-1.5">
          {forecast.bestSlots.map((s) => (
            <li className="flex items-center justify-between gap-3 text-sm" key={s.at}>
              <time dateTime={s.at} title={fullTime(s.at)}>
                {postTime(s.at)}
              </time>
              <span className="text-ink-2 tabular-nums">
                {signedPercent(s.lift)} {dueAt ? "vs its time now" : "vs a typical slot"}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="mt-2 text-ink-3 text-xs">
        {SLOT_BASIS[forecast.bestSlots[0]?.basis ?? "typical"]} Forecast can't change posts:
        reschedule in Buffer and the forecast updates.
      </p>
    </section>
  );
}

const SLOT_BASIS = {
  model: "From how timing moves similar posts.",
  channel: "From when this channel's own posts do best.",
  typical:
    "From typical posting times, until this channel has 8 posts with a full week of results.",
} as const;

const METHOD_TEXT: Record<ForecastView["method"], string> = {
  lightgbm: "Trained model",
  "channel-baseline": "This channel's results, adjusted for this post",
  "service-prior": "Typical estimate, not yet from this channel's results",
};

export function ForecastMeta({ forecast }: { forecast: ForecastView }) {
  return (
    <p className="text-ink-3 text-xs">
      {METHOD_TEXT[forecast.method]} · {forecast.modelVersion} ·{" "}
      <time dateTime={forecast.createdAt} title={fullTime(forecast.createdAt)}>
        forecast {relativeTime(forecast.createdAt)}
      </time>
    </p>
  );
}

export function CountryMap({ forecast, home }: { forecast: ForecastView; home: string | null }) {
  return (
    <section>
      <h3 className="mb-1 font-semibold text-sm">Where it's trending</h3>
      {forecast.countryMatches.length === 0 ? (
        <p className="text-ink-2 text-sm">
          Nothing trending right now matches this post in the countries Forecast follows.
        </p>
      ) : (
        <Suspense fallback={<div className="aspect-[2/1] w-full rounded-tile bg-canvas-strong" />}>
          <TrendMap home={home} matches={forecast.countryMatches} />
        </Suspense>
      )}
    </section>
  );
}

/** The pre-publish re-check: when it will run, or what it found. */
export function PrePublishCheck({ data }: { data: PostForecastResponse }) {
  const { recheck, recheckAt } = data;
  if (!recheck && !recheckAt) return null;
  return (
    <section>
      <h2 className={cn(cardTitle, "mb-2")}>Pre-publish check</h2>
      {recheck ? (
        <div className="grid gap-2 text-sm">
          <p className="text-ink-2">
            Checked against live trends{" "}
            <time dateTime={recheck.checkedAt} title={fullTime(recheck.checkedAt)}>
              {relativeTime(recheck.checkedAt)}
            </time>
            .
          </p>
          <ul className="grid gap-1.5">
            {recheck.newlySensitive ? (
              <li className="flex items-start gap-1.5 text-warn">
                <IconWarning className="mt-0.5 flex-none" size={16} />
                New: {recheck.sensitiveReason ?? "a sensitive moment"}
              </li>
            ) : (
              <li className="flex items-center gap-1.5">
                <IconCheck className="text-success" />
                {recheck.sensitive ? "Still flagged as sensitive" : "No sensitive moment"}
              </li>
            )}
            {recheck.p50Change !== null && (
              <li>
                Forecast{" "}
                {Math.abs(recheck.p50Change) < 0.05
                  ? "unchanged"
                  : `${signedPercent(recheck.p50Change)} since the last check`}
              </li>
            )}
            {recheck.newTrends.length > 0 && <li>Now matches: {recheck.newTrends.join(", ")}</li>}
          </ul>
        </div>
      ) : (
        recheckAt && (
          <p className="flex items-start gap-1.5 text-ink-2 text-sm">
            <IconClock className="mt-0.5 flex-none" />
            <span>
              Forecast re-checks this post against live trends at{" "}
              <time dateTime={recheckAt} title={fullTime(recheckAt)}>
                {postTime(recheckAt)}
              </time>
              , 30 minutes before it goes out.
            </span>
          </p>
        )
      )}
    </section>
  );
}
