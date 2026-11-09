import {
  COMPARE_MAX_TRENDS,
  COMPARE_REQUESTS_PER_DAY,
  type Comparison,
} from "@surge/shared/compare";
import { countryName } from "@surge/shared/countries";
import type { PostSummary } from "@surge/shared/posts";
import { type TrendSummary, trendSourceName } from "@surge/shared/trends";
import { alert, badge, button, card, cardTitle, input } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { compact, metricName, postWhen, relativeTime, signedPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChannelAvatar, StatusPill } from "./posts";
import { Spinner } from "./ui";
import { toast } from "./ui/sonner";

const POLL_MS = 2000;
const GIVE_UP_MS = 2 * 60_000;

function requestError(err: unknown) {
  if (err instanceof ApiError && err.status === 429) {
    return `You've run ${COMPARE_REQUESTS_PER_DAY} comparisons today. Try again tomorrow.`;
  }
  if (err instanceof ApiError && err.status === 409) {
    return "The post needs a forecast first, and the trends must still be in Forecast.";
  }
  return "Try again in a moment.";
}

/** How the lift reads: a gain, a loss, or about the same. */
function liftTone(lift: number): "success" | "danger" | "neutral" {
  if (lift >= 0.02) return "success";
  if (lift <= -0.02) return "danger";
  return "neutral";
}

function fitLabel(t: { matched: boolean; fit: number }) {
  if (t.matched) return "Matches";
  return t.fit >= 0.3 ? "Loose fit" : "No real match";
}

/** One comparison: the post riding the chosen trends, against its own forecast. */
export function ComparisonResult({ comparison: c }: { comparison: Comparison }) {
  const metric = metricName(c.targetMetric);
  const tone = liftTone(c.combined.lift);
  return (
    <section aria-label="Comparison result" className={cn(card(), "flex flex-col gap-5")}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className={cardTitle}>
            {c.trends.length === 1 ? "With this trend" : `With these ${c.trends.length} trends`}
          </h2>
          <p className="mt-0.5 line-clamp-2 text-ink-3 text-sm">
            {c.post.channel}: {c.post.preview || "No text"}
          </p>
        </div>
        <Link
          className={button({ size: "sm", variant: "secondary" })}
          params={{ id: c.post.id }}
          search={{ tab: "insights" }}
          to="/posts/$id"
        >
          Open post
        </Link>
      </div>

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <p className="flex items-baseline gap-2 font-display text-pitch tabular-nums leading-none">
          <span className="font-bold text-[40px] tracking-[-0.03em]">
            {compact(c.combined.p50)}
          </span>
          <span className="font-sans text-ink-2 text-sm">{metric} by day 7</span>
        </p>
        <span className={badge(tone, { dot: false })}>
          {signedPercent(c.combined.lift)} vs its forecast
        </span>
      </div>
      <p className="-mt-2 text-ink-2 text-sm">
        Likely {compact(c.combined.p10)}–{compact(c.combined.p90)}. Its own forecast is about{" "}
        {compact(c.base.p50)}.
      </p>

      {c.combined.sensitive && (
        <div className={alert("warn", { compact: true })}>
          {c.combined.sensitiveReason ?? "These trends touch a sensitive moment."} Think twice
          before tying the post to them.
        </div>
      )}
      {c.stale && (
        <div className={alert("neutral", { compact: true })}>
          The post changed after this comparison. Compare again for its current text.
        </div>
      )}

      <ul aria-label="Each trend" className="flex flex-col gap-2">
        {c.trends.map((t) => (
          <li
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 rounded-tile bg-fill px-4 py-3"
            key={t.trendId}
          >
            <div className="min-w-0">
              <p className="truncate font-semibold text-pitch text-sm">{t.term}</p>
              <p className="text-ink-3 text-xs">
                {trendSourceName(t.source)} in {countryName(t.country)}
                {t.approxTraffic !== null &&
                  `, ${compact(t.approxTraffic)}+ ${t.source === "x" ? "posts" : "searches"}`}
              </p>
            </div>
            <div className="text-right">
              <p className="font-semibold text-sm tabular-nums">
                {signedPercent(t.lift)} <span className="font-normal text-ink-3">on its own</span>
              </p>
              <p className="text-ink-3 text-xs">about {compact(t.p50)}</p>
            </div>
            <div className="col-span-2 flex items-center gap-3">
              <span
                aria-hidden
                className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-paper"
              >
                <span
                  className={cn(
                    "absolute inset-y-0 left-0 rounded-full",
                    t.matched ? "bg-chart-forecast" : "bg-chart-forecast/40",
                  )}
                  style={{ width: `${Math.max(4, Math.round(t.fit * 100))}%` }}
                />
              </span>
              <span className="w-[16ch] text-right text-ink-2 text-xs">
                {fitLabel(t)}, {Math.round(t.fit * 100)}% fit
              </span>
            </div>
          </li>
        ))}
      </ul>

      <p className="text-ink-3 text-xs">
        {c.basis === "model"
          ? "Scored by this channel's own forecasting model, against the trends its forecast already used."
          : "A rough estimate from how closeness to a trend usually moves reach. Once this channel has 5 posts with a full week of results, its own model scores comparisons."}{" "}
        Fit is how close the post's wording is to each trend. Made {relativeTime(c.createdAt)}.
      </p>
    </section>
  );
}

/** Choose one of the user's posts: newest first, filtered by text or channel. */
function PostPicker({ value, onChange }: { value: string | null; onChange: (id: string) => void }) {
  const [posts, setPosts] = useState<PostSummary[] | null>(null);
  const [query, setQuery] = useState("");
  const name = useId();
  useEffect(() => {
    void api
      .posts({ limit: 100 })
      .then((r) => setPosts(r.posts))
      .catch(() => setPosts([]));
  }, []);
  if (!posts) return <Spinner />;
  const q = query.trim().toLowerCase();
  const shown = posts
    .filter((p) => p.forecast)
    .filter(
      (p) =>
        !q ||
        p.text.toLowerCase().includes(q) ||
        (p.channel.displayName || p.channel.name).toLowerCase().includes(q),
    );
  return (
    <div className="flex flex-col gap-3">
      <input
        aria-label="Find a post"
        className={input({ size: "sm" })}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Find a post by its text or channel"
        type="search"
        value={query}
      />
      {shown.length ? (
        <fieldset className="flex max-h-[360px] min-w-0 flex-col gap-1.5 overflow-y-auto overflow-x-hidden">
          <legend className="sr-only">Post to compare</legend>
          {shown.map((p) => {
            const when = postWhen(p);
            return (
              <label
                className="flex cursor-pointer items-center gap-3 rounded-tile px-3 py-2.5 transition-colors hover:bg-fill has-checked:bg-highlight has-focus-visible:shadow-[var(--shadow-focus)]"
                key={p.id}
              >
                <input
                  checked={value === p.id}
                  className="sr-only"
                  name={name}
                  onChange={() => onChange(p.id)}
                  type="radio"
                />
                <ChannelAvatar badge channel={p.channel} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">
                    {p.text.trim() || <span className="text-ink-3">No text</span>}
                  </span>
                  <span className="block truncate text-ink-3 text-xs">
                    {p.channel.displayName || p.channel.name}, {when.label.toLowerCase()}{" "}
                    {relativeTime(when.at)}
                  </span>
                </span>
                <StatusPill status={p.status} />
              </label>
            );
          })}
        </fieldset>
      ) : (
        <p className="text-ink-3 text-sm">
          {posts.length
            ? "No forecast posts match that."
            : "No posts with a forecast yet. They appear here once Forecast has read them."}
        </p>
      )}
    </div>
  );
}

/**
 * Compare: pick trends (on the Trending tab) and one of your posts, and see
 * how the post would do riding them, against its own forecast.
 */
export function ComparePanel({
  picked,
  onRemove,
  onPickMore,
}: {
  picked: readonly string[];
  onRemove: (id: string) => void;
  onPickMore: () => void;
}) {
  const [trends, setTrends] = useState<TrendSummary[] | null>(null);
  const [postId, setPostId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Comparison | null>(null);
  const [recent, setRecent] = useState<Comparison[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const loadRecent = useCallback(
    () =>
      void api
        .comparisons()
        .then((r) => setRecent(r.comparisons))
        .catch(() => {}),
    [],
  );
  useEffect(loadRecent, [loadRecent]);

  const key = picked.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `picked`
  useEffect(() => {
    if (!picked.length) {
      setTrends([]);
      return;
    }
    let live = true;
    void api
      .trendsLookup(picked)
      .then((r) => live && setTrends(r.trends))
      .catch(() => live && setTrends([]));
    return () => {
      live = false;
    };
  }, [key]);

  const show = (c: Comparison) => {
    setResult(c);
    requestAnimationFrame(() => resultRef.current?.scrollIntoView({ block: "nearest" }));
  };

  async function run() {
    if (!postId || !picked.length) return;
    setRunning(true);
    try {
      const { jobId } = await api.createComparison({ postId, trendIds: [...picked] });
      const since = Date.now();
      const tick = async () => {
        try {
          const s = await api.comparisonRequest(jobId);
          if (s.state === "done" && s.comparisonId) {
            const { comparison } = await api.comparison(s.comparisonId);
            setRunning(false);
            show(comparison);
            loadRecent();
            return;
          }
          if (s.state === "failed" || s.state === "skipped") {
            setRunning(false);
            toast.error("Couldn't compare", { description: s.message ?? "Try again." });
            return;
          }
        } catch {}
        if (Date.now() - since > GIVE_UP_MS) {
          setRunning(false);
          toast("Still working on it", {
            description: "The comparison appears under Recent comparisons when it's done.",
          });
          return;
        }
        timer.current = setTimeout(tick, POLL_MS);
      };
      timer.current = setTimeout(tick, 1000);
    } catch (err) {
      setRunning(false);
      toast.error("Couldn't compare", { description: requestError(err) });
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-4 max-[900px]:grid-cols-1">
        <section aria-label="Trends to compare" className={cn(card(), "min-w-0")}>
          <h2 className={cn(cardTitle, "mb-1")}>1. Trends</h2>
          <p className="mb-4 text-ink-3 text-sm">
            Up to {COMPARE_MAX_TRENDS}, from any of your countries and sources.
          </p>
          {trends === null ? (
            <Spinner />
          ) : trends.length ? (
            <ul className="mb-4 flex flex-wrap gap-2">
              {trends.map((t) => (
                <li
                  className="inline-flex items-center gap-1.5 rounded-full bg-highlight py-1 pr-1 pl-3 text-sm"
                  key={t.id}
                >
                  <span className="font-semibold text-pitch">{t.term}</span>
                  <span className="text-ink-3 text-xs">
                    {trendSourceName(t.source)}, {t.country}
                  </span>
                  <button
                    aria-label={`Remove ${t.term}`}
                    className="grid size-6 place-items-center rounded-full text-ink-2 hover:bg-paper"
                    onClick={() => onRemove(t.id)}
                    type="button"
                  >
                    <span aria-hidden>×</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mb-4 text-ink-2 text-sm">No trends picked yet.</p>
          )}
          {picked.length < COMPARE_MAX_TRENDS && (
            <button
              className={button({ size: "sm", variant: "secondary" })}
              onClick={onPickMore}
              type="button"
            >
              {trends?.length ? "Pick more trends" : "Pick trends"}
            </button>
          )}
        </section>

        <section aria-label="Post to compare" className={cn(card(), "min-w-0")}>
          <h2 className={cn(cardTitle, "mb-1")}>2. Post</h2>
          <p className="mb-4 text-ink-3 text-sm">Any post with a forecast, sent or not.</p>
          <PostPicker onChange={setPostId} value={postId} />
        </section>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          className={button({ variant: "primary" })}
          disabled={!postId || !picked.length || running}
          onClick={() => void run()}
          type="button"
        >
          {running ? <Spinner /> : "Compare"}
        </button>
        {running && <span className="text-ink-2 text-sm">Scoring the post against them…</span>}
        {!running && (!postId || !picked.length) && (
          <span className="text-ink-3 text-sm">
            {!picked.length ? "Pick at least one trend" : "Choose a post"} to compare.
          </span>
        )}
      </div>

      <div ref={resultRef}>{result && <ComparisonResult comparison={result} />}</div>

      {recent.length > 0 && (
        <section aria-label="Recent comparisons" className={card()}>
          <h2 className={cn(cardTitle, "mb-3")}>Recent comparisons</h2>
          <ul className="flex flex-col gap-1">
            {recent.map((c) => (
              <li key={c.id}>
                <button
                  aria-current={result?.id === c.id ? "true" : undefined}
                  className="flex w-full items-center gap-3 rounded-tile px-3 py-2.5 text-left transition-colors hover:bg-fill aria-[current=true]:bg-highlight"
                  onClick={() => show(c)}
                  type="button"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold text-sm">
                      {c.trends.map((t) => t.term).join(", ")}
                    </span>
                    <span className="block truncate text-ink-3 text-xs">
                      {c.post.channel}: {c.post.preview || "No text"}
                    </span>
                  </span>
                  <span className={badge(liftTone(c.combined.lift), { dot: false })}>
                    {signedPercent(c.combined.lift)}
                  </span>
                  <span className="whitespace-nowrap text-ink-3 text-xs">
                    {relativeTime(c.createdAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
