import type { AlertSummary } from "@surge/shared/alerts";
import { pill } from "@surge/ui";
import { relativeTime } from "@/lib/format";

/** A post's alert at a glance: watching, fired (last 24 h), paused or ended, with its score. */
export function AlertPill({ alert }: { alert: AlertSummary }) {
  const score = alert.score === null ? "" : ` · ${alert.score}`;
  const [label, tone] =
    alert.status === "ended"
      ? ["Alert ended", "neutral" as const]
      : alert.status === "paused"
        ? ["Alert paused", "neutral" as const]
        : alert.firedAt
          ? [`Fired${score}`, "brand" as const]
          : [`Watching${score}`, "success" as const];
  const title = [
    alert.topKeyword && `Watching “${alert.topKeyword}”`,
    alert.lastCheckedAt && `checked ${relativeTime(alert.lastCheckedAt)}`,
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <span
      className={pill(tone, { live: alert.status === "active" && !alert.firedAt })}
      title={title || undefined}
    >
      {label}
      {title && <span className="sr-only">. {title}</span>}
    </span>
  );
}
