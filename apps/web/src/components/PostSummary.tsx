import type { BenchmarkResponse } from "@surge/shared/benchmarks";
import type { CountryCode } from "@surge/shared/countries";
import type { PostForecastResponse } from "@surge/shared/forecasts";
import type { PostSummary } from "@surge/shared/posts";
import { button, cardTitle } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { compact, metricName, postTime, postWhen, serviceName } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CountryAnalysis } from "./CountryAnalysis";
import { CountryFitGrid } from "./CountryFit";
import { Dialog } from "./Dialog";
import { ChannelAvatar, ForecastFigure, StatusPill } from "./posts";
import { ServiceIcon } from "./ServiceIcon";
import { Spinner } from "./ui";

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
                    method: forecast.method,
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
            <CountryFitGrid
              forecast={forecast}
              onOpen={setCountry}
              onUpdateRequested={() => cache.delete(post.id)}
              postId={post.id}
              targetCountries={targetCountries}
            />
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
