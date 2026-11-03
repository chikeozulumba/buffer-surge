import type { PostDetail } from "@surge/shared/posts";
import { alert, badge, card, cardHead, cardTitle } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ChannelAvatar, StatusPill } from "@/components/posts";
import { EmptyState } from "@/components/ui";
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

export function PostPage({ post }: { post: PostDetail }) {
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

          <section className={card()}>
            <h2 className={cardTitle}>Forecast</h2>
            <EmptyState title="Forecast on its way">
              Surge will forecast this post's first 7 days here, with what drives it and the best
              times to post.
            </EmptyState>
          </section>
        </div>

        <aside className="flex flex-col gap-5">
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
