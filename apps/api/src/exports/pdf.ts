import { isoDay } from "@surge/shared";
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "pdf-lib";
import type { ExportRow } from "./rows.ts";
import { summarize } from "./rows.ts";

// A4 landscape, in points.
const W = 842;
const H = 595;
const M = 40;

const INK = rgb(0.06, 0.09, 0.16);
const INK_2 = rgb(0.24, 0.28, 0.35);
const INK_3 = rgb(0.36, 0.41, 0.47);
const LINE = rgb(0.89, 0.91, 0.91);
const VIOLET = rgb(0.486, 0.302, 0.875);

// WinAnsi characters above Latin-1 that the standard fonts can draw.
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

/**
 * The standard PDF fonts only cover WinAnsi (Latin). Anything else (emoji,
 * other scripts) is dropped from the PDF; the CSV keeps the full text.
 */
export function pdfSafe(text: string): string {
  let out = "";
  for (const ch of text.replace(/\s+/g, " ")) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x20 && code < 0x7f) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.has(ch)) {
      out += ch;
    }
  }
  return out.replace(/ {2,}/g, " ").trim();
}

function fitText(text: string, font: PDFFont, size: number, width: number): string {
  const s = pdfSafe(text);
  if (font.widthOfTextAtSize(s, size) <= width) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (font.widthOfTextAtSize(`${s.slice(0, mid)}…`, size) <= width) lo = mid;
    else hi = mid - 1;
  }
  return `${s.slice(0, lo).trimEnd()}…`;
}

export function compact(n: number): string {
  const v = Math.round(n);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}k`;
  if (v >= 1000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(v);
}

const pct = (r: number) => `${r > 0 ? "+" : r < 0 ? "-" : ""}${Math.abs(Math.round(r * 100))}%`;

const RESULT = { below: "Below range", within: "In range", above: "Above range" } as const;
const METHOD = {
  lightgbm: "Model",
  "channel-baseline": "Channel history",
  "service-prior": "First estimate",
} as Record<string, string>;

const COLUMNS = [
  { title: "Date", width: 62 },
  { title: "Channel", width: 104 },
  { title: "Post", width: 236 },
  { title: "Status", width: 58 },
  { title: "Forecast, day 7", width: 120 },
  { title: "Actual", width: 82 },
  { title: "Result", width: 100 },
] as const;

function cells(r: ExportRow): string[] {
  const f = r.forecast;
  const res = r.result;
  return [
    isoDay(r.at),
    r.channel,
    `${r.forecast?.sensitive ? "[!] " : ""}${r.text || "(no text)"}`,
    r.status,
    f ? `${compact(f.p50)} (${compact(f.p10)}–${compact(f.p90)})` : "—",
    res ? `${compact(res.actual)} by day ${res.day}` : "—",
    res ? `${RESULT[res.verdict]} ${pct(res.error)}` : f ? (METHOD[f.method] ?? f.method) : "—",
  ];
}

export async function toPdf(
  rows: readonly ExportRow[],
  meta: { from: Date; until: Date; owner: string; generatedAt: Date; truncated: boolean },
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle("Forecast report");
  doc.setProducer("forecast");
  doc.setCreationDate(meta.generatedAt);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const to = new Date(meta.until.getTime() - 86_400_000);
  const range = `${isoDay(meta.from)} to ${isoDay(to)}`;
  const pages: PDFPage[] = [];
  let page = doc.addPage([W, H]);
  pages.push(page);

  // Title and summary.
  page.drawText("Forecast report", { x: M, y: H - M - 18, size: 20, font: bold, color: INK });
  page.drawText(pdfSafe(`${meta.owner} · ${range} (UTC)`), {
    x: M,
    y: H - M - 38,
    size: 10,
    font,
    color: INK_2,
  });

  const s = summarize(rows);
  const stats: [string, string][] = [
    ["Posts", String(s.posts)],
    ["Forecast", String(s.withForecast)],
    ["Sent with results", String(s.withResults)],
    ["Results inside the likely range", s.insideRange === null ? "—" : pct(s.insideRange).slice(1)],
    ["Median error vs forecast", s.medianError === null ? "—" : pct(s.medianError).slice(1)],
    ["Flagged sensitive", String(s.sensitive)],
  ];
  let x = M;
  const statY = H - M - 86;
  for (const [label, value] of stats) {
    page.drawText(value, { x, y: statY, size: 18, font: bold, color: INK });
    page.drawText(label, { x, y: statY - 14, size: 8, font, color: INK_3 });
    x += (W - 2 * M) / stats.length;
  }
  let y = statY - 44;
  if (meta.truncated) {
    page.drawText(`Only the first ${rows.length} posts in this range are included.`, {
      x: M,
      y,
      size: 9,
      font,
      color: INK_2,
    });
    y -= 18;
  }

  const header = (p: PDFPage, top: number) => {
    let cx = M;
    for (const c of COLUMNS) {
      p.drawText(c.title, { x: cx, y: top, size: 8, font: bold, color: INK_3 });
      cx += c.width;
    }
    p.drawLine({
      start: { x: M, y: top - 5 },
      end: { x: W - M, y: top - 5 },
      thickness: 0.75,
      color: INK_3,
    });
    return top - 18;
  };

  y = header(page, y);
  if (!rows.length) {
    page.drawText("No posts in this range.", { x: M, y, size: 10, font, color: INK_2 });
  }
  for (const r of rows) {
    if (y < M + 20) {
      page = doc.addPage([W, H]);
      pages.push(page);
      y = header(page, H - M - 10);
    }
    let cx = M;
    cells(r).forEach((text, i) => {
      const col = COLUMNS[i];
      if (!col) return;
      const sensitiveMark = i === 2 && r.forecast?.sensitive;
      page.drawText(fitText(text, font, 9, col.width - 8), {
        x: cx,
        y,
        size: 9,
        font,
        color: sensitiveMark ? VIOLET : INK,
      });
      cx += col.width;
    });
    page.drawLine({
      start: { x: M, y: y - 6 },
      end: { x: W - M, y: y - 6 },
      thickness: 0.5,
      color: LINE,
    });
    y -= 18;
  }

  // Footer on every page.
  const total = pages.length;
  pages.forEach((p, i) => {
    p.drawText(
      pdfSafe(
        `Generated ${meta.generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC · ` +
          "Forecasts are cumulative day-7 totals: median with the likely (P10–P90) range. [!] = sensitive moment.",
      ),
      { x: M, y: M - 18, size: 7, font, color: INK_3 },
    );
    p.drawText(`${i + 1} / ${total}`, { x: W - M - 24, y: M - 18, size: 7, font, color: INK_3 });
  });

  return doc.save();
}
