import type { PostSummary } from "@surge/shared/posts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const dateFmt = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const dateYearFmt = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });

/** "3 min ago", "in 2 hours", "yesterday". */
export function relativeTime(iso: string, now = Date.now()): string {
  const diff = Date.parse(iso) - now;
  const abs = Math.abs(diff);
  if (abs < MINUTE) return "just now";
  if (abs < HOUR) return rtf.format(Math.round(diff / MINUTE), "minute");
  if (abs < DAY) return rtf.format(Math.round(diff / HOUR), "hour");
  return rtf.format(Math.round(diff / DAY), "day");
}

/** "Today 14:30", "Tomorrow 09:00", "5 Nov, 09:00", "5 Nov 2025". */
export function postTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      DAY,
  );
  if (days === 0) return `Today ${timeFmt.format(d)}`;
  if (days === 1) return `Tomorrow ${timeFmt.format(d)}`;
  if (days === -1) return `Yesterday ${timeFmt.format(d)}`;
  if (d.getFullYear() !== now.getFullYear()) return dateYearFmt.format(d);
  return `${dateFmt.format(d)}, ${timeFmt.format(d)}`;
}

export const fullTime = (iso: string) => fullFmt.format(new Date(iso));

/** What the time column says for a post, by status. */
export function postWhen(p: Pick<PostSummary, "statusGroup" | "sentAt" | "dueAt" | "createdAt">) {
  if (p.statusGroup === "sent" && p.sentAt) return { label: "Sent", at: p.sentAt };
  if (p.dueAt) return { label: p.statusGroup === "error" ? "Was due" : "Due", at: p.dueAt };
  return { label: "Created", at: p.createdAt };
}

const SERVICE_NAMES: Record<string, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  twitter: "X",
  threads: "Threads",
  bluesky: "Bluesky",
  mastodon: "Mastodon",
  tiktok: "TikTok",
  youtube: "YouTube",
  pinterest: "Pinterest",
  googlebusiness: "Google Business",
  startPage: "Start Page",
};

export const serviceName = (service: string) =>
  SERVICE_NAMES[service] ?? service.charAt(0).toUpperCase() + service.slice(1);

const compactFmt = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** 940, 1.2K, 34K. */
export const compact = (n: number) => compactFmt.format(Math.round(n));

/** +12%, −8%. */
export function signedPercent(ratio: number): string {
  const pct = Math.round(ratio * 100);
  if (pct === 0) return "±0%";
  return `${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`;
}

const METRIC_NAMES: Record<string, string> = {
  impressions: "impressions",
  views: "views",
  reach: "people reached",
};
export const metricName = (metric: string) => METRIC_NAMES[metric] ?? metric;
