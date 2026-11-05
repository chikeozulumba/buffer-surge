import {
  EXPORT_DEFAULT_AHEAD_DAYS,
  EXPORT_DEFAULT_DAYS,
  EXPORT_MAX_DAYS,
  isoDay,
} from "@surge/shared/exports";
import type { ChannelSummary } from "@surge/shared/posts";
import { button, card, field, input } from "@surge/ui";
import { useId, useState } from "react";
import { DateField, dateToDay, dayToDate } from "@/components/DateField";
import { IconExports } from "@/components/icons";
import { PageHeader } from "@/components/ui";
import { serviceName } from "@/lib/format";

const DAY_MS = 86_400_000;

export function exportUrl(
  format: "csv" | "pdf",
  q: { from: string; to: string; channelId: string; status: string },
) {
  const qs = new URLSearchParams({ from: q.from, to: q.to });
  if (q.channelId) qs.set("channelId", q.channelId);
  if (q.status) qs.set("status", q.status);
  return `/api/exports/forecasts.${format}?${qs}`;
}

export function rangeError(from: string, to: string): string | undefined {
  if (!from || !to) return "Pick both dates.";
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (days < 1) return "The start date must be on or before the end date.";
  if (days > EXPORT_MAX_DAYS) return `Pick at most ${EXPORT_MAX_DAYS} days.`;
  return undefined;
}

function Select({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <label className={field} htmlFor={id}>
      {label}
      <select className={input()} id={id} onChange={(e) => onChange(e.target.value)} value={value}>
        {children}
      </select>
    </label>
  );
}

export function ExportsPage({ channels }: { channels: ChannelSummary[] }) {
  const [from, setFrom] = useState(
    isoDay(new Date(Date.now() - (EXPORT_DEFAULT_DAYS - 1) * DAY_MS)),
  );
  // Through the next two weeks, so scheduled posts are in by default.
  const [to, setTo] = useState(isoDay(new Date(Date.now() + EXPORT_DEFAULT_AHEAD_DAYS * DAY_MS)));
  const [channelId, setChannelId] = useState("");
  const [status, setStatus] = useState("");
  const error = rangeError(from, to);
  const q = { from, to, channelId, status };

  return (
    <>
      <PageHeader
        description="Your forecasts and how posts did against them, for a spreadsheet or to share."
        title="Exports"
      />
      <section className={card()}>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <DateField
            error={error}
            label="From"
            maxDate={dayToDate(to)}
            onChange={(d) => setFrom(dateToDay(d))}
            range={{ role: "start", start: dayToDate(from), end: dayToDate(to) }}
            value={dayToDate(from)}
          />
          <DateField
            label="To"
            minDate={dayToDate(from)}
            onChange={(d) => setTo(dateToDay(d))}
            range={{ role: "end", start: dayToDate(from), end: dayToDate(to) }}
            value={dayToDate(to)}
          />
          <Select label="Channel" onChange={setChannelId} value={channelId}>
            <option value="">All channels</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.displayName || c.name} ({serviceName(c.service)})
              </option>
            ))}
          </Select>
          <Select label="Posts" onChange={setStatus} value={status}>
            <option value="">All posts</option>
            <option value="sent">Sent</option>
            <option value="scheduled">Scheduled</option>
            <option value="draft">Drafts</option>
          </Select>
        </div>
        <p className="mt-4 text-ink-3 text-sm">
          Dates are in UTC and cover when each post went out, is due, or was written, so a range
          into the future includes scheduled posts. The CSV has one row per post with the full text;
          the PDF is a summary report.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          {error ? (
            <>
              <button className={button({ variant: "primary" })} disabled type="button">
                Download CSV
              </button>
              <button className={button()} disabled type="button">
                Download PDF
              </button>
            </>
          ) : (
            <>
              <a className={button({ variant: "primary" })} download href={exportUrl("csv", q)}>
                <IconExports size={16} />
                Download CSV
              </a>
              <a className={button()} download href={exportUrl("pdf", q)}>
                Download PDF
              </a>
            </>
          )}
        </div>
      </section>
    </>
  );
}
