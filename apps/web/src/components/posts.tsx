import type { ChannelSummary, PostSummary } from "@surge/shared/posts";
import { pill, type Tone } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { compact, metricName, postTime, postWhen, serviceName } from "@/lib/format";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";
import { MediaStack } from "./MediaStack";
import { ServiceIcon } from "./ServiceIcon";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  needs_approval: { label: "Needs approval", tone: "warn" },
  scheduled: { label: "Scheduled", tone: "brand" },
  sending: { label: "Sending", tone: "brand" },
  sent: { label: "Sent", tone: "success" },
  error: { label: "Failed", tone: "danger" },
  // A multi-channel post whose channels differ (e.g. one failed).
  mixed: { label: "Mixed", tone: "neutral" },
};

export function StatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status.replaceAll("_", " "), tone: "neutral" as const };
  return <span className={pill(s.tone, { live: status === "sending" })}>{s.label}</span>;
}

export function ChannelAvatar({
  channel,
  size = 36,
  badge = false,
}: {
  channel: Pick<ChannelSummary, "avatar" | "name" | "service">;
  size?: 28 | 36 | 44;
  /** The platform's icon, tucked on the avatar's corner. */
  badge?: boolean;
}) {
  const box = size === 28 ? "size-7" : size === 44 ? "size-11" : "size-9";
  const face = channel.avatar ? (
    <img
      alt=""
      className={cn(box, "flex-none rounded-full bg-canvas object-cover")}
      height={size}
      loading="lazy"
      src={channel.avatar}
      width={size}
    />
  ) : (
    <span
      aria-hidden
      className={cn(
        box,
        // On a selected row (filled with the same tint) the initial sits on paper.
        "grid flex-none place-items-center rounded-full bg-highlight font-bold text-primary text-xs group-has-[a[aria-current=true]]:bg-paper",
      )}
    >
      {(channel.name || channel.service).slice(0, 1).toUpperCase()}
    </span>
  );
  if (!badge) return face;
  return (
    <span className="relative inline-flex flex-none">
      {face}
      <span
        className="absolute -right-1 -bottom-1 grid size-[18px] place-items-center rounded-full bg-paper text-ink-2 shadow-[0_0_0_1.5px_var(--color-paper)]"
        title={serviceName(channel.service)}
      >
        <ServiceIcon service={channel.service} size={11} />
      </span>
    </span>
  );
}

/**
 * Buffer stores one post per channel, so a post sent to several channels
 * arrives as several posts: same text, same time. Group those into one row.
 */
export function groupPosts(posts: readonly PostSummary[]): PostSummary[][] {
  const groups = new Map<string, PostSummary[]>();
  for (const p of posts) {
    const at = p.sentAt ?? p.dueAt;
    // Without a time (drafts), only identical drafts created in the same minute group.
    const minute = Math.floor(Date.parse(at ?? p.createdAt) / 60_000);
    const key = `${p.text.trim()}\u0000${minute}`;
    const g = groups.get(key);
    if (g && !g.some((x) => x.channel.id === p.channel.id)) g.push(p);
    else if (!g) groups.set(key, [p]);
    else groups.set(`${key}\u0000${p.id}`, [p]);
  }
  return [...groups.values()];
}

/** A group's forecast: summed across channels when they report the same metric. */
export function groupForecast(group: readonly PostSummary[]): PostSummary["forecast"] {
  const fs = group.flatMap((p) => (p.forecast ? [p.forecast] : []));
  const first = fs[0];
  if (!first) return null;
  if (fs.length === 1 || fs.some((f) => f.metric !== first.metric)) return first;
  const sum = (k: "p10" | "p50" | "p90") => fs.reduce((t, f) => t + f[k], 0);
  return { p10: sum("p10"), p50: sum("p50"), p90: sum("p90"), metric: first.metric };
}

const channelLabel = (c: ChannelSummary) => c.displayName || c.name;

/** A shared log scale for the list's range bars, so rows compare at a glance. */
export type RangeScale = { lo: number; hi: number };

export function rangeScale(
  items: readonly { forecast: PostSummary["forecast"] }[],
): RangeScale | null {
  const fs = items.flatMap((p) => (p.forecast ? [p.forecast] : []));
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

function ForecastCell({
  group,
  scale,
}: {
  group: readonly PostSummary[];
  scale: RangeScale | null;
}) {
  const forecast = groupForecast(group);
  const post = group[0];
  if (forecast && scale) {
    return (
      <>
        <RangeBar forecast={forecast} scale={scale} />
        {group.length > 1 && (
          <p className="mt-1 text-ink-3 text-xs">across {group.length} channels</p>
        )}
      </>
    );
  }
  const live = post?.statusGroup === "draft" || post?.statusGroup === "scheduled";
  return <p className="text-ink-3 text-xs">{live ? "Forecasting…" : "No forecast"}</p>;
}

/** Overlapping avatars for a multi-channel post (platforms are named in the meta line). */
function AvatarStack({ group }: { group: readonly PostSummary[] }) {
  const shown = group.slice(0, 3);
  return (
    <span className="flex min-w-9 flex-none flex-col items-start pt-1">
      <span className="flex">
        {shown.map((p, i) => (
          <span
            className={cn("rounded-full shadow-[0_0_0_2px_var(--color-paper)]", i > 0 && "-ml-2.5")}
            key={p.id}
          >
            <ChannelAvatar channel={p.channel} size={28} />
          </span>
        ))}
      </span>
      {group.length > 3 && <span className="mt-1 text-ink-3 text-xs">+{group.length - 3}</span>}
    </span>
  );
}

/** Each channel with its platform icon: "[ig] ada.studio  [in] Ada Studio". */
function ChannelList({ group }: { group: readonly PostSummary[] }) {
  const shown = group.slice(0, 3);
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5">
      {shown.map((p) => (
        <span className="inline-flex min-w-0 items-center gap-1 text-ink-2" key={p.id}>
          <span className="text-ink-3" title={serviceName(p.service)}>
            <ServiceIcon service={p.service} size={12} />
          </span>
          <span className="truncate">{channelLabel(p.channel)}</span>
        </span>
      ))}
      {group.length > 3 && <span className="text-ink-3">+{group.length - 3} more</span>}
    </span>
  );
}

/**
 * One post in the list: a single post, or the same post on several channels.
 * On wide screens the row selects it for the summary panel; on narrow ones it
 * opens the post's page. Selection and hover are fills, not borders.
 */
export function PostRow({
  group,
  selectedId,
  scale = null,
}: {
  group: readonly PostSummary[];
  selectedId?: string | undefined;
  scale?: RangeScale | null;
}) {
  const selectedPost = group.find((p) => p.id === selectedId);
  const post = selectedPost ?? group[0];
  if (!post) return null;
  const multi = group.length > 1;
  const when = postWhen(post);
  const sameStatus = group.every((p) => p.status === post.status);
  const status = sameStatus ? <StatusPill status={post.status} /> : <StatusPill status="mixed" />;
  return (
    // The fill (hover, selected) is on the item, so the media below the link shares it.
    <li
      className={cn(
        "group rounded-tile transition-colors has-[a:hover]:bg-fill/70",
        selectedPost && "bg-highlight has-[a:hover]:bg-highlight",
      )}
    >
      <PostLink
        className="grid grid-cols-[auto_minmax(0,1fr)_150px_150px] items-start gap-x-4 rounded-tile px-4 py-3.5 text-ink no-underline hover:no-underline max-[760px]:grid-cols-[auto_minmax(0,1fr)_auto] max-[640px]:grid-cols-[auto_minmax(0,1fr)]"
        id={post.id}
        selected={!!selectedPost}
      >
        {multi ? <AvatarStack group={group} /> : <ChannelAvatar badge channel={post.channel} />}
        <div className="min-w-0">
          <p className="line-clamp-2 whitespace-pre-line break-words text-base">
            {post.text.trim() || <span className="text-ink-3">No text</span>}
          </p>
          <p className="mt-1 flex min-w-0 gap-3 text-sm">
            {multi ? (
              <ChannelList group={group} />
            ) : (
              <span className="truncate text-ink-2">{channelLabel(post.channel)}</span>
            )}
          </p>
          {/* Narrow: the forecast moves under the text. */}
          <div className="mt-2.5 hidden max-w-[220px] max-[760px]:block">
            <ForecastCell group={group} scale={scale} />
          </div>
          {/* Phones: status and time too. */}
          <div className="mt-2 hidden items-center gap-2 text-ink-2 text-sm max-[640px]:flex">
            {status}
            <span>
              {when.label} {postTime(when.at)}
            </span>
          </div>
        </div>
        <div className="pt-0.5 max-[760px]:hidden">
          <ForecastCell group={group} scale={scale} />
        </div>
        <div className="flex flex-col items-end gap-1.5 max-[640px]:hidden">
          {status}
          <span className="whitespace-nowrap text-ink-2 text-sm tabular-nums">
            {when.label} {postTime(when.at)}
          </span>
        </div>
      </PostLink>
      {/* Outside the link: the stack is its own button. Lined up with the text column. */}
      {post.media.length > 0 && (
        <div className="-mt-1.5 pr-4 pb-3.5 pl-[68px]">
          <MediaStack media={post.media} total={post.assetCount} />
        </div>
      )}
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
