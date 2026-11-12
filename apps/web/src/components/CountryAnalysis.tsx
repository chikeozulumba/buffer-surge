import {
  COUNTRY_ANALYSES_PER_DAY,
  type CountryFact,
  type CountryFactor,
  type CountryTrend,
  type CountryViewResponse,
} from "@surge/shared/country-analysis";
import { button, cardTitle, pill, type Tone } from "@surge/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { compact } from "@/lib/format";
import { cn } from "@/lib/utils";
import { FitDoughnut } from "./CountryFit";
import { IconBack } from "./icons";
import { Spinner } from "./ui";
import { toast } from "./ui/sonner";

const KIND: Record<CountryFactor["kind"], string> = {
  trends: "Trends",
  timing: "Timing",
  demographics: "Demographics",
  "socio-economic": "Socio-economic",
  politics: "Politics",
  culture: "Culture",
};

const EFFECT: Record<CountryFactor["effect"], { label: string; tone: Tone }> = {
  helps: { label: "Helps", tone: "success" },
  hurts: { label: "Hurts", tone: "danger" },
  watch: { label: "Watch", tone: "warn" },
};

export function formatFact(f: CountryFact): string {
  switch (f.format) {
    case "percent":
      return `${f.value < 10 ? f.value.toFixed(1) : Math.round(f.value)}%`;
    case "usd":
      return `$${Math.round(f.value).toLocaleString("en-US")}`;
    case "count":
      return compact(f.value);
    default:
      return f.value.toFixed(1);
  }
}

function requestError(err: unknown) {
  if (err instanceof ApiError && err.status === 429) {
    return `You've asked for ${COUNTRY_ANALYSES_PER_DAY} country analyses today. Try again tomorrow.`;
  }
  if (err instanceof ApiError && err.status === 409) {
    return "This post needs a forecast first.";
  }
  return "Try again in a moment.";
}

/** How each analysis source is labelled: its badge, colours and what its volume counts. */
const SOURCES: Record<
  CountryTrend["source"],
  { name: string; badge: string; tone: string; unit: string }
> = {
  google: { name: "Google", badge: "G", tone: "bg-highlight text-primary", unit: "searches" },
  x: { name: "X", badge: "X", tone: "bg-pitch text-paper", unit: "posts" },
  youtube: { name: "YouTube", badge: "YT", tone: "bg-fill text-pitch", unit: "views" },
  wikipedia: { name: "Wikipedia", badge: "W", tone: "bg-fill text-pitch", unit: "reads" },
  mastodon: { name: "Mastodon", badge: "M", tone: "bg-fill text-pitch", unit: "posts today" },
};

function volume(t: CountryTrend) {
  if (t.volume === null) return null;
  // Google's traffic is a floor ("50K+"); the others are counts.
  return `${compact(t.volume)}${t.source === "google" ? "+" : ""} ${SOURCES[t.source].unit}`;
}

function Factor({ f }: { f: CountryFactor }) {
  const effect = EFFECT[f.effect];
  return (
    <li className="rounded-tile bg-fill px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-ink-3 text-xs">{KIND[f.kind]}</span>
        <span className={pill(effect.tone)}>{effect.label}</span>
      </div>
      <p className="mt-1.5 font-semibold text-pitch text-sm">{f.title}</p>
      <p className="mt-0.5 text-ink-2 text-sm">{f.detail}</p>
    </li>
  );
}

function Trend({ t }: { t: CountryTrend }) {
  const v = volume(t);
  return (
    <li className="flex items-center gap-3 py-2">
      <span
        className={cn(
          "grid h-5 min-w-5 flex-none place-items-center rounded-full px-1.5 font-bold text-[10px]",
          SOURCES[t.source].tone,
        )}
        title={`Trending on ${SOURCES[t.source].name}`}
      >
        {SOURCES[t.source].badge}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate text-sm", t.matched && "font-semibold text-pitch")}>
          {t.term}
        </span>
        {v && <span className="block text-ink-3 text-xs tabular-nums">{v}</span>}
      </span>
      <span
        aria-label={`${Math.round(t.similarity * 100)}% similar to the post`}
        className="flex w-20 flex-none items-center gap-2"
        role="img"
      >
        <span className="relative h-1.5 flex-1 rounded-full bg-fill">
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              t.matched ? "bg-chart-forecast" : "bg-chart-forecast/35",
            )}
            style={{ width: `${Math.max(4, Math.round(t.similarity * 100))}%` }}
          />
        </span>
      </span>
    </li>
  );
}

/**
 * One country for one post, inside the summary modal: when it lands there,
 * an analysis of how it could do (live trends on Google and X, and a note
 * across trends, timing, demographics, socio-economics, politics and
 * culture), and the country's public facts. The first open asks for the
 * analysis; later ones show the saved one.
 */
export function CountryAnalysis({
  postId,
  country,
  onBack,
}: {
  postId: string;
  country: string;
  onBack: () => void;
}) {
  const [view, setView] = useState<CountryViewResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState<{ jobId: string; since: number } | null>(null);
  const asked = useRef(false);
  const backRef = useRef<HTMLButtonElement>(null);

  const load = useCallback(async () => {
    try {
      const v = await api.countryView(postId, country);
      setView(v);
      setFailed(false);
      return v;
    } catch {
      setFailed(true);
      return null;
    }
  }, [postId, country]);

  const analyse = useCallback(async () => {
    try {
      const { jobId } = await api.createCountryAnalysis(postId, country);
      setWaiting({ jobId, since: Date.now() });
    } catch (err) {
      toast.error("Couldn't analyse this country", { description: requestError(err) });
    }
  }, [postId, country]);

  // Focus moves to the panel's first control, so keyboard users land in it.
  useEffect(() => backRef.current?.focus(), []);

  // First open: load, and ask for an analysis if there's none yet.
  useEffect(() => {
    asked.current = false;
    setView(null);
    setWaiting(null);
    void load().then((v) => {
      if (v && !v.analysis && !asked.current) {
        asked.current = true;
        void analyse();
      }
    });
  }, [load, analyse]);

  // Search interest is fetched in the background: look again a few times.
  const pendingInterest = view?.searchInterest?.status === "pending";
  useEffect(() => {
    if (!pendingInterest) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (tries > 4) clearInterval(timer);
      else void load();
    }, 4000);
    return () => clearInterval(timer);
  }, [pendingInterest, load]);

  // Follow the job until the analysis is saved or it fails.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (stop) return;
      const age = Date.now() - waiting.since;
      try {
        const s = await api.countryAnalysisRequest(postId, country, waiting.jobId);
        if (stop) return;
        if (s.state === "done") {
          await load();
          setWaiting(null);
          return;
        }
        if (
          s.state === "failed" ||
          s.state === "skipped" ||
          (s.state === "unknown" && age > 20_000)
        ) {
          setWaiting(null);
          toast.error("Couldn't analyse this country", {
            description: s.message ?? "The request was lost. Try again in a moment.",
          });
          return;
        }
      } catch {}
      if (age > 3 * 60_000) {
        setWaiting(null);
        toast("Still analysing", { description: "Open the country again in a minute." });
        return;
      }
      timer = setTimeout(tick, 2000);
    };
    timer = setTimeout(tick, 1200);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [waiting, postId, country, load]);

  const name = view?.name ?? country;
  const a = view?.analysis ?? null;
  const demographics = view?.facts.filter((f) =>
    ["population", "femalePct", "under15Pct", "age15to64Pct", "over65Pct", "urbanPct"].includes(
      f.key,
    ),
  );
  const economy = view?.facts.filter((f) => !demographics?.includes(f));

  return (
    <section aria-label={`${name} analysis`} className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <button
          className={button({ size: "sm", variant: "secondary" })}
          onClick={onBack}
          ref={backRef}
          type="button"
        >
          <IconBack /> All countries
        </button>
      </div>

      {failed ? (
        <p className="text-ink-3 text-sm">Couldn't load this country. Try again in a moment.</p>
      ) : !view ? (
        <Spinner />
      ) : (
        <>
          <div className="flex items-center gap-4">
            <FitDoughnut fit={view.fit} label={name} />
            <div className="min-w-0">
              <h3 className={cn(cardTitle, "text-lg")}>{name}</h3>
              <p className="text-ink-2 text-sm">
                {view.term ? `Closest trend: “${view.term}”` : "No close trend in the forecast"}
              </p>
              <p className="text-ink-3 text-sm">
                {view.localTime ? (
                  <>
                    Goes out {view.localTime.label} there
                    {view.localTime.zones > 1 && ` (across ${view.localTime.zones} time zones)`}
                    {!view.localTime.waking && ", night-time for some or all"}
                  </>
                ) : (
                  "Not scheduled yet"
                )}
              </p>
              {view.holidays.length > 0 && <HolidayLine holidays={view.holidays} />}
            </div>
          </div>

          {view.audience.length > 0 && <YourAudience audience={view.audience} name={name} />}

          <section aria-label="How it could land" className="flex flex-col gap-3">
            <h4 className="font-bold font-display text-base text-pitch">How it could land</h4>
            {a ? (
              <>
                <p className="text-sm">{a.summary}</p>
                <ul className="flex flex-col gap-2">
                  {a.factors.map((f) => (
                    <Factor f={f} key={`${f.kind}-${f.title}`} />
                  ))}
                </ul>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-ink-3 text-xs">
                  <span>
                    {a.llmMode === "live" ? "Written by Claude from the data below" : "Rule-based"}
                    {a.stale && ", now out of date"}
                  </span>
                  {a.stale && !waiting && (
                    <button
                      className={button({ size: "xs", variant: "outline" })}
                      onClick={analyse}
                      type="button"
                    >
                      Update analysis
                    </button>
                  )}
                </div>
              </>
            ) : null}
            {waiting && (
              <p className="inline-flex items-center gap-2 text-ink-2 text-sm" role="status">
                <Spinner /> Reading the trends in {name}…
              </p>
            )}
          </section>

          {view.searchInterest && <SearchInterest interest={view.searchInterest} name={name} />}

          {a && a.trends.length > 0 && (
            <section aria-label="Live trends">
              <h4 className="font-bold font-display text-base text-pitch">Trending there now</h4>
              <p className="mb-1 text-ink-3 text-xs">
                Closest to this post first; bold ones are close enough to count.
              </p>
              <ul className="divide-y divide-line">
                {a.trends.map((t) => (
                  <Trend key={`${t.source}-${t.term}`} t={t} />
                ))}
              </ul>
            </section>
          )}
          {!view.xTrends && !a?.trends.some((t) => t.source === "x") && (
            <p className="text-ink-3 text-xs">
              No X trends for {name} right now: X trends need the X API, and X covers about 60
              countries.
            </p>
          )}

          {view.news.length > 0 && (
            <section aria-label={`In the news in ${name}`}>
              <h4 className="font-bold font-display text-base text-pitch">In the news</h4>
              <p className="mb-1 text-ink-3 text-xs">
                Political and crisis stories from {name}'s media in the last 48 hours (GDELT).
              </p>
              <ul className="divide-y divide-line">
                {view.news.slice(0, 5).map((n) => (
                  <li className="flex items-start gap-3 py-2" key={n.url}>
                    <span
                      className={cn(
                        pill(n.category === "crisis" ? "danger" : "neutral", { dot: false }),
                        "mt-0.5",
                      )}
                    >
                      {n.category === "crisis" ? "Crisis" : "Politics"}
                    </span>
                    <span className="min-w-0 flex-1 text-sm">
                      <a
                        className="text-ink"
                        href={n.url}
                        rel="noopener noreferrer"
                        target="_blank"
                      >
                        {n.title}
                      </a>
                      <span className="block text-ink-3 text-xs">{n.domain}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view.facts.length > 0 && (
            <section aria-label={`${name} at a glance`}>
              <h4 className="font-bold font-display text-base text-pitch">{name} at a glance</h4>
              <p className="mb-3 text-ink-3 text-xs">
                World Bank figures for the whole country, not the people who see your post.
              </p>
              {[demographics, economy].map(
                (group, i) =>
                  group &&
                  group.length > 0 && (
                    <dl
                      className="mb-3 grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2"
                      key={i === 0 ? "people" : "economy"}
                    >
                      {group.map((f) => (
                        <div className="rounded-tile bg-fill px-3 py-2" key={f.key}>
                          <dt className="text-ink-3 text-xs">{f.label}</dt>
                          <dd className="font-bold text-pitch tabular-nums">
                            {formatFact(f)}{" "}
                            <span className="font-normal text-ink-3 text-xs">{f.year}</span>
                          </dd>
                        </div>
                      ))}
                    </dl>
                  ),
              )}
              {view.languages.length > 0 && (
                <div>
                  <p className="mb-1.5 text-ink-3 text-xs">
                    Languages spoken, as a first or second language (Unicode CLDR)
                  </p>
                  <ul className="flex flex-wrap gap-1.5">
                    {view.languages.map((l) => (
                      <li
                        className="rounded-full bg-fill px-2.5 py-1 text-ink-2 text-xs"
                        key={l.name}
                      >
                        <span className="font-semibold text-pitch">{l.name}</span>{" "}
                        {l.percent >= 1 ? `${Math.round(l.percent)}%` : "<1%"}
                        {l.official && ", official"}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}

const dayFmt = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const holidayDay = (date: string) => dayFmt.format(new Date(`${date}T12:00:00Z`));

/** "Public holiday that day: Independence Day", else the nearest one around it. */
function HolidayLine({ holidays }: { holidays: CountryViewResponse["holidays"] }) {
  const onDay = holidays.find((h) => h.onPostDay);
  const h = onDay ?? holidays[0];
  if (!h) return null;
  const regional = h.national ? "" : " (some regions)";
  return (
    <p className={cn("text-sm", onDay ? "font-semibold text-pitch" : "text-ink-3")}>
      {onDay
        ? `Public holiday that day: ${h.name}${regional}`
        : `Public holiday nearby: ${h.name}${regional}, ${holidayDay(h.date)}`}
    </p>
  );
}

/** Google searches for the post's main topic there, over 7 days. */
function SearchInterest({
  interest,
  name,
}: {
  interest: NonNullable<CountryViewResponse["searchInterest"]>;
  name: string;
}) {
  if (interest.status === "pending") {
    return (
      <p className="inline-flex items-center gap-2 text-ink-3 text-sm" role="status">
        <Spinner /> Checking Google searches for “{interest.term}” in {name}…
      </p>
    );
  }
  const { points, change, term, sample } = interest;
  if (!points.length) {
    return (
      <section aria-label="Google searches">
        <h4 className="font-bold font-display text-base text-pitch">Google searches</h4>
        <p className="text-ink-3 text-sm">
          Search figures for “{term}” in {name} aren't available right now. They're checked again
          tomorrow.
        </p>
      </section>
    );
  }
  const w = 240;
  const h = 48;
  const max = Math.max(1, ...points.map((p) => p.value));
  const line = points
    .map(
      (p, i) =>
        `${((i / Math.max(points.length - 1, 1)) * w).toFixed(1)},${(h - (p.value / max) * (h - 4) - 2).toFixed(1)}`,
    )
    .join(" ");
  const moved =
    change === null
      ? "too little data to say how it's moving"
      : Math.abs(change) < 0.05
        ? "steady over the last day"
        : `${change > 0 ? "up" : "down"} ${Math.round(Math.abs(change) * 100)}% in the last day against the week before`;
  return (
    <section aria-label="Google searches">
      <h4 className="font-bold font-display text-base text-pitch">Google searches</h4>
      <p className="mb-2 text-ink-2 text-sm">
        Searches for “{term}” in {name}: {moved}.
      </p>
      {points.length > 1 && (
        <svg
          aria-label={`Search interest in ${term} over the last 7 days`}
          className="h-12 w-full max-w-[320px] text-chart-forecast"
          preserveAspectRatio="none"
          role="img"
          viewBox={`0 0 ${w} ${h}`}
        >
          <polyline
            fill="none"
            points={line}
            stroke="currentColor"
            strokeLinejoin="round"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}
      {sample && (
        <p className="mt-1 text-ink-3 text-xs">
          Sample data: real figures appear once a DataForSEO login is set up.
        </p>
      )}
    </section>
  );
}

const PLATFORM: Record<string, string> = { instagram: "Instagram", youtube: "YouTube" };
const ordinal = (n: number) =>
  n === 1
    ? "your biggest country"
    : n === 2
      ? "2nd biggest"
      : n === 3
        ? "3rd biggest"
        : `${n}th biggest`;

/** Where the user's own followers or viewers are, from their connected accounts. */
function YourAudience({
  audience,
  name,
}: {
  audience: CountryViewResponse["audience"];
  name: string;
}) {
  return (
    <section
      aria-label={`Your audience in ${name}`}
      className="rounded-tile bg-highlight px-4 py-3"
    >
      <h4 className="font-bold font-display text-base text-pitch">Your audience here</h4>
      <ul className="mt-1.5 flex flex-col gap-2">
        {audience.map((a) => {
          const whom = a.basis === "followers" ? "followers" : "views";
          const gender = a.genders[0];
          return (
            <li className="text-sm" key={a.platform}>
              <span className="font-bold text-pitch tabular-nums">
                {a.share > 0 && a.share < 0.01 ? "<1%" : `${Math.round(a.share * 100)}%`}
              </span>{" "}
              of your {PLATFORM[a.platform]} {whom} ({a.accountName})
              {a.rank ? `, ${ordinal(a.rank)}` : ", not among your top countries"}.
              {(a.topAge || gender) && (
                <span className="block text-ink-3 text-xs">
                  Across all your {whom === "views" ? "viewers" : "followers"}:{" "}
                  {[
                    a.topAge && `most are ${a.topAge.key}`,
                    gender && `${Math.round(gender.share * 100)}% ${gender.key}`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                  .
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
