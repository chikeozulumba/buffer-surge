import type { ChannelSummary, PostSummary } from "@surge/shared/posts";
import { pill, type Tone } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { compact, metricName, postTime, postWhen, serviceName } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AlertPill } from "./alerts/AlertPill";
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
  // The least specific basis among them is the group's.
  const method = fs.some((f) => f.method === "service-prior")
    ? "service-prior"
    : fs.some((f) => f.method === "channel-baseline")
      ? "channel-baseline"
      : first.method;
  return {
    p10: sum("p10"),
    p50: sum("p50"),
    p90: sum("p90"),
    metric: first.metric,
    ...(method ? { method } : {}),
  };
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

/** The likely range as a band on a shared scale, the median as a dot. */
function RangeTrack({
  forecast,
  scale,
  className,
}: {
  forecast: NonNullable<PostSummary["forecast"]>;
  scale: RangeScale | null;
  className?: string;
}) {
  // On its own (no shared scale), the band spans the track and the dot shows the skew.
  const s = scale ?? { lo: forecast.p10, hi: forecast.p90 };
  const at = (v: number) => scalePosition(v, s) * 100;
  const a = at(forecast.p10);
  const b = at(forecast.p90);
  return (
    <div className={cn("relative h-1.5 rounded-full bg-fill", className)}>
      <span
        className="absolute inset-y-0 rounded-full bg-chart-forecast/35"
        style={{ left: `${a}%`, width: `${Math.max(b - a, 2)}%` }}
      />
      <span
        className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-forecast ring-2 ring-paper"
        style={{ left: `${at(forecast.p50)}%` }}
      />
    </div>
  );
}

/** The post's day-7 forecast: the median, and its likely range as a bar on the list's scale. */
export function RangeBar({
  forecast,
  scale,
}: {
  forecast: NonNullable<PostSummary["forecast"]>;
  scale: RangeScale;
}) {
  return (
    <div
      aria-label={`Forecast: about ${compact(forecast.p50)} ${metricName(forecast.metric)} in 7 days, likely ${compact(forecast.p10)} to ${compact(forecast.p90)}`}
      role="img"
    >
      <p className="flex items-baseline gap-1.5 text-ink-3 text-xs">
        <span className="font-bold text-base text-pitch tabular-nums">{compact(forecast.p50)}</span>
        {metricName(forecast.metric)}
      </p>
      <RangeTrack className="mt-1.5" forecast={forecast} scale={scale} />
    </div>
  );
}

/**
 * The post's 7-day forecast on a card: the most likely total, big, over the
 * most it's likely to reach, small ("900 / 1.4k"), with the range as a bar on
 * the grid's shared scale.
 */
/** What a forecast rests on, in a few words; typical estimates say so plainly. */
export const FORECAST_BASIS: Record<string, string> = {
  "service-prior": "Typical estimate, not yet from this channel's results",
  "channel-baseline": "From this channel's results, adjusted for this post",
  lightgbm: "From the forecasting model",
};

export function ForecastFigure({
  forecast,
  scale,
}: {
  forecast: NonNullable<PostSummary["forecast"]>;
  scale: RangeScale | null;
}) {
  return (
    <div
      aria-label={`Forecast: about ${compact(forecast.p50)} ${metricName(forecast.metric)} in 7 days, up to ${compact(forecast.p90)}`}
      role="img"
    >
      <p className="flex items-baseline font-display text-pitch tabular-nums leading-none">
        <span className="font-bold text-[28px] tracking-tight">{compact(forecast.p50)}</span>
        <span className="ml-1 font-semibold text-base text-ink-3">/{compact(forecast.p90)}</span>
      </p>
      <p className="mt-1.5 text-ink-3 text-xs">
        {metricName(forecast.metric)} in 7 days, most likely / up to
      </p>
      <RangeTrack className="mt-2.5" forecast={forecast} scale={scale} />
      {forecast.method && (
        <p
          className={cn(
            "mt-2 text-xs",
            forecast.method === "service-prior" ? "font-semibold text-warn" : "text-ink-3",
          )}
        >
          {FORECAST_BASIS[forecast.method]}
        </p>
      )}
    </div>
  );
}

function CardForecast({
  group,
  scale,
}: {
  group: readonly PostSummary[];
  scale: RangeScale | null;
}) {
  const forecast = groupForecast(group);
  const post = group[0];
  if (forecast) {
    return (
      <>
        <ForecastFigure forecast={forecast} scale={scale} />
        {group.length > 1 && (
          <p className="mt-1.5 text-ink-3 text-xs">across {group.length} channels</p>
        )}
      </>
    );
  }
  const live = post?.statusGroup === "draft" || post?.statusGroup === "scheduled";
  return <p className="text-ink-3 text-sm">{live ? "Forecasting…" : "No forecast"}</p>;
}

/** Overlapping avatars for a multi-channel post. */
function AvatarStack({ group }: { group: readonly PostSummary[] }) {
  const shown = group.slice(0, 3);
  return (
    <span className="flex flex-none">
      {shown.map((p, i) => (
        <span
          className={cn("rounded-full shadow-[0_0_0_2px_var(--color-paper)]", i > 0 && "-ml-2.5")}
          key={p.id}
        >
          <ChannelAvatar channel={p.channel} size={28} />
        </span>
      ))}
    </span>
  );
}

/** Each channel with its platform icon: "[ig] ada.studio  [in] Ada Studio". */
function ChannelList({ group }: { group: readonly PostSummary[] }) {
  const shown = group.slice(0, 2);
  return (
    <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5">
      {shown.map((p) => (
        <span className="inline-flex min-w-0 items-center gap-1" key={p.id}>
          <span className="text-ink-3" title={serviceName(p.service)}>
            <ServiceIcon service={p.service} size={12} />
          </span>
          <span className="truncate">{channelLabel(p.channel)}</span>
        </span>
      ))}
      {group.length > 2 && <span className="text-ink-3">+{group.length - 2} more</span>}
    </span>
  );
}

/**
 * One post in the grid: a single post, or the same post on several channels.
 * The whole card opens the post's summary (?post=…); the media stack sits
 * above the card's link so it stays its own button. Hover is a fill, not a border.
 */
export function PostCard({
  group,
  scale = null,
}: {
  group: readonly PostSummary[];
  scale?: RangeScale | null;
}) {
  const post = group[0];
  if (!post) return null;
  const multi = group.length > 1;
  const when = postWhen(post);
  const sameStatus = group.every((p) => p.status === post.status);
  const withAlert = group.find((p) => p.alert);
  return (
    <li className="group relative flex flex-col gap-3 rounded-card border border-line bg-paper p-4 transition-colors has-[a:hover]:bg-fill/60 has-[a:focus-visible]:shadow-[var(--shadow-focus)]">
      <div className="flex items-center gap-3">
        {multi ? <AvatarStack group={group} /> : <ChannelAvatar badge channel={post.channel} />}
        <div className="min-w-0 flex-1 text-sm">
          <p className="truncate font-semibold">
            {multi ? <ChannelList group={group} /> : channelLabel(post.channel)}
          </p>
          <p className="truncate text-ink-3 text-xs tabular-nums">
            {when.label} {postTime(when.at)}
          </p>
        </div>
        {withAlert?.alert && <AlertPill alert={withAlert.alert} />}
        <StatusPill status={sameStatus ? post.status : "mixed"} />
      </div>
      <Link
        className="line-clamp-3 whitespace-pre-line break-words text-ink text-sm no-underline outline-none after:absolute after:inset-0 after:rounded-card hover:no-underline"
        replace={false}
        resetScroll={false}
        search={(prev: Record<string, unknown>) => ({ ...prev, post: post.id })}
        to="/posts"
      >
        {post.text.trim() || <span className="text-ink-3">No text</span>}
      </Link>
      {post.media.length > 0 && (
        <div className="relative z-10 self-start">
          <MediaStack media={post.media} total={post.assetCount} />
        </div>
      )}
      <div className="mt-auto pt-1">
        <CardForecast group={group} scale={scale} />
      </div>
    </li>
  );
}
