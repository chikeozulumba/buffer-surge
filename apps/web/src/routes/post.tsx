import type { PostForecastResponse } from "@surge/shared/forecasts";
import type { PostDetail } from "@surge/shared/posts";
import { alert, badge, card, cardHead, cardTitle } from "@surge/ui";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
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

function ForecastSection({ post, data }: { post: PostDetail; data: PostForecastResponse }) {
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
  const unsent = post.statusGroup === "draft" || post.statusGroup === "scheduled";
  return (
    <>
      <SensitiveFlag forecast={forecast} />
      <section className={card()}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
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
        <p className="mb-4 text-ink-2">{forecast.explanation}</p>
        <ForecastChart actual={data.actual} forecast={forecast} />
        {sent && (
          <div className="mt-4">
            <ActualSummary actual={data.actual} forecast={forecast} />
          </div>
        )}
        <div className="mt-5 grid gap-5 border-line border-t pt-5 sm:grid-cols-2">
          <section>
            <h3 className="mb-2 font-semibold text-sm">What drives it</h3>
            <Drivers forecast={forecast} />
          </section>
          {unsent && <BestSlots dueAt={post.dueAt} forecast={forecast} />}
        </div>
        <div className="mt-5 border-line border-t pt-5">
          <CountryMap forecast={forecast} home={forecast.matchedTrends[0]?.country ?? null} />
        </div>
        <div className="mt-5">
          <ForecastMeta forecast={forecast} />
        </div>
      </section>
    </>
  );
}

export function PostPage({ post, forecast }: { post: PostDetail; forecast: PostForecastResponse }) {
  useRefreshWhile(forecast.pending);
  const channel = post.channel.displayName || post.channel.name;
  return (
    <>
      <Link className="mb-4 inline-flex text-ink-2 text-sm" to="/posts">
        ← All posts
      </Link>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <ChannelAvatar channel={post.channel} size={44} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-bold font-display text-[26px] text-pitch leading-tight tracking-[-0.02em]">
            {channel}
          </h1>
          <p className="text-ink-2 text-sm">{serviceName(post.service)}</p>
        </div>
        <StatusPill status={post.status} />
      </div>

      {post.deletedAt && (
        <div className={cn(alert("neutral", { compact: true }), "mb-5")}>
          This post was deleted in Buffer {relativeTime(post.deletedAt)}.
        </div>
      )}

      <GrowthCards data={forecast} />

      <div className="grid grid-cols-[minmax(0,1fr)_300px] items-start gap-5 max-[900px]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-5">
          <section className={card()}>
            <p className="whitespace-pre-wrap break-words text-base leading-relaxed">
              {post.text.trim() || <span className="text-ink-3">No text</span>}
            </p>
            {post.assets.length > 0 && (
              <ul aria-label="Attachments" className="mt-4 flex flex-wrap gap-2">
                {post.assets.map((a) => (
                  <li key={a.source}>
                    {a.thumbnail ? (
                      <img
                        alt=""
                        className="size-24 rounded-tile border border-line object-cover"
                        height={96}
                        loading="lazy"
                        src={a.thumbnail}
                        width={96}
                      />
                    ) : (
                      <span className={badge("neutral", { dot: false })}>{a.mimeType}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {post.tags.length > 0 && (
              <ul aria-label="Tags" className="mt-4 flex flex-wrap gap-1.5">
                {post.tags.map((t) => (
                  <li className={badge("brand", { dot: false })} key={t.id}>
                    {t.name}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <ForecastSection data={forecast} post={post} />
        </div>

        <aside className="flex flex-col gap-5">
          {(forecast.recheck || forecast.recheckAt) && (
            <div className={card()}>
              <PrePublishCheck data={forecast} />
            </div>
          )}
          <section className={card()}>
            <dl className="grid gap-3.5">
              <Fact label="Due">
                <When iso={post.dueAt} />
              </Fact>
              <Fact label="Sent">
                <When iso={post.sentAt} />
              </Fact>
              <Fact label="Created in Buffer">
                <When iso={post.createdAt} />
              </Fact>
              {post.externalLink && (
                <Fact label="Published post">
                  <a href={post.externalLink} rel="noreferrer" target="_blank">
                    View on {serviceName(post.service)}
                  </a>
                </Fact>
              )}
            </dl>
          </section>

          {post.changes.length > 0 && (
            <section className={card({ flush: true })}>
              <div className={cardHead}>
                <h2 className={cardTitle}>History</h2>
              </div>
              <ol className="px-6 py-3">
                {post.changes.map((c) => (
                  <li
                    className="flex items-baseline justify-between gap-3 border-line border-b py-2.5 text-sm last:border-b-0"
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
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
