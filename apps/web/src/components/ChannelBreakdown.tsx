import type {
  ChannelBreakdown as Breakdown,
  ChannelRating,
  ChannelSlice,
} from "@surge/shared/channels";
import { alert, badge, cardTitle, type Tone } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { ServiceIcon } from "@/components/ServiceIcon";
import { api } from "@/lib/api";
import { compact, serviceName } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Each network's brand colour, for its slice and icon. */
const BRAND: Record<string, string> = {
  instagram: "#e1306c",
  twitter: "#0f1419",
  facebook: "#0866ff",
  linkedin: "#0a66c2",
  tiktok: "#fe2c55",
  threads: "#5b6472",
  youtube: "#ff0000",
  pinterest: "#bd081c",
  mastodon: "#6364ff",
  bluesky: "#1185fe",
  googlebusiness: "#4285f4",
};
const brandOf = (service: string) => BRAND[service] ?? "#7c4ddf";

const RATING: Record<ChannelRating, { label: string; tone: Tone }> = {
  strong: { label: "Strong", tone: "success" },
  typical: { label: "Typical", tone: "neutral" },
  weak: { label: "Weak", tone: "warn" },
  new: { label: "No baseline yet", tone: "neutral" },
};

const percent = (v: number) => `${Math.round(v * 100)}%`;

function vsUsualText(s: ChannelSlice) {
  if (s.vsUsual === null || s.usual === null) {
    return s.p50 === null ? "Waiting for a forecast" : "Needs 3 sent posts with a week of results";
  }
  return `${s.vsUsual.toFixed(1)}× its usual ${compact(s.usual)}`;
}

/** The doughnut: one slice per channel, its brand icon on the slice. */
function Doughnut({ slices, neutral }: { slices: ChannelSlice[]; neutral: boolean }) {
  const data = slices
    .map((s) => ({ s, value: neutral ? s.neutralShare : s.share }))
    .filter((d) => d.value > 0);
  const top = data[0];
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[280px]">
      <ResponsiveContainer height="100%" width="100%">
        <PieChart>
          <Pie
            data={data}
            dataKey="value"
            endAngle={-270}
            innerRadius="58%"
            isAnimationActive
            label={({ cx, cy, midAngle, innerRadius, outerRadius, index }) => {
              const d = data[index ?? 0];
              if (!d || d.value < 0.06) return null;
              const r = (Number(innerRadius) + Number(outerRadius)) / 2;
              const a = (-(midAngle ?? 0) * Math.PI) / 180;
              const x = Number(cx) + r * Math.cos(a);
              const y = Number(cy) + r * Math.sin(a);
              return (
                <g aria-hidden key={d.s.postId} transform={`translate(${x - 13},${y - 13})`}>
                  <circle cx={13} cy={13} fill="var(--color-paper)" r={13} />
                  <g color={brandOf(d.s.service)} transform="translate(5,5)">
                    <ServiceIcon service={d.s.service} size={16} />
                  </g>
                </g>
              );
            }}
            labelLine={false}
            outerRadius="98%"
            paddingAngle={data.length > 1 ? 2 : 0}
            startAngle={90}
            stroke="var(--color-paper)"
            strokeWidth={2}
          >
            {data.map((d) => (
              <Cell fill={brandOf(d.s.service)} key={d.s.postId} />
            ))}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      {top && (
        <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
          <span className="font-bold font-display text-3xl text-pitch tabular-nums">
            {percent(top.value)}
          </span>
          <span className="max-w-[16ch] text-ink-3 text-xs">
            of the expected reach on {serviceName(top.s.service)}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * How a post's forecast splits across the channels it's going to, and how
 * it should do on each against that channel's usual result.
 */
export function ChannelBreakdown({ postId }: { postId: string }) {
  const [data, setData] = useState<Breakdown | null>(null);
  const [error, setError] = useState(false);
  const [neutral, setNeutral] = useState(true);
  const toggleId = useId();

  useEffect(() => {
    let live = true;
    setData(null);
    setError(false);
    api
      .postChannels(postId)
      .then((d) => live && setData(d))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, [postId]);

  if (error) {
    return (
      <div className={alert("error", { compact: true })}>
        Couldn't load the channel breakdown. Refresh to try again.
      </div>
    );
  }
  if (!data) return <p className="text-ink-3 text-sm">Loading channels…</p>;

  const withForecast = data.slices.filter((s) => s.p50 !== null);
  const single = data.slices.length === 1;
  const ranked = [...data.slices].sort(
    (a, b) =>
      (neutral ? b.neutralShare - a.neutralShare : b.share - a.share) ||
      Number(b.current) - Number(a.current),
  );

  return (
    <div className="grid gap-8 min-[961px]:grid-cols-[300px_minmax(0,1fr)]">
      <div className="flex flex-col items-center gap-4">
        {withForecast.length ? (
          <Doughnut neutral={neutral} slices={ranked} />
        ) : (
          <p className="text-ink-3 text-sm">No forecasts yet for these channels.</p>
        )}
        {data.xAdjusted && (
          <label className="flex items-start gap-2 text-sm" htmlFor={toggleId}>
            <input
              checked={neutral}
              className="mt-0.5 size-4 accent-primary"
              id={toggleId}
              onChange={(e) => setNeutral(e.target.checked)}
              type="checkbox"
            />
            <span>
              Leave out the lift from X trends
              <span className="block text-ink-3 text-xs">
                X trends measure activity on X, so they favour X in a comparison.
              </span>
            </span>
          </label>
        )}
      </div>

      <div className="min-w-0">
        <h2 className={cn(cardTitle, "mb-1")}>Channel performance</h2>
        <p className="mb-4 text-ink-3 text-sm">
          {single
            ? "This post goes to one channel. Add more channels to it in Buffer to compare where it will do best."
            : `This post is going to ${data.slices.length} channels. Each slice is that channel's share of the combined most likely reach over 7 days.`}
        </p>
        <ul className="flex flex-col divide-y divide-line">
          {ranked.map((s) => {
            const share = neutral ? s.neutralShare : s.share;
            const shown = neutral ? s.neutralP50 : s.p50;
            const rating = RATING[s.rating];
            return (
              <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3" key={s.postId}>
                <span
                  className="grid size-9 flex-none place-items-center rounded-full bg-fill"
                  style={{ color: brandOf(s.service) }}
                >
                  <ServiceIcon service={s.service} size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-pitch text-sm">
                    {s.current ? (
                      s.channelName
                    ) : (
                      <Link className="hover:underline" params={{ id: s.postId }} to="/posts/$id">
                        {s.channelName}
                      </Link>
                    )}
                    <span className="ml-1.5 font-normal text-ink-3">
                      {serviceName(s.service)}
                      {s.current && ", this post"}
                    </span>
                  </p>
                  <p className="text-ink-3 text-xs">
                    {shown === null
                      ? "Waiting for a forecast"
                      : `${compact(shown)} ${s.metric ?? ""} most likely`}
                    {neutral && s.xLift > 0.0005 && `, X trends add +${percent(s.xLift)}`}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="font-bold font-display text-lg text-pitch tabular-nums">
                    {s.p50 === null ? "–" : percent(share)}
                  </span>
                </div>
                <div className="flex w-full flex-wrap items-center gap-2 pl-[52px] text-xs">
                  <span className={badge(rating.tone)}>{rating.label}</span>
                  <span className="text-ink-3">{vsUsualText(s)}</span>
                </div>
              </li>
            );
          })}
        </ul>
        {data.mixedMetrics && (
          <p className="mt-3 text-ink-3 text-xs">
            These networks count reach differently (views, impressions), so the split is a guide.
            The ratings compare each channel with its own usual result, so they're like for like.
          </p>
        )}
        {data.pending > 0 && (
          <p className="mt-2 text-ink-3 text-xs">
            {data.pending === 1 ? "One channel is" : `${data.pending} channels are`} still waiting
            for a forecast.
          </p>
        )}
      </div>
    </div>
  );
}
