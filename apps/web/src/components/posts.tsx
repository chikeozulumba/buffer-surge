import type { ChannelSummary, PostSummary } from "@surge/shared/posts";
import { pill, type Tone } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { compact, metricName, postTime, postWhen, serviceName } from "@/lib/format";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  needs_approval: { label: "Needs approval", tone: "warn" },
  scheduled: { label: "Scheduled", tone: "brand" },
  sending: { label: "Sending", tone: "brand" },
  sent: { label: "Sent", tone: "success" },
  error: { label: "Failed", tone: "danger" },
};

export function StatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status.replaceAll("_", " "), tone: "neutral" as const };
  return <span className={pill(s.tone, { live: status === "sending" })}>{s.label}</span>;
}

export function ChannelAvatar({
  channel,
  size = 36,
}: {
  channel: Pick<ChannelSummary, "avatar" | "name" | "service">;
  size?: 28 | 36 | 44;
}) {
  const box = size === 28 ? "size-7" : size === 44 ? "size-11" : "size-9";
  if (channel.avatar) {
    return (
      <img
        alt=""
        className={cn(box, "flex-none rounded-full border border-line bg-canvas object-cover")}
        height={size}
        loading="lazy"
        src={channel.avatar}
        width={size}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        box,
        // On a selected row (filled with the same tint) the initial sits on paper.
        "grid flex-none place-items-center rounded-full bg-highlight font-bold text-primary text-xs group-aria-[current=true]:bg-paper",
      )}
    >
      {(channel.name || channel.service).slice(0, 1).toUpperCase()}
    </span>
  );
}

const channelLabel = (c: ChannelSummary) => c.displayName || c.name;

function mediaLabel(n: number) {
  if (!n) return null;
  return n === 1 ? "1 attachment" : `${n} attachments`;
}

/** A shared log scale for the list's range bars, so rows compare at a glance. */
export type RangeScale = { lo: number; hi: number };

export function rangeScale(posts: readonly PostSummary[]): RangeScale | null {
  const fs = posts.flatMap((p) => (p.forecast ? [p.forecast] : []));
  if (!fs.length) return null;
  return { lo: Math.min(...fs.map((f) => f.p10)), hi: Math.max(...fs.map((f) => f.p90)) };
}

/** Where a value sits on the scale, 0–1 (log, since reach varies by orders of magnitude). */
export function scalePosition(value: number, { lo, hi }: RangeScale): number {
  const l = Math.log10(lo + 1);
  const h = Math.log10(hi + 1);
  if (h - l < 1e-9) return 0.5;
  return Math.min(1, Math.max(0, (Math.log10(value + 1) - l) / (h - l)));
}

/** The post's day-7 forecast: the median, and its likely range as a bar on the list's scale. */
export function RangeBar({
  forecast,
  scale,
}: {
  forecast: NonNullable<PostSummary["forecast"]>;
  scale: RangeScale;
}) {
  const a = scalePosition(forecast.p10, scale) * 100;
  const b = scalePosition(forecast.p90, scale) * 100;
  const m = scalePosition(forecast.p50, scale) * 100;
  return (
    <div
      aria-label={`Forecast: about ${compact(forecast.p50)} ${metricName(forecast.metric)} in 7 days, likely ${compact(forecast.p10)} to ${compact(forecast.p90)}`}
      role="img"
    >
      <p className="flex items-baseline gap-1.5 text-ink-3 text-xs">
        <span className="font-bold text-base text-pitch tabular-nums">{compact(forecast.p50)}</span>
        {metricName(forecast.metric)}
      </p>
      <div className="relative mt-1.5 h-1.5 rounded-full bg-fill">
        <span
          className="absolute inset-y-0 rounded-full bg-chart-forecast/35"
          style={{ left: `${a}%`, width: `${Math.max(b - a, 2)}%` }}
        />
        <span
          className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-forecast ring-2 ring-paper"
          style={{ left: `${m}%` }}
        />
      </div>
    </div>
  );
}

function ForecastCell({ post, scale }: { post: PostSummary; scale: RangeScale | null }) {
  if (post.forecast && scale) return <RangeBar forecast={post.forecast} scale={scale} />;
  const live = post.statusGroup === "draft" || post.statusGroup === "scheduled";
  return <p className="text-ink-3 text-xs">{live ? "Forecasting…" : "No forecast"}</p>;
}

/**
 * One post in the list. On wide screens the row selects the post for the
 * summary panel; on narrow ones it opens the post's page. Selection and hover
 * are fills, not borders.
 */
export function PostRow({
  post,
  selected = false,
  scale = null,
}: {
  post: PostSummary;
  selected?: boolean;
  scale?: RangeScale | null;
}) {
  const when = postWhen(post);
  const media = mediaLabel(post.assetCount);
  return (
    <li>
      <PostLink
        className={cn(
          "group grid grid-cols-[auto_minmax(0,1fr)_150px_150px] items-start gap-x-4 rounded-tile px-4 py-3.5 text-ink no-underline transition-colors hover:bg-fill/70 hover:no-underline max-[760px]:grid-cols-[auto_minmax(0,1fr)_auto] max-[640px]:grid-cols-[auto_minmax(0,1fr)]",
          selected && "bg-highlight hover:bg-highlight",
        )}
        id={post.id}
        selected={selected}
      >
        <ChannelAvatar channel={post.channel} />
        <div className="min-w-0">
          <p className="line-clamp-2 whitespace-pre-line break-words text-base">
            {post.text.trim() || <span className="text-ink-3">No text</span>}
          </p>
          <p className="mt-1 flex min-w-0 gap-3 text-sm">
            <span className="truncate text-ink-2">{channelLabel(post.channel)}</span>
            <span className="flex-none text-ink-3">{serviceName(post.service)}</span>
            {media && <span className="flex-none text-ink-3">{media}</span>}
          </p>
          {/* Narrow: the forecast moves under the text. */}
          <div className="mt-2.5 hidden max-w-[220px] max-[760px]:block">
            <ForecastCell post={post} scale={scale} />
          </div>
          {/* Phones: status and time too. */}
          <div className="mt-2 hidden items-center gap-2 text-ink-2 text-sm max-[640px]:flex">
            <StatusPill status={post.status} />
            <span>
              {when.label} {postTime(when.at)}
            </span>
          </div>
        </div>
        <div className="pt-0.5 max-[760px]:hidden">
          <ForecastCell post={post} scale={scale} />
        </div>
        <div className="flex flex-col items-end gap-1.5 max-[640px]:hidden">
          <StatusPill status={post.status} />
          <span className="whitespace-nowrap text-ink-2 text-sm tabular-nums">
            {when.label} {postTime(when.at)}
          </span>
        </div>
        {post.thumbnail && (
          <img
            alt=""
            className="col-start-2 mt-3 size-16 rounded-tile object-cover max-[640px]:size-14"
            height={64}
            loading="lazy"
            src={post.thumbnail}
            width={64}
          />
        )}
      </PostLink>
    </li>
  );
}

/**
 * Wide screens: select the post for the summary panel (?post=…, same page).
 * Narrow screens, where there's no panel: open the post's page.
 */
function PostLink({
  id,
  selected,
  className,
  children,
}: {
  id: string;
  selected: boolean;
  className: string;
  children: ReactNode;
}) {
  const wide = useMediaQuery("(min-width: 1024px)");
  if (!wide) {
    return (
      <Link className={className} params={{ id }} to="/posts/$id">
        {children}
      </Link>
    );
  }
  return (
    <Link
      aria-current={selected ? "true" : undefined}
      className={className}
      replace
      resetScroll={false}
      search={(prev: Record<string, unknown>) => ({ ...prev, post: id })}
      to="/posts"
    >
      {children}
    </Link>
  );
}
