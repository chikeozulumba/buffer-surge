import { type CountryCode, countryName } from "@surge/shared/countries";
import type { ForecastView } from "@surge/shared/forecasts";
import { button } from "@surge/ui";
import { useState } from "react";
import { api } from "@/lib/api";
import { Spinner } from "./ui";
import { toast } from "./ui/sonner";

/** One country's trend fit as a doughnut: a single value against a full ring. */
export function FitDoughnut({ fit, label }: { fit: number | null; label: string }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  const pct = fit === null ? null : Math.round(fit * 100);
  return (
    <svg
      aria-label={pct === null ? `${label}: no trend data yet` : `${label}: ${pct}% trend fit`}
      className="size-[84px]"
      role="img"
      viewBox="0 0 80 80"
    >
      <circle cx="40" cy="40" fill="none" r={r} stroke="var(--color-line)" strokeWidth="9" />
      {pct !== null && pct > 0 && (
        <circle
          cx="40"
          cy="40"
          fill="none"
          r={r}
          stroke="var(--color-chart-forecast)"
          strokeDasharray={`${(c * pct) / 100} ${c}`}
          strokeLinecap="round"
          strokeWidth="9"
          transform="rotate(-90 40 40)"
        />
      )}
      <text
        className="fill-ink font-semibold text-[15px] tabular-nums"
        dominantBaseline="central"
        textAnchor="middle"
        x="40"
        y="40"
      >
        {pct === null ? "—" : `${pct}%`}
      </text>
    </svg>
  );
}

/** For forecasts made before trend fit existed: ask for a fresh one. */
function UpdateForecast({ postId, onRequested }: { postId: string; onRequested?: () => void }) {
  const [state, setState] = useState<"idle" | "busy" | "queued">("idle");
  async function update() {
    setState("busy");
    try {
      await api.refreshForecast(postId);
      onRequested?.();
      setState("queued");
    } catch {
      setState("idle");
      toast.error("Couldn't update the forecast", { description: "Try again in a moment." });
    }
  }
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-tile bg-fill px-3 py-2 text-ink-2 text-xs">
      <span className="min-w-0 flex-1">
        {state === "queued"
          ? "Updating: the new forecast appears here in a minute or two."
          : "This forecast was made before trend fit was added."}
      </span>
      {state !== "queued" && (
        <button
          className={button({ size: "xs", variant: "outline" })}
          disabled={state === "busy"}
          onClick={update}
          type="button"
        >
          {state === "busy" ? <Spinner /> : "Update forecast"}
        </button>
      )}
    </div>
  );
}

/**
 * How closely a post matches what's trending in each target country, as a
 * grid of doughnuts. Each opens that country's analysis (`onOpen`); the
 * buttons have ids `fit-<code>` so focus can return to them.
 */
export function CountryFitGrid({
  postId,
  forecast,
  targetCountries,
  onOpen,
  onUpdateRequested,
}: {
  postId: string;
  forecast: ForecastView | null;
  targetCountries: readonly CountryCode[];
  onOpen: (country: CountryCode) => void;
  /** A fresh forecast was asked for (old forecasts have no trend fit). */
  onUpdateRequested?: () => void;
}) {
  const scores = new Map(forecast?.countryScores.map((s) => [s.country, s]) ?? []);
  const hasScores = (forecast?.countryScores.length ?? 0) > 0;
  return (
    <>
      <p className="mb-3 text-ink-3 text-xs">
        How closely this post matches what's trending in each of your countries right now. Open a
        country for trends, timing and context there.
      </p>
      {forecast && !hasScores && (
        <UpdateForecast
          postId={postId}
          {...(onUpdateRequested ? { onRequested: onUpdateRequested } : {})}
        />
      )}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-x-2 gap-y-4">
        {targetCountries.map((code) => {
          const s = scores.get(code);
          const name = countryName(code);
          return (
            <li key={code}>
              <button
                aria-label={`${name}: see how this post could land there`}
                className="flex w-full flex-col items-center rounded-tile px-2 py-2.5 text-center transition-colors hover:bg-fill focus-visible:shadow-[var(--shadow-focus)] focus-visible:outline-none"
                id={`fit-${code}`}
                onClick={() => onOpen(code)}
                type="button"
              >
                <FitDoughnut fit={forecast && s ? s.fit : null} label={name} />
                <span className="mt-1 font-semibold text-sm">{name}</span>
                <span className="line-clamp-2 text-ink-3 text-xs">
                  {!forecast
                    ? "Waiting for a forecast"
                    : !hasScores
                      ? "Not in this forecast"
                      : s?.term
                        ? `“${s.term}”`
                        : s
                          ? "No matching trend"
                          : "No trends yet"}
                </span>
                <span className="mt-1.5 font-semibold text-primary text-xs">See analysis</span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
