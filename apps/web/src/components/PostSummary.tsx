import type { BenchmarkResponse } from "@surge/shared/benchmarks";
import { type CountryCode, countryName } from "@surge/shared/countries";
import type { PostForecastResponse } from "@surge/shared/forecasts";
import type { PostSummary } from "@surge/shared/posts";
import { button, cardTitle } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { compact, metricName, postTime, postWhen, serviceName } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CountryAnalysis } from "./CountryAnalysis";
import { Dialog } from "./Dialog";
import { ChannelAvatar, ForecastFigure, StatusPill } from "./posts";
import { ServiceIcon } from "./ServiceIcon";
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
function UpdateForecast({ postId }: { postId: string }) {
  const [state, setState] = useState<"idle" | "busy" | "queued">("idle");
  async function update() {
    setState("busy");
    try {
      await api.refreshForecast(postId);
      cache.delete(postId);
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

// Forecasts per post, kept while the page is open.
const cache = new Map<string, PostForecastResponse>();

function usePostForecast(postId: string) {
  const [data, setData] = useState<PostForecastResponse | null>(cache.get(postId) ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setData(cache.get(postId) ?? null);
    setFailed(false);
    api
      .postForecast(postId)
      .then((d) => {
        cache.set(postId, d);
        if (live) setData(d);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [postId]);
  return { data, failed };
}

/**
 * The post's summary on /posts, as a modal over the grid: its forecast and its
 * fit in each target country, with the way into the full forecast at the bottom.
 */
export function PostSummaryDialog({
  post,
  channels = [post],
  targetCountries,
  onClose,
}: {
  post: PostSummary;
  /** The same post on other channels (a grouped card): switch between them. */
  channels?: readonly PostSummary[];
  targetCountries: CountryCode[];
  onClose: () => void;
}) {
  const { data, failed } = usePostForecast(post.id);
  // A country opened from the trend-fit grid: its analysis replaces the summary.
  const [country, setCountry] = useState<CountryCode | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different post starts on its summary
  useEffect(() => setCountry(null), [post.id]);
  const backToSummary = () => {
    const code = country;
    setCountry(null);
    // Focus returns to the country the user came from.
    requestAnimationFrame(() => document.getElementById(`fit-${code}`)?.focus());
  };
  const forecast = data?.forecast ?? null;
  const when = postWhen(post);
  const d7 = forecast?.days.at(-1);
  const scores = new Map(forecast?.countryScores.map((s) => [s.country, s]) ?? []);
  const hasScores = (forecast?.countryScores.length ?? 0) > 0;

  return (
    <Dialog
      closeOnBackdrop
      description={
        <span className="inline-flex flex-wrap items-center gap-2">
          {when.label} {postTime(when.at)}
          <StatusPill status={post.status} />
        </span>
      }
      footer={
        <Link
          className={button({ variant: "primary", block: true })}
          params={{ id: post.id }}
          to="/posts/$id"
        >
          Open full forecast
        </Link>
      }
      leading={<ChannelAvatar badge channel={post.channel} size={44} />}
      onClose={onClose}
      open
      title={post.channel.displayName || post.channel.name}
    >
      {country ? (
        <CountryAnalysis country={country} onBack={backToSummary} postId={post.id} />
      ) : (
        <section aria-label="Post summary" className="flex flex-col gap-5">
          {channels.length > 1 && (
            <nav aria-label="Channels for this post" className="flex flex-wrap gap-1.5">
              {channels.map((c) => (
                <Link
                  aria-current={c.id === post.id ? "true" : undefined}
                  className="inline-flex items-center gap-1.5 rounded-full bg-fill px-2.5 py-1 text-ink-2 text-xs no-underline hover:bg-fill-hover hover:no-underline aria-[current=true]:bg-highlight aria-[current=true]:font-semibold aria-[current=true]:text-pitch"
                  key={c.id}
                  replace
                  resetScroll={false}
                  search={(prev: Record<string, unknown>) => ({ ...prev, post: c.id })}
                  to="/posts"
                >
                  <ServiceIcon service={c.service} size={12} />
                  {c.channel.displayName || c.channel.name}
                </Link>
              ))}
            </nav>
          )}
          <p className="line-clamp-6 whitespace-pre-line break-words text-sm">
            {post.text.trim() || <span className="text-ink-3">No text</span>}
          </p>

          <section className="rounded-tile bg-fill px-4 py-3.5">
            <h3 className={cn(cardTitle, "mb-2 text-base")}>7-day forecast</h3>
            {failed ? (
              <p className="text-ink-3 text-sm">Couldn't load the forecast.</p>
            ) : !data ? (
              <Spinner />
            ) : forecast && d7 ? (
              <>
                <ForecastFigure
                  forecast={{
                    p10: d7.p10,
                    p50: d7.p50,
                    p90: d7.p90,
                    metric: forecast.targetMetric,
                  }}
                  scale={null}
                />
                <BenchmarkLine postId={post.id} />
              </>
            ) : (
              <p className="text-ink-3 text-sm">
                {data.pending ? "Forecast on its way." : "No forecast for this post."}
              </p>
            )}
          </section>

          <section>
            <h3 className={cn(cardTitle, "mb-1 text-base")}>Trend fit by country</h3>
            <p className="mb-3 text-ink-3 text-xs">
              How closely this post matches what's trending in each of your countries right now.
              Open a country for trends, timing and context there.
            </p>
            {forecast && !hasScores && <UpdateForecast postId={post.id} />}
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
                      onClick={() => setCountry(code)}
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
                      <span className="mt-1.5 font-semibold text-primary text-xs">
                        See analysis
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </section>
      )}
    </Dialog>
  );
}

const TYPE_NAMES: Record<string, string> = {
  video: "video posts",
  image: "image posts",
  link: "link posts",
  text: "text posts",
  any: "posts",
};
const PART_NAMES: Record<string, string> = {
  morning: " in the morning",
  afternoon: " in the afternoon",
  evening: " in the evening",
  night: " at night",
  any: "",
};
const POSITION: Record<string, string> = {
  below: "Yours is forecast below that range.",
  typical: "Yours is forecast within it.",
  above: "Yours is forecast above it.",
};

/** How similar posts usually do (anonymised benchmarks), under the forecast. */
function BenchmarkLine({ postId }: { postId: string }) {
  const [data, setData] = useState<BenchmarkResponse | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    api
      .benchmark(postId)
      .then((d) => live && setData(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [postId]);
  if (!data) return null;
  const b = data.benchmark;
  if (!b) {
    return (
      <p className="mt-3 text-ink-3 text-xs">
        Benchmarks from similar posts appear once enough accounts share their results.{" "}
        {!data.sharing && (
          <Link className="font-semibold" to="/settings">
            Share yours
          </Link>
        )}
      </p>
    );
  }
  const platform = serviceName(b.service);
  return (
    <p className="mt-3 text-ink-2 text-sm">
      {platform} {TYPE_NAMES[b.contentType]}
      {PART_NAMES[b.daypart]} usually get{" "}
      <span className="font-semibold text-pitch tabular-nums">
        {compact(b.p25)}–{compact(b.p75)}
      </span>{" "}
      {metricName(b.metric)} in 7 days{b.position ? `. ${POSITION[b.position]}` : "."}
      <span className="block text-ink-3 text-xs">
        Anonymised, from {b.accounts} accounts that share their results.
      </span>
    </p>
  );
}
