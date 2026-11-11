import type { AccuracyResponse, AccuracySummary } from "@surge/shared/accuracy";
import type { ForecastMethod } from "@surge/shared/forecasts";
import { badge, card, cardTitle, num, table, tableScroll } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { StateView } from "@/components/StateView";
import { PageHeader } from "@/components/ui";
import { compact, metricName, relativeTime, signedPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

const METHOD: Record<ForecastMethod, string> = {
  "service-prior": "Typical estimates",
  "channel-baseline": "From the channel's results",
  lightgbm: "Forecasting model",
};

const VERDICT = {
  below: { label: "Below the range", tone: "warn" },
  within: { label: "In the range", tone: "success" },
  above: { label: "Above the range", tone: "brand" },
} as const;

const pct = (x: number) => `${Math.round(x * 100)}%`;

function Tile({ value, label }: { value: string; label: string }) {
  return (
    <div className="rounded-tile bg-fill px-4 py-3.5">
      <p className="font-bold font-display text-[28px] text-pitch tabular-nums leading-none">
        {value}
      </p>
      <p className="mt-1.5 text-ink-2 text-sm">{label}</p>
    </div>
  );
}

function biasLine(s: AccuracySummary) {
  if (s.bias === null) return "—";
  if (Math.abs(s.bias) < 0.05) return "About right on average";
  return s.bias > 0 ? `Run ${pct(s.bias)} low on average` : `Run ${pct(-s.bias)} high on average`;
}

/**
 * How close forecasts came: each sent post's forecast, the last one made
 * before it went out, against its result after 7 days.
 */
export function AccuracyPage({ data }: { data: AccuracyResponse }) {
  const { overall: o } = data;
  return (
    <>
      <PageHeader
        description="Each sent post's forecast, the last one made before it went out, against what it actually got after 7 days."
        title="Forecast accuracy"
      />
      {!o.posts ? (
        <div className={card()}>
          <StateView art="no-forecast" title="No results to compare yet">
            A post counts once it's a week old and Forecast made its prediction before it went out.
            {data.pending > 0 &&
              ` ${data.pending} ${data.pending === 1 ? "post is" : "posts are"} in their first week now.`}
          </StateView>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          <section aria-label="Summary" className="grid grid-cols-4 gap-3 max-[860px]:grid-cols-2">
            <Tile label={`Posts compared`} value={String(o.posts)} />
            <Tile
              label="Typical error (half of forecasts were closer)"
              value={o.medianError === null ? "—" : `±${pct(o.medianError)}`}
            />
            <Tile
              label="Landed inside the likely range (aim: about 80%)"
              value={o.insideRange === null ? "—" : pct(o.insideRange)}
            />
            <Tile label="Bias" value={biasLine(o)} />
          </section>

          <section aria-label="By basis" className={card({ flush: true })}>
            <h2 className={cn(cardTitle, "px-6 pt-5 pb-3")}>By what the forecast rested on</h2>
            <div className={tableScroll}>
              <table className={cn(table, "min-w-[560px]")}>
                <thead>
                  <tr>
                    <th scope="col">Basis</th>
                    <th className={num} scope="col">
                      Posts
                    </th>
                    <th className={num} scope="col">
                      Typical error
                    </th>
                    <th className={num} scope="col">
                      Inside range
                    </th>
                    <th scope="col">Bias</th>
                  </tr>
                </thead>
                <tbody>
                  {data.byMethod.map((m) => (
                    <tr key={m.method}>
                      <td className="font-semibold">{METHOD[m.method]}</td>
                      <td className={num}>{m.posts}</td>
                      <td className={num}>
                        {m.medianError === null ? "—" : `±${pct(m.medianError)}`}
                      </td>
                      <td className={num}>{m.insideRange === null ? "—" : pct(m.insideRange)}</td>
                      <td className="text-ink-2">{biasLine(m)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-label="Recent posts" className={card({ flush: true })}>
            <h2 className={cn(cardTitle, "px-6 pt-5 pb-3")}>Recent posts</h2>
            <div className={tableScroll}>
              <table className={cn(table, "min-w-[780px]")}>
                <thead>
                  <tr>
                    <th scope="col">Post</th>
                    <th scope="col">Sent</th>
                    <th className={num} scope="col">
                      Forecast
                    </th>
                    <th className={num} scope="col">
                      Actual
                    </th>
                    <th className={num} scope="col">
                      Off by
                    </th>
                    <th scope="col">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent.map((p) => (
                    <tr key={p.postId}>
                      <td className="max-w-[300px]">
                        <Link
                          className="block truncate font-semibold text-pitch"
                          params={{ id: p.postId }}
                          to="/posts/$id"
                        >
                          {p.preview || "No text"}
                        </Link>
                        <span className="block truncate text-ink-3 text-xs">
                          {p.channel}, {METHOD[p.method].toLowerCase()}
                        </span>
                      </td>
                      <td className="whitespace-nowrap text-ink-2">{relativeTime(p.sentAt)}</td>
                      <td className={num}>
                        <span className="font-semibold tabular-nums">{compact(p.p50)}</span>
                        <span className="block text-ink-3 text-xs tabular-nums">
                          {compact(p.p10)}–{compact(p.p90)}
                        </span>
                      </td>
                      <td className={num}>
                        <span className="font-semibold tabular-nums">{compact(p.actual)}</span>
                        <span className="block text-ink-3 text-xs">
                          {metricName(p.metric)}
                          {p.source === "settled" && ", latest total"}
                        </span>
                      </td>
                      <td className={cn(num, "tabular-nums")}>{signedPercent(p.error)}</td>
                      <td>
                        <span
                          className={badge(VERDICT[p.verdict].tone, {
                            dot: false,
                          })}
                        >
                          {VERDICT[p.verdict].label}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <p className="text-ink-3 text-sm">
            {data.pending > 0 &&
              `${data.pending} more ${data.pending === 1 ? "post is" : "posts are"} in their first week and will count once it's over. `}
            {data.unforecast > 0 &&
              `${data.unforecast} sent ${data.unforecast === 1 ? "post has" : "posts have"} results but no forecast from before they went out, so ${data.unforecast === 1 ? "it isn't" : "they aren't"} counted. `}
            "Latest total" means the post was older than a week when Forecast read its result.
          </p>
        </div>
      )}
    </>
  );
}
