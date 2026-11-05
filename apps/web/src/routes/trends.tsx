import { type CountryCode, countryName } from "@surge/shared/countries";
import type { TrendsResponse } from "@surge/shared/trends";
import { alert, card, input } from "@surge/ui";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { StateView } from "@/components/StateView";
import { TrendRow } from "@/components/trends";
import { PageHeader } from "@/components/ui";
import { relativeTime } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

function RefreshLine({ data, now }: { data: TrendsResponse; now: number }) {
  if (!data.refreshedAt) return <>Trending searches from Google Trends, refreshed hourly.</>;
  const next = data.nextRefreshAt ? Date.parse(data.nextRefreshAt) : null;
  return (
    <>
      Trending searches from Google Trends. Refreshed {relativeTime(data.refreshedAt, now)}
      {next && next > now ? `, next in ${Math.max(1, Math.round((next - now) / 60_000))} min` : ""}.
    </>
  );
}

export function TrendsPage({
  data,
  countries,
}: {
  data: TrendsResponse;
  /** The user's target countries: the only ones Forecast polls. */
  countries: CountryCode[];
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
  const name = countryName(data.country);

  return (
    <>
      <PageHeader
        actions={
          <label className="flex items-center gap-2 text-ink-2 text-sm">
            <span className="max-[640px]:sr-only">Country</span>
            <select
              className={cn(input({ size: "sm" }), "w-auto min-w-[180px] pr-8")}
              onChange={(e) =>
                void navigate({
                  to: "/trends",
                  search: { country: e.target.value as CountryCode },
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
        }
        description={<RefreshLine data={data} now={now} />}
        title="Trends"
      />

      {data.stale && data.refreshedAt && (
        <div className={cn(alert("warn", { compact: true }), "mb-5")} role="status">
          Couldn't refresh trends for {name} on the last try. These are from{" "}
          {relativeTime(data.refreshedAt, now)}; Forecast retries automatically.
        </div>
      )}

      <div className={card({ flush: true })}>
        {live.length ? (
          <ol aria-label={`Trending in ${name}`}>
            {live.map((t, i) => (
              <TrendRow key={t.id} now={now} rank={i + 1} trend={t} />
            ))}
          </ol>
        ) : data.stale && !data.refreshedAt ? (
          <StateView art="trends-failed" title={`Couldn't read trends for ${name}`}>
            Google Trends didn't answer the last poll. Forecast tries again every hour.
          </StateView>
        ) : data.refreshedAt ? (
          <StateView art="no-trends" title={`Nothing trending in ${name} right now`}>
            The list refreshes every hour.
          </StateView>
        ) : (
          <StateView art="no-trends" title="Fetching trends">
            Forecast reads Google Trends for {name} every hour. The first list appears within a few
            minutes.
          </StateView>
        )}
      </div>

      <p className="mt-4 text-ink-3 text-sm">
        Each trend stays live while Google lists it, and expires two hours after it drops off.
      </p>
    </>
  );
}
