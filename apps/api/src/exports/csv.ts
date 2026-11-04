import type { ExportRow } from "./rows.ts";

export const CSV_COLUMNS = [
  "post_id",
  "date",
  "channel",
  "service",
  "status",
  "due_at",
  "sent_at",
  "text",
  "link",
  "metric",
  "forecast_low_d7",
  "forecast_median_d7",
  "forecast_high_d7",
  "forecast_method",
  "model_version",
  "forecast_at",
  "actual_day",
  "actual",
  "result",
  "error_vs_median",
  "sensitive",
  "sensitive_reason",
  "best_slot",
  "topics",
] as const;

/**
 * One field: quoted when needed (RFC 4180), and defused when a spreadsheet
 * would read it as a formula (post text can start with = + - @).
 */
export function csvField(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

const iso = (d: Date | null) => d?.toISOString() ?? null;
const round = (n: number) => Math.round(n);

export function csvRow(r: ExportRow): string {
  const f = r.forecast;
  const res = r.result;
  const values = [
    r.postId,
    r.at.toISOString().slice(0, 10),
    r.channel,
    r.service,
    r.status,
    iso(r.dueAt),
    iso(r.sentAt),
    r.text,
    r.link,
    f?.metric,
    f && round(f.p10),
    f && round(f.p50),
    f && round(f.p90),
    f?.method,
    f?.modelVersion,
    f && iso(f.at),
    res?.day,
    res && round(res.actual),
    res?.verdict,
    res && Math.round(res.error * 1000) / 1000,
    f ? f.sensitive : null,
    f?.sensitiveReason,
    f && iso(f.bestSlot),
    f?.topics.join("; "),
  ];
  return values.map(csvField).join(",");
}

/** The whole file: BOM (so Excel reads UTF-8), header, rows, CRLF line ends. */
export function toCsv(rows: readonly ExportRow[]): string {
  return `﻿${[CSV_COLUMNS.join(","), ...rows.map(csvRow)].join("\r\n")}\r\n`;
}
