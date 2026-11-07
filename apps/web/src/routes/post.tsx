import type { PostForecastResponse } from "@surge/shared/forecasts";
import type { PostDetail } from "@surge/shared/posts";
import type { RecheckSettings } from "@surge/shared/preferences";
import { alert, badge, button, card, cardTitle } from "@surge/ui";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { CaptionIdeas } from "@/components/CaptionIdeas";
import { ForecastsSection, PrePublishStrip } from "@/components/ForecastTools";
import { BestSlots, CountryMap, Drivers, SensitiveFlag } from "@/components/forecast";
import { GrowthCards } from "@/components/GrowthCards";
import { ChannelAvatar, StatusPill } from "@/components/posts";
import { useTour } from "@/components/Tour";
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

export function PostPage({
  post,
  forecast,
  recheck,
}: {
  post: PostDetail;
  forecast: PostForecastResponse;
  recheck: RecheckSettings;
}) {
  useRefreshWhile(forecast.pending);
  useTour("post", true);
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

        <div className="grid grid-cols-[minmax(0,1fr)_380px] items-start gap-4 max-[1023px]:grid-cols-1">
          <div className="flex min-w-0 flex-col gap-4">
            <ForecastsSection data={forecast} post={post} />
            {f && unsent && !post.deletedAt && <CaptionIdeas post={post} />}
          </div>
          {/* Everything else about the post, in one column that stays in view. */}
          <aside
            aria-label="Overview"
            className={cn(
              card({ flush: true }),
              "sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto max-[1023px]:static max-[1023px]:max-h-none",
            )}
          >
            <h2 className={cn(cardTitle, "px-5 pt-4 pb-1")}>Overview</h2>
            <div className="flex flex-col divide-y divide-line [&>*]:px-5 [&>*]:py-4">
              <PostContent post={post} />
              <Timeline post={post} />
              {f && (
                <section aria-label="What drives it">
                  <h3 className="mb-2 font-semibold text-sm">What drives it</h3>
                  <Drivers forecast={f} />
                </section>
              )}
              {f && unsent && (
                <div>
                  <BestSlots dueAt={post.dueAt} forecast={f} />
                </div>
              )}
              {f && !unsent && f.topics.length > 0 && (
                <section>
                  <h3 className="mb-2 font-semibold text-sm">Topics</h3>
                  <ul className="flex flex-wrap gap-1.5">
                    {f.topics.map((t) => (
                      <li className={badge("brand", { dot: false })} key={t}>
                        {t}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {f && (
                <div>
                  <CountryMap forecast={f} home={f.matchedTrends[0]?.country ?? null} />
                </div>
              )}
            </div>
          </aside>
        </div>
      </div>
    </>
  );
}
