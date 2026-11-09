import {
  COMPARE_MAX_TRENDS,
  COMPARE_REQUESTS_PER_DAY,
  type Comparison,
} from "@surge/shared/compare";
import { type CountryCode, countryName } from "@surge/shared/countries";
import type { PostSummary } from "@surge/shared/posts";
import {
  TREND_SOURCE_NAMES,
  type TrendSummary,
  type TrendsResponse,
  trendSourceName,
} from "@surge/shared/trends";
import { alert, badge, button, card, input, num, table, tableScroll } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { compact, metricName, postWhen, relativeTime, signedPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChannelAvatar, StatusPill } from "./posts";
import { StateView } from "./StateView";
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

const volume = (t: { approxTraffic: number | null; source: string }) =>
  t.approxTraffic === null
    ? null
    : `${compact(t.approxTraffic)}+ ${t.source === "x" ? "posts" : "searches"}`;

// ── Filter pills ─────────────────────────────────────────────────────────

/** Closes on a click outside or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

/**
 * A step of the comparison as a pill: its name and current choice. Clicking
 * it opens a panel to change the choice.
 */
function FilterPill({
  label,
  value,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  /** The current choice; null shows the pill as still to do. */
  value: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  const ref = useDismiss(open, close);
  const panelId = useId();
  return (
    <div className="relative min-w-0" ref={ref}>
      <button
        aria-controls={panelId}
        aria-expanded={open}
        className={cn(
          "inline-flex h-10 max-w-[360px] items-center gap-2 rounded-full px-4 text-sm transition-colors max-[640px]:max-w-full",
          value
            ? "bg-highlight text-pitch hover:bg-highlight/80"
            : "bg-fill text-ink-2 hover:bg-fill-hover",
          "aria-expanded:shadow-[0_0_0_2px_var(--color-paper),0_0_0_4px_var(--color-ring)]",
        )}
        onClick={() => onOpenChange(!open)}
        type="button"
      >
        <span className="font-semibold">{label}</span>
        <span className="min-w-0 truncate">{value ?? "Choose"}</span>
        <span aria-hidden className="text-ink-3 text-xs">
          ▾
        </span>
      </button>
      {open && (
        <div
          className="absolute top-[calc(100%+8px)] left-0 z-40 w-[min(440px,calc(100vw-32px))] animate-menu-in rounded-[14px] bg-paper p-4 shadow-[0_12px_32px_-8px_rgb(15_23_42/0.25),0_2px_6px_rgb(15_23_42/0.08)]"
          id={panelId}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** Trends to compare: the current country's live trends by source, as checkboxes. */
function TrendChooser({
  data,
  countries,
  picked,
  pickedTrends,
  onPicked,
  onCountry,
  onDone,
}: {
  data: TrendsResponse;
  countries: readonly CountryCode[];
  picked: readonly string[];
  /** The picked trends, from any country (shown first). */
  pickedTrends: readonly TrendSummary[];
  onPicked: (ids: string[]) => void;
  onCountry: (country: CountryCode) => void;
  onDone: () => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const now = Date.now();
  const live = data.trends.filter(
    (t) =>
      Date.parse(t.expiresAt) > now && !picked.includes(t.id) && t.term.toLowerCase().includes(q),
  );
  const order = Object.keys(TREND_SOURCE_NAMES);
  const rank = (src: string) => {
    const i = order.indexOf(src);
    return i === -1 ? order.length : i;
  };
  const sources = [...new Set(live.map((t) => t.source))].sort(
    (a, b) => rank(a) - rank(b) || a.localeCompare(b),
  );
  const full = picked.length >= COMPARE_MAX_TRENDS;
  const toggle = (id: string) =>
    onPicked(picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id]);
  const row = (t: TrendSummary) => (
    <li key={t.id}>
      <label className="flex cursor-pointer items-center gap-3 rounded-tile px-2.5 py-2 hover:bg-fill has-disabled:cursor-default has-disabled:opacity-50">
        <input
          checked={picked.includes(t.id)}
          className="size-4 accent-primary"
          disabled={full && !picked.includes(t.id)}
          onChange={() => toggle(t.id)}
          type="checkbox"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-sm">{t.term}</span>
          <span className="block truncate text-ink-3 text-xs">
            {trendSourceName(t.source)} in {countryName(t.country)}
            {volume(t) && `, ${volume(t)}`}
          </span>
        </span>
      </label>
    </li>
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <select
          aria-label="Country"
          className={cn(input({ size: "sm" }), "w-auto pr-8")}
          onChange={(e) => onCountry(e.target.value as CountryCode)}
          value={data.country}
        >
          {countries.map((c) => (
            <option key={c} value={c}>
              {countryName(c)}
            </option>
          ))}
        </select>
        <input
          aria-label="Find a trend"
          className={input({ size: "sm" })}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a trend"
          type="search"
          value={query}
        />
      </div>
      <p className="text-ink-3 text-xs">
        {picked.length} of {COMPARE_MAX_TRENDS} picked, from any country or source.
      </p>
      <div className="max-h-[320px] overflow-y-auto">
        {pickedTrends.length > 0 && (
          <ul aria-label="Picked trends" className="mb-2">
            {pickedTrends.map(row)}
          </ul>
        )}
        {sources.map((s) => (
          <section className="mb-2" key={s}>
            <h3 className="px-2.5 pt-2 pb-1 font-semibold text-ink-3 text-xs">
              {trendSourceName(s)}
            </h3>
            <ul aria-label={`${trendSourceName(s)} trends`}>
              {live.filter((t) => t.source === s).map(row)}
            </ul>
          </section>
        ))}
        {!sources.length && !pickedTrends.length && (
          <p className="px-2.5 py-3 text-ink-3 text-sm">
            {q ? "No trends match that." : `Nothing trending in ${countryName(data.country)} now.`}
          </p>
        )}
      </div>
      <button
        className={cn(button({ size: "sm", variant: "primary" }), "self-end")}
        onClick={onDone}
        type="button"
      >
        Done
      </button>
    </div>
  );
}

/** One of the user's forecast posts, newest first, filtered by text or channel. */
function PostChooser({
  posts,
  value,
  onChange,
}: {
  posts: PostSummary[] | null;
  value: string | null;
  onChange: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const name = useId();
  if (!posts) return <Spinner />;
  const q = query.trim().toLowerCase();
  const shown = posts.filter(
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
        <fieldset className="flex max-h-[320px] min-w-0 flex-col gap-1 overflow-y-auto overflow-x-hidden">
          <legend className="sr-only">Post to compare</legend>
          {shown.map((p) => {
            const when = postWhen(p);
            return (
              <label
                className="flex cursor-pointer items-center gap-3 rounded-tile px-2.5 py-2 transition-colors hover:bg-fill has-checked:bg-highlight has-focus-visible:shadow-[var(--shadow-focus)]"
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
            ? "No posts match that."
            : "No posts with a forecast yet. They appear here once Forecast has read them."}
        </p>
      )}
    </div>
  );
}

// ── Results ──────────────────────────────────────────────────────────────

/** A comparison's breakdown: each trend, and what the figures are based on. */
function ComparisonDetails({ c }: { c: Comparison }) {
  return (
    <div className="flex flex-col gap-3 py-1">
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
                {volume(t) && `, ${volume(t)}`}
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
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-ink-3 text-xs">
          Likely {compact(c.combined.p10)}–{compact(c.combined.p90)} {metricName(c.targetMetric)} by
          day 7; its own forecast is about {compact(c.base.p50)}.{" "}
          {c.basis === "model"
            ? "Scored by this channel's own forecasting model."
            : "A rough estimate from how closeness to a trend usually moves reach, until this channel has 5 posts with a full week of results."}{" "}
          Fit is how close the post's wording is to each trend.
        </p>
        <Link
          className={button({ size: "sm", variant: "secondary" })}
          params={{ id: c.post.id }}
          search={{ tab: "insights" }}
          to="/posts/$id"
        >
          Open post
        </Link>
      </div>
    </div>
  );
}

/** Comparisons as a table, newest first; a row opens its breakdown. */
function ComparisonsTable({
  rows,
  pending,
  expanded,
  onToggle,
}: {
  rows: Comparison[];
  /** A comparison being scored: shown as the first row. */
  pending: { trends: string; post: string } | null;
  expanded: string | null;
  onToggle: (id: string) => void;
}) {
  return (
    <div className={tableScroll}>
      <table aria-label="Comparisons" className={cn(table, "min-w-[760px]")}>
        <thead>
          <tr>
            <th scope="col">Trends</th>
            <th scope="col">Post</th>
            <th scope="col">Fit</th>
            <th className={num} scope="col">
              By day 7
            </th>
            <th className={num} scope="col">
              Vs its forecast
            </th>
            <th className={num} scope="col">
              When
            </th>
          </tr>
        </thead>
        <tbody>
          {pending && (
            <tr>
              <td className="max-w-[260px] truncate font-semibold">{pending.trends}</td>
              <td className="max-w-[240px] truncate text-ink-2">{pending.post}</td>
              <td colSpan={4}>
                <span className="inline-flex items-center gap-2 text-ink-2 text-sm">
                  <Spinner /> Scoring the post against them…
                </span>
              </td>
            </tr>
          )}
          {rows.map((c) => {
            const open = expanded === c.id;
            return (
              <Fragment key={c.id}>
                <tr
                  aria-selected={open}
                  className="cursor-pointer transition-colors hover:bg-fill aria-selected:bg-highlight/50"
                  onClick={() => onToggle(c.id)}
                >
                  <td className="max-w-[260px]">
                    <button
                      aria-controls={`cmp-${c.id}`}
                      aria-expanded={open}
                      className="block max-w-full truncate text-left font-semibold text-pitch"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggle(c.id);
                      }}
                      type="button"
                    >
                      {c.trends.map((t) => t.term).join(", ")}
                    </button>
                  </td>
                  <td className="max-w-[240px]">
                    <span className="block truncate">{c.post.preview || "No text"}</span>
                    <span className="block truncate text-ink-3 text-xs">{c.post.channel}</span>
                  </td>
                  <td className="whitespace-nowrap text-ink-2">
                    {Math.round(c.combined.fit * 100)}%
                  </td>
                  <td className={cn(num, "font-semibold tabular-nums")}>
                    {compact(c.combined.p50)}{" "}
                    <span className="font-normal text-ink-3 text-xs">
                      {metricName(c.targetMetric)}
                    </span>
                  </td>
                  <td className={num}>
                    <span className={badge(liftTone(c.combined.lift), { dot: false })}>
                      {signedPercent(c.combined.lift)}
                    </span>
                  </td>
                  <td className={cn(num, "text-ink-3 text-xs")}>{relativeTime(c.createdAt)}</td>
                </tr>
                {open && (
                  <tr id={`cmp-${c.id}`}>
                    <td className="bg-canvas/40" colSpan={6}>
                      <ComparisonDetails c={c} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ── The page ─────────────────────────────────────────────────────────────

/**
 * Compare: past comparisons as a table. "Begin comparison" opens the flow:
 * a Trends pill and a Post pill (each opens a chooser) and Compare, inline.
 */
export function ComparePanel({
  data,
  countries,
  picked,
  postId,
  onPicked,
  onPost,
  onCountry,
}: {
  /** The current country's trends, to pick from. */
  data: TrendsResponse;
  countries: readonly CountryCode[];
  picked: readonly string[];
  postId: string | null;
  onPicked: (ids: string[]) => void;
  onPost: (id: string | null) => void;
  onCountry: (country: CountryCode) => void;
}) {
  const [begun, setBegun] = useState(picked.length > 0 || postId !== null);
  const [open, setOpen] = useState<"trends" | "post" | null>(null);
  const [pickedTrends, setPickedTrends] = useState<TrendSummary[]>([]);
  const [posts, setPosts] = useState<PostSummary[] | null>(null);
  const [rows, setRows] = useState<Comparison[] | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [pending, setPending] = useState<{ trends: string; post: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  useEffect(() => {
    void api
      .comparisons()
      .then((r) => setRows(r.comparisons))
      .catch(() => setRows([]));
    void api
      .posts({ limit: 100 })
      .then((r) => setPosts(r.posts.filter((p) => p.forecast)))
      .catch(() => setPosts([]));
  }, []);

  const key = picked.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `picked`
  useEffect(() => {
    if (!picked.length) {
      setPickedTrends([]);
      return;
    }
    let live = true;
    void api
      .trendsLookup(picked)
      .then((r) => live && setPickedTrends(r.trends))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key]);

  const post = posts?.find((p) => p.id === postId) ?? null;
  const trendsLabel = pickedTrends.length
    ? `${pickedTrends[0]?.term}${pickedTrends.length > 1 ? ` +${pickedTrends.length - 1}` : ""}`
    : null;
  const postLabel = post ? post.text.trim() || "No text" : null;

  const begin = () => {
    setBegun(true);
    setOpen(picked.length ? "post" : "trends");
  };
  const cancel = () => {
    setBegun(false);
    setOpen(null);
    onPicked([]);
    onPost(null);
  };

  async function run() {
    if (!postId || !picked.length) return;
    setOpen(null);
    setPending({
      trends: pickedTrends.map((t) => t.term).join(", "),
      post: postLabel ?? "",
    });
    const stop = (message?: string) => {
      setPending(null);
      if (message) toast.error("Couldn't compare", { description: message });
    };
    try {
      const { jobId } = await api.createComparison({ postId, trendIds: [...picked] });
      const since = Date.now();
      const tick = async () => {
        try {
          const s = await api.comparisonRequest(jobId);
          if (s.state === "done" && s.comparisonId) {
            const { comparison } = await api.comparison(s.comparisonId);
            stop();
            setRows((prev) => [comparison, ...(prev ?? []).filter((r) => r.id !== comparison.id)]);
            setExpanded(comparison.id);
            return;
          }
          if (s.state === "failed" || s.state === "skipped") {
            stop(s.message ?? "Try again.");
            return;
          }
        } catch {}
        if (Date.now() - since > GIVE_UP_MS) {
          setPending(null);
          toast("Still working on it", {
            description: "The comparison appears in the table when it's done.",
          });
          return;
        }
        timer.current = setTimeout(tick, POLL_MS);
      };
      timer.current = setTimeout(tick, 1000);
    } catch (err) {
      stop(requestError(err));
    }
  }

  const ready = postId !== null && picked.length > 0 && !pending;
  return (
    <div className="flex flex-col gap-4">
      <section
        aria-label="New comparison"
        className={cn(card(), "flex flex-wrap items-center gap-3")}
      >
        {begun ? (
          <>
            <FilterPill
              label="Trends"
              onOpenChange={(o) => setOpen(o ? "trends" : null)}
              open={open === "trends"}
              value={trendsLabel}
            >
              <TrendChooser
                countries={countries}
                data={data}
                onCountry={onCountry}
                onDone={() => setOpen(postId ? null : "post")}
                onPicked={onPicked}
                picked={picked}
                pickedTrends={pickedTrends}
              />
            </FilterPill>
            <FilterPill
              label="Post"
              onOpenChange={(o) => setOpen(o ? "post" : null)}
              open={open === "post"}
              value={postLabel}
            >
              <PostChooser
                onChange={(id) => {
                  onPost(id);
                  setOpen(null);
                }}
                posts={posts}
                value={postId}
              />
            </FilterPill>
            <button
              className={button({ variant: "primary" })}
              disabled={!ready}
              onClick={() => void run()}
              type="button"
            >
              {pending ? <Spinner /> : "Compare"}
            </button>
            <button className={button({ variant: "ghost" })} onClick={cancel} type="button">
              Cancel
            </button>
          </>
        ) : (
          <>
            <p className="min-w-0 flex-1 text-ink-2 text-sm">
              Pick up to {COMPARE_MAX_TRENDS} trends and one of your posts to see how the post would
              do with them, against its own forecast.
            </p>
            <button className={button({ variant: "primary" })} onClick={begin} type="button">
              Begin comparison
            </button>
          </>
        )}
      </section>

      <section aria-label="Comparisons" className={card({ flush: true })}>
        {rows === null ? (
          <div className="p-6">
            <Spinner />
          </div>
        ) : rows.length || pending ? (
          <ComparisonsTable
            expanded={expanded}
            onToggle={(id) => setExpanded((e) => (e === id ? null : id))}
            pending={pending}
            rows={rows}
          />
        ) : (
          <StateView art="no-trends" size="sm" title="No comparisons yet">
            Begin a comparison to see how one of your posts would do with the trends you pick.
          </StateView>
        )}
      </section>
    </div>
  );
}
