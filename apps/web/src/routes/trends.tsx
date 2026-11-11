import { COMPARE_MAX_TRENDS } from "@surge/shared/compare";
import { type CountryCode, countryName } from "@surge/shared/countries";
import {
  TREND_SOURCE_NAMES,
  type TrendSummary,
  type TrendsResponse,
  trendSourceName,
} from "@surge/shared/trends";
import { alert, button, card, cardTitle, input, tab, tabs } from "@surge/ui";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { ComparePanel } from "@/components/Compare";
import { Segmented } from "@/components/Dialog";
import { StateView } from "@/components/StateView";
import { TrendRow } from "@/components/trends";
import { PageHeader } from "@/components/ui";
import { relativeTime } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

export type TrendsView = "trending" | "compare";

const SOURCE_NOTES: Record<string, string> = {
  google_rss: "What people are searching for on Google. Refreshed hourly.",
  x: "What people are posting about on X. Refreshed every 3 hours.",
};

function RefreshLine({ data, now }: { data: TrendsResponse; now: number }) {
  if (!data.refreshedAt) return <>What's trending, and what people are reading, by source.</>;
  const next = data.nextRefreshAt ? Date.parse(data.nextRefreshAt) : null;
  return (
    <>
      What's trending, and what people are reading, by source. Google Trends refreshed{" "}
      {relativeTime(data.refreshedAt, now)}
      {next && next > now ? `, next in ${Math.max(1, Math.round((next - now) / 60_000))} min` : ""}.
    </>
  );
}

/** Sources in a fixed order (known ones first), each with its live trends. */
function bySource(trends: readonly TrendSummary[]) {
  const known = Object.keys(TREND_SOURCE_NAMES);
  const groups = new Map<string, TrendSummary[]>();
  for (const t of trends) groups.set(t.source, [...(groups.get(t.source) ?? []), t]);
  return [...groups.entries()].sort(([a], [b]) => {
    const ia = known.indexOf(a);
    const ib = known.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
}

export function TrendsPage({
  data,
  countries,
  view,
  source,
  picked,
  postId,
  onChange,
}: {
  data: TrendsResponse;
  /** The user's target countries: the only ones Forecast polls. */
  countries: CountryCode[];
  view: TrendsView;
  /** Only this source's trends ("all" for every source). */
  source: string;
  /** Trend ids picked for Compare. */
  picked: readonly string[];
  /** The post chosen for Compare. */
  postId: string | null;
  onChange: (next: {
    view?: TrendsView;
    source?: string;
    picked?: string[];
    post?: string | null;
  }) => void;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const now = useNow(1000);

  // Reload once the next hourly refresh should have landed (plus a minute's grace).
  const reloadAt = data.nextRefreshAt ? Date.parse(data.nextRefreshAt) + 60_000 : null;
  useEffect(() => {
    if (!reloadAt) return;
    const id = setTimeout(() => void router.invalidate(), Math.max(reloadAt - Date.now(), 30_000));
    return () => clearTimeout(id);
  }, [reloadAt, router]);

  // Trends whose clock ran out leave the list without waiting for a reload.
  const live = data.trends.filter((t) => Date.parse(t.expiresAt) > now);
  const groups = bySource(live);
  const shown = source === "all" ? groups : groups.filter(([s]) => s === source);
  const name = countryName(data.country);
  const full = picked.length >= COMPARE_MAX_TRENDS;
  const toggle = (id: string) =>
    onChange({
      picked: picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id],
    });

  return (
    <>
      <PageHeader
        actions={
          view === "trending" && (
            <label className="flex items-center gap-2 text-ink-2 text-sm">
              <span className="max-[640px]:sr-only">Country</span>
              <select
                className={cn(input({ size: "sm" }), "w-auto min-w-[180px] pr-8")}
                onChange={(e) =>
                  void navigate({
                    to: "/trends",
                    search: (prev) => ({ ...prev, country: e.target.value as CountryCode }),
                  })
                }
                value={data.country}
              >
                {countries.map((code) => (
                  <option key={code} value={code}>
                    {countryName(code)}
                  </option>
                ))}
              </select>
            </label>
          )
        }
        description={
          view === "trending" ? (
            <RefreshLine data={data} now={now} />
          ) : (
            "See how one of your posts would do riding the trends you pick, against its own forecast."
          )
        }
        title="Trends"
      />

      <nav aria-label="Trends" className={cn(tabs, "mb-5")}>
        <button
          aria-current={view === "trending" ? "page" : undefined}
          className={tab}
          data-status={view === "trending" ? "active" : undefined}
          onClick={() => onChange({ view: "trending" })}
          type="button"
        >
          Trending
        </button>
        <button
          aria-current={view === "compare" ? "page" : undefined}
          className={tab}
          data-status={view === "compare" ? "active" : undefined}
          onClick={() => onChange({ view: "compare" })}
          type="button"
        >
          Compare{picked.length ? ` (${picked.length})` : ""}
        </button>
      </nav>

      {view === "compare" ? (
        <ComparePanel
          countries={countries}
          data={data}
          onCountry={(country) =>
            void navigate({
              to: "/trends",
              search: (prev) => ({ ...prev, country }),
              replace: true,
              resetScroll: false,
            })
          }
          onPicked={(ids) => onChange({ picked: ids })}
          onPost={(id) => onChange({ post: id })}
          picked={picked}
          postId={postId}
        />
      ) : (
        <>
          {data.stale && data.refreshedAt && (
            <div className={cn(alert("warn", { compact: true }), "mb-5")} role="status">
              Couldn't refresh Google trends for {name} on the last try. These are from{" "}
              {relativeTime(data.refreshedAt, now)}; Forecast retries automatically.
            </div>
          )}

          {groups.length > 1 && (
            <div className="mb-5">
              <Segmented
                format={(s) =>
                  s === "all"
                    ? `All (${live.length})`
                    : `${trendSourceName(s)} (${groups.find(([g]) => g === s)?.[1].length ?? 0})`
                }
                label="Source"
                onChange={(s) => onChange({ source: s })}
                options={["all", ...groups.map(([s]) => s)]}
                value={groups.some(([s]) => s === source) ? source : "all"}
              />
            </div>
          )}

          {shown.length ? (
            <div className="flex flex-col gap-5">
              {shown.map(([src, items]) => (
                <section
                  aria-label={trendSourceName(src)}
                  className={card({ flush: true })}
                  key={src}
                >
                  <div className="px-6 pt-5 pb-3 max-[640px]:px-4">
                    <h2 className={cardTitle}>{trendSourceName(src)}</h2>
                    {SOURCE_NOTES[src] && (
                      <p className="mt-0.5 text-ink-3 text-sm">{SOURCE_NOTES[src]}</p>
                    )}
                  </div>
                  <ol aria-label={`${trendSourceName(src)} trends in ${name}`}>
                    {items.map((t, i) => (
                      <TrendRow
                        key={t.id}
                        now={now}
                        onToggle={() => toggle(t.id)}
                        pickDisabled={full}
                        picked={picked.includes(t.id)}
                        rank={i + 1}
                        trend={t}
                      />
                    ))}
                  </ol>
                </section>
              ))}
            </div>
          ) : (
            <div className={card({ flush: true })}>
              {data.stale && !data.refreshedAt ? (
                <StateView art="trends-failed" title={`Couldn't read trends for ${name}`}>
                  Google Trends didn't answer the last poll. Forecast tries again every hour.
                </StateView>
              ) : data.refreshedAt ? (
                <StateView art="no-trends" title={`Nothing trending in ${name} right now`}>
                  The list refreshes every hour.
                </StateView>
              ) : (
                <StateView art="no-trends" title="Fetching trends">
                  Forecast reads Google Trends for {name} every hour. The first list appears within
                  a few minutes.
                </StateView>
              )}
            </div>
          )}

          <p className="mt-4 text-ink-3 text-sm">
            Each trend stays live while its source lists it, and expires a while after it drops off.
            Pick up to {COMPARE_MAX_TRENDS} with Compare to see how a post would do with them.
          </p>

          {picked.length > 0 && (
            <div className="sticky bottom-4 z-10 mt-5 flex flex-wrap items-center gap-3 rounded-card bg-pitch px-5 py-3 text-paper shadow-[0_12px_32px_-8px_rgb(15_23_42/0.45)]">
              <span className="font-semibold text-sm">
                {picked.length} of {COMPARE_MAX_TRENDS} trends picked
              </span>
              <button
                className="text-paper/80 text-sm underline hover:text-paper"
                onClick={() => onChange({ picked: [] })}
                type="button"
              >
                Clear
              </button>
              <button
                className={cn(button({ size: "sm", variant: "primary" }), "ml-auto")}
                onClick={() => onChange({ view: "compare" })}
                type="button"
              >
                Compare with a post
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
}
