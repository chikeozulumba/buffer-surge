import type { PostForecastResponse } from "@surge/shared/forecasts";
import type { PostDetail } from "@surge/shared/posts";
import { alert, badge, button, card, cardTitle } from "@surge/ui";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import {
  ActualSummary,
  BestSlots,
  CountryMap,
  Drivers,
  ForecastChart,
  ForecastMeta,
  PrePublishCheck,
  SensitiveFlag,
} from "@/components/forecast";
import { GrowthCards } from "@/components/GrowthCards";
import { ChannelAvatar, StatusPill } from "@/components/posts";
import { EmptyState, Spinner } from "@/components/ui";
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
    <section aria-label="Post" className={cn(card(), "flex flex-col gap-3")}>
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
    <section aria-label="Timeline" className={cn(card(), "flex flex-col gap-4")}>
      <dl className="grid grid-cols-3 gap-3 max-[420px]:grid-cols-1">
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

/** The forecast chart card: title, explanation, band chart, result (sent), method. */
function ForecastCard({ post, data }: { post: PostDetail; data: PostForecastResponse }) {
  const { forecast } = data;
  if (!forecast) {
    return (
      <section className={card()}>
        <h2 className={cardTitle}>Forecast</h2>
        {data.pending ? (
          <EmptyState title="Forecast on its way">
            Forecast is working out this post's first 7 days, with what drives it and the best times
            to post. This usually takes under a minute.
          </EmptyState>
        ) : (
          <EmptyState title="No forecast">
            This post went out before Forecast was following it, so there's nothing to compare.
          </EmptyState>
        )}
      </section>
    );
  }
  const sent = post.statusGroup === "sent";
  return (
    <section className={cn(card(), "flex flex-col gap-3")}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={cn(cardTitle, "mr-auto")}>
          {sent ? "Forecast vs actual" : "7-day forecast"}
        </h2>
        {forecast.method === "service-prior" && (
          <span className={badge("neutral", { dot: false })}>First estimate</span>
        )}
        {data.pending && (
          <span className="inline-flex items-center gap-1.5 text-ink-3 text-xs">
            <Spinner /> Updating for your latest edits
          </span>
        )}
      </div>
      <p className="max-w-[72ch] text-ink-2">{forecast.explanation}</p>
      <ForecastChart actual={data.actual} forecast={forecast} />
      {sent && <ActualSummary actual={data.actual} forecast={forecast} />}
      <ForecastMeta forecast={forecast} />
    </section>
  );
}

export function PostPage({ post, forecast }: { post: PostDetail; forecast: PostForecastResponse }) {
  useRefreshWhile(forecast.pending);
  const channel = post.channel.displayName || post.channel.name;
  const f = forecast.forecast;
  const unsent = post.statusGroup === "draft" || post.statusGroup === "scheduled";
  const when = post.sentAt
    ? { label: "Sent", at: post.sentAt }
    : post.dueAt
      ? { label: "Due", at: post.dueAt }
      : null;
  return (
    <>
      <Link className="mb-3 inline-flex text-ink-2 text-sm" to="/posts">
        ← All posts
      </Link>

      <header className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-3">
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
        <div className={cn(alert("neutral", { compact: true }), "mb-5")}>
          This post was deleted in Buffer {relativeTime(post.deletedAt)}.
        </div>
      )}
      {f && (
        <div className="mb-5 empty:hidden">
          <SensitiveFlag forecast={f} />
        </div>
      )}

      <GrowthCards data={forecast} />

      <div className="grid grid-cols-12 items-start gap-4">
        <div className="col-span-8 min-w-0 max-[1023px]:col-span-12">
          <ForecastCard data={forecast} post={post} />
        </div>
        <div className="col-span-4 flex min-w-0 flex-col gap-4 max-[1023px]:col-span-12">
          <PostContent post={post} />
          {(forecast.recheck || forecast.recheckAt) && (
            <div className={card()}>
              <PrePublishCheck data={forecast} />
            </div>
          )}
          <Timeline post={post} />
        </div>

        {f && (
          <>
            <section
              aria-label="What drives it"
              className={cn(card(), "col-span-4 self-stretch max-[1023px]:col-span-12")}
            >
              <h3 className="mb-3 font-semibold text-sm">What drives it</h3>
              <Drivers forecast={f} />
            </section>
            <div className={cn(card(), "col-span-4 self-stretch max-[1023px]:col-span-12")}>
              {unsent ? (
                <BestSlots dueAt={post.dueAt} forecast={f} />
              ) : (
                <section>
                  <h3 className="mb-2 font-semibold text-sm">Topics</h3>
                  {f.topics.length ? (
                    <ul className="flex flex-wrap gap-1.5">
                      {f.topics.map((t) => (
                        <li className={badge("brand", { dot: false })} key={t}>
                          {t}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-ink-3 text-sm">No topics found.</p>
                  )}
                </section>
              )}
            </div>
            <div className={cn(card(), "col-span-4 self-stretch max-[1023px]:col-span-12")}>
              <CountryMap forecast={f} home={f.matchedTrends[0]?.country ?? null} />
            </div>
          </>
        )}
      </div>
    </>
  );
}
