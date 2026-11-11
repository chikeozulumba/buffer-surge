import type { AlertView } from "@surge/shared/alerts";
import type { CountryCode } from "@surge/shared/countries";
import { type ForecastView, type PostForecastResponse, recommend } from "@surge/shared/forecasts";
import type { PostDetail } from "@surge/shared/posts";
import type { RecheckSettings } from "@surge/shared/preferences";
import { alert, badge, button, cardTitle, panel, panelCell, tab, tabs } from "@surge/ui";
import { Link, useRouter } from "@tanstack/react-router";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { AlertPanel } from "@/components/alerts/AlertPanel";
import { CreateAlertDialog } from "@/components/alerts/CreateAlertDialog";
import { CaptionIdeas } from "@/components/CaptionIdeas";
import { ChannelBreakdown } from "@/components/ChannelBreakdown";
import { CountryAnalysis } from "@/components/CountryAnalysis";
import { CountryFitGrid } from "@/components/CountryFit";
import { ForecastsSection, PrePublishStrip, RecommendationPanel } from "@/components/ForecastTools";
import { BestSlots, CountryMap, Drivers, SensitiveFlag } from "@/components/forecast";
import { GrowthCards } from "@/components/GrowthCards";
import { ChannelAvatar, StatusPill } from "@/components/posts";
import { useTour } from "@/components/Tour";
import { api } from "@/lib/api";
import { fullTime, postTime, relativeTime, serviceName } from "@/lib/format";
import { cn } from "@/lib/utils";

const FIELD_NAMES: Record<string, string> = {
  status: "status",
  text: "text",
  channelId: "channel",
  dueAt: "due time",
  sentAt: "sent time",
  externalLink: "link",
  assets: "attachments",
  tags: "tags",
  deletedAt: "deleted",
};

function changeLabel(c: PostDetail["changes"][number]) {
  if (c.kind === "created") return "First seen in Buffer";
  if (c.kind === "deleted") return "Deleted in Buffer";
  if (c.changedFields.length === 1 && c.changedFields[0] === "deletedAt") return "Back in Buffer";
  const fields = c.changedFields.filter((f) => f !== "deletedAt").map((f) => FIELD_NAMES[f] ?? f);
  return `Changed ${fields.join(", ")}`;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-ink-3 text-xs">{label}</dt>
      <dd className="mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

function When({ iso }: { iso: string | null }) {
  if (!iso) return <span className="text-ink-3">—</span>;
  return (
    <time dateTime={iso} title={fullTime(iso)}>
      {postTime(iso)}
    </time>
  );
}

/** While a forecast is on its way, reload every 15 s for up to 10 minutes. */
function useRefreshWhile(pending: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!pending) return;
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 40) clearInterval(timer);
      else void router.invalidate();
    }, 15_000);
    return () => clearInterval(timer);
  }, [pending, router]);
}

/** The post itself: text (clamped, expandable), media and tags. */
function PostContent({ post }: { post: PostDetail }) {
  const text = post.text.trim();
  const long = text.length > 280 || text.split("\n").length > 6;
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Post" className="flex flex-col gap-3">
      <p
        className={cn(
          "whitespace-pre-wrap break-words text-base leading-relaxed",
          long && !open && "line-clamp-6",
        )}
      >
        {text || <span className="text-ink-3">No text</span>}
      </p>
      {long && (
        <button
          className={cn(button({ variant: "link", size: "sm" }), "self-start")}
          onClick={() => setOpen((o) => !o)}
          type="button"
        >
          {open ? "Show less" : "Show all"}
        </button>
      )}
      {post.assets.length > 0 && (
        <ul aria-label="Attachments" className="flex flex-wrap gap-2">
          {post.assets.map((a) => (
            <li key={a.source}>
              {a.thumbnail ? (
                <img
                  alt=""
                  className="size-16 rounded-tile object-cover"
                  height={64}
                  loading="lazy"
                  src={a.thumbnail}
                  width={64}
                />
              ) : (
                <span className={badge("neutral", { dot: false })}>{a.mimeType}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {post.tags.length > 0 && (
        <ul aria-label="Tags" className="flex flex-wrap gap-1.5">
          {post.tags.map((t) => (
            <li className={badge("brand", { dot: false })} key={t.id}>
              {t.name}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Due, sent and created in one row; the edit history folded away. */
function Timeline({ post }: { post: PostDetail }) {
  return (
    <section aria-label="Timeline" className="flex flex-col gap-3">
      <h3 className="font-semibold text-sm">Timeline</h3>
      <dl className="grid grid-cols-3 gap-3 max-[420px]:grid-cols-1 [&_dd]:text-xs">
        <Fact label="Due">
          <When iso={post.dueAt} />
        </Fact>
        <Fact label="Sent">
          <When iso={post.sentAt} />
        </Fact>
        <Fact label="Created in Buffer">
          <When iso={post.createdAt} />
        </Fact>
      </dl>
      {post.changes.length > 0 && (
        <details className="group/history">
          <summary className="cursor-pointer text-ink-2 text-sm">
            History ({post.changes.length} {post.changes.length === 1 ? "change" : "changes"})
          </summary>
          <ol className="mt-2">
            {post.changes.map((c) => (
              <li
                className="flex items-baseline justify-between gap-3 border-line border-b py-2 text-sm last:border-b-0"
                key={`${c.detectedAt}-${c.kind}-${c.changedFields.join()}`}
              >
                <span>{changeLabel(c)}</span>
                <time
                  className="whitespace-nowrap text-ink-3 text-xs"
                  dateTime={c.detectedAt}
                  title={fullTime(c.detectedAt)}
                >
                  {relativeTime(c.detectedAt)}
                </time>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

export const POST_TABS = [
  "overview",
  "insights",
  "channels",
  "recommendations",
  "alerts",
  "history",
] as const;
export type PostTab = (typeof POST_TABS)[number];

const TAB_NAMES: Record<PostTab, string> = {
  overview: "Overview",
  insights: "Insights",
  channels: "Channels",
  recommendations: "Recommendations",
  alerts: "Alerts",
  history: "History",
};

/**
 * Tabs with the ARIA tabs pattern: arrow keys, Home and End move between
 * them, and the selection follows focus.
 */
function TabList({
  items,
  selected,
  onSelect,
  idFor,
}: {
  items: readonly PostTab[];
  selected: PostTab;
  onSelect: (tab: PostTab) => void;
  idFor: (tab: PostTab, part: "tab" | "panel") => string;
}) {
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = items.indexOf(selected);
    const next =
      e.key === "ArrowRight"
        ? items[(i + 1) % items.length]
        : e.key === "ArrowLeft"
          ? items[(i - 1 + items.length) % items.length]
          : e.key === "Home"
            ? items[0]
            : e.key === "End"
              ? items.at(-1)
              : undefined;
    if (!next) return;
    e.preventDefault();
    onSelect(next);
    document.getElementById(idFor(next, "tab"))?.focus();
  }
  return (
    <div className="-mx-1 overflow-x-auto px-1 py-1">
      <div
        aria-label="Post details"
        className={cn(tabs, "flex-nowrap")}
        data-tour="post-tabs"
        onKeyDown={onKeyDown}
        role="tablist"
      >
        {items.map((t) => (
          <button
            aria-controls={idFor(t, "panel")}
            aria-selected={t === selected}
            className={cn(tab, "whitespace-nowrap")}
            id={idFor(t, "tab")}
            key={t}
            onClick={() => onSelect(t)}
            role="tab"
            tabIndex={t === selected ? 0 : -1}
            type="button"
          >
            {TAB_NAMES[t]}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Why the forecast is what it is: its drivers and topics, and how the post
 * fits each target country (each opens its own analysis).
 */
function InsightsPanel({
  post,
  forecast: f,
  targetCountries,
}: {
  post: PostDetail;
  forecast: ForecastView | null;
  targetCountries: readonly CountryCode[];
}) {
  const router = useRouter();
  const [country, setCountry] = useState<CountryCode | null>(null);
  const back = () => {
    const code = country;
    setCountry(null);
    requestAnimationFrame(() => document.getElementById(`fit-${code}`)?.focus());
  };
  if (country) {
    return (
      <div className={panel}>
        <section aria-label="Country analysis" className={panelCell}>
          <CountryAnalysis country={country} onBack={back} postId={post.id} />
        </section>
      </div>
    );
  }
  const fit = (
    <section
      aria-label="Trend fit by country"
      className={cn(
        panelCell,
        f && "min-[961px]:col-start-2 min-[961px]:row-span-2 min-[961px]:row-start-1",
      )}
    >
      <h2 className={cn(cardTitle, "mb-1")}>Trend fit by country</h2>
      <CountryFitGrid
        forecast={f}
        onOpen={setCountry}
        onUpdateRequested={() => void router.invalidate()}
        postId={post.id}
        targetCountries={targetCountries}
      />
    </section>
  );
  if (!f) return <div className={panel}>{fit}</div>;
  // Drivers above the map on the left, trend fit down the right; stacked on narrow screens.
  return (
    <div className={cn(panel, "grid-cols-2 max-[960px]:grid-cols-1")}>
      <section aria-label="What drives it" className={cn(panelCell, "min-[961px]:col-start-1")}>
        <h2 className={cn(cardTitle, "mb-3")}>What drives it</h2>
        <Drivers forecast={f} />
        {f.topics.length > 0 && (
          <>
            <h3 className="mt-5 mb-2 font-semibold text-sm">Topics</h3>
            <ul className="flex flex-wrap gap-1.5">
              {f.topics.map((t) => (
                <li className={badge("brand", { dot: false })} key={t}>
                  {t}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
      {fit}
      <section
        aria-label="Where it's trending"
        className={cn(panelCell, "min-[961px]:col-start-1")}
      >
        <CountryMap forecast={f} home={f.matchedTrends[0]?.country ?? null} />
      </section>
    </div>
  );
}

/** What to do before the post goes out: the recommended change, better times and captions. */
function RecommendationsPanel({ post, forecast: f }: { post: PostDetail; forecast: ForecastView }) {
  const rec = recommend(f, post);
  return (
    <div className={cn(panel, "grid-cols-[minmax(0,3fr)_minmax(0,2fr)] max-[960px]:grid-cols-1")}>
      <section aria-label="What would help most" className={panelCell}>
        <h2 className={cn(cardTitle, "mb-3")}>What would help most</h2>
        {rec ? (
          <RecommendationPanel forecast={f} post={post} />
        ) : (
          <p className="text-ink-2 text-sm">
            Nothing to change: the forecast doesn't expect a different time or edit to do noticeably
            better.
          </p>
        )}
      </section>
      <section aria-label="Best times to post" className={panelCell}>
        <BestSlots dueAt={post.dueAt} forecast={f} />
      </section>
      <CaptionIdeas className="col-span-full" flat post={post} />
    </div>
  );
}

export function PostPage({
  post,
  forecast,
  recheck,
  targetCountries,
  tab: requested,
  onTabChange,
}: {
  post: PostDetail;
  forecast: PostForecastResponse;
  recheck: RecheckSettings;
  targetCountries: readonly CountryCode[];
  tab: PostTab;
  onTabChange: (tab: PostTab) => void;
}) {
  useRefreshWhile(forecast.pending);
  useTour("post", true);
  const baseId = useId();
  const channel = post.channel.displayName || post.channel.name;
  const f = forecast.forecast;
  const unsent = post.statusGroup === "draft" || post.statusGroup === "scheduled";
  const when = post.sentAt
    ? { label: "Sent", at: post.sentAt }
    : post.dueAt
      ? { label: "Due", at: post.dueAt }
      : null;
  // Recommendations are for posts still to go out; a link to it otherwise shows the overview.
  const available = POST_TABS.filter(
    (t) =>
      (t !== "recommendations" || (f && unsent && !post.deletedAt)) &&
      (t !== "alerts" || unsent || !!post.alert),
  );
  const selected = available.includes(requested) ? requested : "overview";
  const idFor = (t: PostTab, part: "tab" | "panel") => `${baseId}-${part}-${t}`;
  // Alerts: for posts with a time that hasn't passed (and any post that had one).
  const canAlert = unsent && !post.deletedAt && !!post.dueAt && Date.parse(post.dueAt) > Date.now();
  const [alertView, setAlertView] = useState<AlertView | null>(null);
  const [alertLoaded, setAlertLoaded] = useState(false);
  const [alertDialog, setAlertDialog] = useState(false);
  useEffect(() => {
    let live = true;
    void api
      .postAlert(post.id)
      .then((r) => live && setAlertView(r.alert))
      .catch(() => {})
      .finally(() => live && setAlertLoaded(true));
    return () => {
      live = false;
    };
  }, [post.id]);
  const liveAlert = alertView && alertView.status !== "ended" ? alertView : null;
  return (
    <>
      <Link className="mb-3 inline-flex text-ink-2 text-sm" to="/posts">
        ← All posts
      </Link>

      {/* One gap size for the whole page: 16px between every section and card. */}
      <div className="flex flex-col gap-4">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <ChannelAvatar badge channel={post.channel} size={44} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-bold font-display text-[28px] text-pitch leading-tight tracking-[-0.02em]">
              {channel}
            </h1>
            <p className="flex flex-wrap gap-x-3 text-ink-2 text-sm">
              <span>{serviceName(post.service)}</span>
              {when && (
                <span>
                  {when.label}{" "}
                  <time dateTime={when.at} title={fullTime(when.at)}>
                    {postTime(when.at)}
                  </time>
                </span>
              )}
            </p>
          </div>
          <StatusPill status={post.status} />
          {alertLoaded &&
            (liveAlert ? (
              <button
                className={button({ variant: "secondary", size: "sm" })}
                onClick={() => onTabChange("alerts")}
                type="button"
              >
                Alert{liveAlert.lastScore !== null ? ` · ${liveAlert.lastScore}` : ""}
              </button>
            ) : (
              canAlert && (
                <button
                  className={button({ variant: "primary", size: "sm" })}
                  onClick={() => setAlertDialog(true)}
                  type="button"
                >
                  Create alert
                </button>
              )
            ))}
          {post.externalLink && (
            <a
              className={button({ variant: "secondary", size: "sm" })}
              href={post.externalLink}
              rel="noreferrer"
              target="_blank"
            >
              View on {serviceName(post.service)}
            </a>
          )}
        </header>

        {post.deletedAt && (
          <div className={alert("neutral", { compact: true })}>
            This post was deleted in Buffer {relativeTime(post.deletedAt)}.
          </div>
        )}
        {f?.sensitive && <SensitiveFlag forecast={f} />}

        <PrePublishStrip data={forecast} post={post} settings={recheck} />

        <GrowthCards data={forecast} />

        <TabList idFor={idFor} items={available} onSelect={onTabChange} selected={selected} />
        <div
          aria-labelledby={idFor(selected, "tab")}
          className="min-w-0"
          id={idFor(selected, "panel")}
          role="tabpanel"
        >
          {selected === "overview" && (
            <div className={cn(panel, "grid-cols-[minmax(0,1fr)_380px] max-[1023px]:grid-cols-1")}>
              <ForecastsSection data={forecast} flat post={post} showRecommendation={false} />
              <section aria-label="This post" className={panelCell}>
                <h2 className={cn(cardTitle, "mb-3")}>Post</h2>
                <PostContent post={post} />
              </section>
            </div>
          )}
          {selected === "insights" && (
            <InsightsPanel forecast={f} post={post} targetCountries={targetCountries} />
          )}
          {selected === "channels" && (
            <div className={panel}>
              <section aria-label="Channel performance" className={panelCell}>
                <ChannelBreakdown postId={post.id} />
              </section>
            </div>
          )}
          {selected === "recommendations" && f && <RecommendationsPanel forecast={f} post={post} />}
          {selected === "alerts" && (
            <AlertPanel
              alert={alertView}
              canCreate={canAlert}
              onChanged={setAlertView}
              onCreate={() => setAlertDialog(true)}
              onEdit={() => setAlertDialog(true)}
            />
          )}
          {selected === "history" && (
            <div className={cn(panel, "max-w-[720px]")}>
              <section className={panelCell}>
                <Timeline post={post} />
              </section>
            </div>
          )}
        </div>
      </div>
      <CreateAlertDialog
        existing={liveAlert}
        onClose={() => setAlertDialog(false)}
        onSaved={(a) => {
          setAlertView(a);
          setAlertDialog(false);
          onTabChange("alerts");
        }}
        open={alertDialog}
        postId={post.id}
        targetCountries={[...targetCountries]}
      />
    </>
  );
}
