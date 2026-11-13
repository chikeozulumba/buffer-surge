import { TREND_TTL_MS, type TrendSummary, trendSourceUnit } from "@surge/shared/trends";
import { button } from "@surge/ui";
import { useState } from "react";
import { cn } from "@/lib/utils";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** "1h 54m", "23m", "0:42". */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.ceil(s / 60)}m`;
  return `0:${String(s).padStart(2, "0")}`;
}

function spoken(ms: number): string {
  const m = Math.max(0, Math.round(ms / MIN));
  if (m < 1) return "less than a minute";
  const h = Math.floor(m / 60);
  const rest = m % 60;
  const parts = [
    h && `${h} hour${h === 1 ? "" : "s"}`,
    rest && `${rest} minute${rest === 1 ? "" : "s"}`,
  ];
  return parts.filter(Boolean).join(" ");
}

/**
 * The expiry clock: a ring that empties as the trend's window runs out
 * (a full ring is the whole two hours), with the time left beside it.
 */
export function ExpiryClock({ expiresAt, now }: { expiresAt: string; now: number }) {
  const left = Date.parse(expiresAt) - now;
  const fraction = Math.min(1, Math.max(0, left / TREND_TTL_MS));
  const soon = left < 15 * MIN;
  const r = 9;
  const circumference = 2 * Math.PI * r;
  return (
    <span
      aria-label={`Expires in ${spoken(left)}`}
      className={cn(
        "inline-flex items-center gap-2 whitespace-nowrap font-semibold text-sm tabular-nums",
        soon ? "text-warn" : "text-ink-2",
      )}
      role="timer"
    >
      <svg aria-hidden className="size-[22px] -rotate-90" viewBox="0 0 22 22">
        <circle className="stroke-line" cx="11" cy="11" fill="none" r={r} strokeWidth="3" />
        <circle
          className={cn(soon ? "stroke-warn" : "stroke-accent", "transition-[stroke-dashoffset]")}
          cx="11"
          cy="11"
          fill="none"
          r={r}
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
          strokeLinecap="round"
          strokeWidth="3"
        />
      </svg>
      {countdown(left)} left
    </span>
  );
}

const trafficFmt = new Intl.NumberFormat(undefined, { notation: "compact" });

function trendingFor(startedAt: string, now: number) {
  const ms = now - Date.parse(startedAt);
  if (ms < HOUR) return `trending for ${Math.max(1, Math.round(ms / MIN))} min`;
  const h = Math.round(ms / HOUR);
  return `trending for ${h} hour${h === 1 ? "" : "s"}`;
}

/** Theme-aware tints for picture placeholders (each pair keeps AA text contrast). */
const PLACEHOLDER_TONES = [
  "bg-highlight text-primary",
  "bg-accent/15 text-success",
  "bg-warn/10 text-warn",
  "bg-fill text-neutral",
] as const;

/** A stable tone per term, so a trend keeps its colour across refreshes. */
function placeholderTone(term: string) {
  let h = 0;
  for (const ch of term) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return PLACEHOLDER_TONES[h % PLACEHOLDER_TONES.length];
}

/** The trend's picture, or a tinted tile with its first letter when there's none (or it fails to load). */
export function TrendPicture({ term, picture }: { term: string; picture: string | null }) {
  const [failed, setFailed] = useState(false);
  if (picture && !failed) {
    return (
      <img
        alt=""
        className="size-12 flex-none rounded-tile border border-line bg-canvas object-cover"
        height={48}
        loading="lazy"
        onError={() => setFailed(true)}
        referrerPolicy="no-referrer"
        src={picture}
        width={48}
      />
    );
  }
  const letter = [...term.replace(/^[#@\s]+/, "")][0]?.toLocaleUpperCase() ?? "#";
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-12 flex-none select-none place-items-center rounded-tile font-display font-semibold text-xl leading-none",
        placeholderTone(term),
      )}
    >
      {letter}
    </span>
  );
}

export function TrendRow({
  trend,
  rank,
  now,
  picked,
  onToggle,
  pickDisabled = false,
}: {
  trend: TrendSummary;
  rank: number;
  now: number;
  /** Compare: whether this trend is picked, and how to pick it (no button without it). */
  picked?: boolean;
  onToggle?: () => void;
  pickDisabled?: boolean;
}) {
  const story = trend.news[0];
  const meta = [
    trend.approxTraffic !== null &&
      `${trafficFmt.format(trend.approxTraffic)}+ ${trendSourceUnit(trend.source)}`,
    trendingFor(trend.startedAt, now),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="grid grid-cols-[28px_auto_minmax(0,1fr)_auto_auto] items-center gap-x-3.5 border-line border-b px-6 py-4 last:border-b-0 max-[640px]:grid-cols-[auto_minmax(0,1fr)_auto] max-[640px]:px-4">
      <span className="text-right font-semibold text-ink-3 text-sm tabular-nums max-[640px]:hidden">
        {rank}
      </span>
      <TrendPicture picture={trend.picture} term={trend.term} />
      <div className="min-w-0">
        <h3 className="truncate font-semibold text-base text-ink">{trend.term}</h3>
        <p className="truncate text-ink-3 text-sm">{meta}</p>
        {story && (
          <a
            className="mt-0.5 block truncate text-sm"
            href={story.url}
            rel="noreferrer"
            target="_blank"
          >
            {story.source ? `${story.source}: ` : ""}
            {story.title}
          </a>
        )}
        <div className="mt-2 hidden max-[640px]:block">
          <ExpiryClock expiresAt={trend.expiresAt} now={now} />
        </div>
      </div>
      <div className="max-[640px]:hidden">
        <ExpiryClock expiresAt={trend.expiresAt} now={now} />
      </div>
      {onToggle ? (
        <button
          aria-label={`${picked ? "Remove" : "Add"} “${trend.term}” ${picked ? "from" : "to"} Compare`}
          aria-pressed={picked}
          className={cn(
            button({ size: "sm", variant: picked ? "primary" : "secondary" }),
            "min-w-[96px]",
          )}
          disabled={pickDisabled && !picked}
          onClick={onToggle}
          type="button"
        >
          {picked ? "Added" : "Compare"}
        </button>
      ) : (
        <span />
      )}
    </li>
  );
}
