import { type CountryCode, countryName } from "@surge/shared/countries";
import type { PostForecastResponse } from "@surge/shared/forecasts";
import type { PostSummary } from "@surge/shared/posts";
import { button, card, cardTitle } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { compact, metricName, postTime, postWhen } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChannelAvatar, StatusPill } from "./posts";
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

/** The right-hand panel on /posts: the selected post and its fit in each target country. */
export function PostSummaryPanel({
  post,
  channels = [post],
  targetCountries,
}: {
  post: PostSummary;
  /** The same post on other channels (a grouped row): switch between them. */
  channels?: readonly PostSummary[];
  targetCountries: CountryCode[];
}) {
  const { data, failed } = usePostForecast(post.id);
  const forecast = data?.forecast ?? null;
  const when = postWhen(post);
  const d7 = forecast?.days.at(-1);
  const scores = new Map(forecast?.countryScores.map((s) => [s.country, s]) ?? []);
  const hasScores = (forecast?.countryScores.length ?? 0) > 0;

  return (
    <aside aria-label="Post summary" className={cn(card(), "flex flex-col gap-4")}>
      <div className="flex items-center gap-3">
        <ChannelAvatar badge channel={post.channel} size={36} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold text-sm">
            {post.channel.displayName || post.channel.name}
          </p>
          <p className="text-ink-3 text-xs">
            {when.label} {postTime(when.at)}
          </p>
        </div>
        <StatusPill status={post.status} />
      </div>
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
      <p className="line-clamp-4 whitespace-pre-line break-words text-sm">
        {post.text.trim() || <span className="text-ink-3">No text</span>}
      </p>

      <section>
        <h2 className={cn(cardTitle, "mb-1 text-base")}>7-day forecast</h2>
        {failed ? (
          <p className="text-ink-3 text-sm">Couldn't load the forecast.</p>
        ) : !data ? (
          <Spinner />
        ) : forecast && d7 ? (
          <p className="text-sm">
            <span className="font-bold text-lg text-pitch tabular-nums">{compact(d7.p50)}</span>{" "}
            {metricName(forecast.targetMetric)}
            <span className="block text-ink-3 tabular-nums">
              likely {compact(d7.p10)}–{compact(d7.p90)}
            </span>
          </p>
        ) : (
          <p className="text-ink-3 text-sm">
            {data.pending ? "Forecast on its way." : "No forecast for this post."}
          </p>
        )}
      </section>

      <section>
        <h2 className={cn(cardTitle, "mb-1 text-base")}>Trend fit by country</h2>
        <p className="mb-3 text-ink-3 text-xs">
          How closely this post matches what's trending in each of your countries right now. Buffer
          doesn't report results by country.
        </p>
        {forecast && !hasScores && <UpdateForecast postId={post.id} />}
        <ul className="grid grid-cols-2 gap-x-2 gap-y-4">
          {targetCountries.map((code) => {
            const s = scores.get(code);
            const name = countryName(code);
            return (
              <li className="flex flex-col items-center text-center" key={code}>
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
              </li>
            );
          })}
        </ul>
      </section>

      <Link className="font-semibold text-sm" params={{ id: post.id }} to="/posts/$id">
        Open full forecast
      </Link>
    </aside>
  );
}
