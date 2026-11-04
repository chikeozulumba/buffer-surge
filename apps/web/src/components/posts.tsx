import type { ChannelSummary, PostSummary } from "@surge/shared/posts";
import { pill, type Tone } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { postTime, postWhen, serviceName } from "@/lib/format";
import { useMediaQuery } from "@/lib/use-media-query";
import { cn } from "@/lib/utils";

const STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  needs_approval: { label: "Needs approval", tone: "warn" },
  scheduled: { label: "Scheduled", tone: "brand" },
  sending: { label: "Sending", tone: "brand" },
  sent: { label: "Sent", tone: "success" },
  error: { label: "Failed", tone: "danger" },
};

export function StatusPill({ status }: { status: string }) {
  const s = STATUS[status] ?? { label: status.replaceAll("_", " "), tone: "neutral" as const };
  return <span className={pill(s.tone, { live: status === "sending" })}>{s.label}</span>;
}

export function ChannelAvatar({
  channel,
  size = 36,
}: {
  channel: Pick<ChannelSummary, "avatar" | "name" | "service">;
  size?: 28 | 36 | 44;
}) {
  const box = size === 28 ? "size-7" : size === 44 ? "size-11" : "size-9";
  if (channel.avatar) {
    return (
      <img
        alt=""
        className={cn(box, "flex-none rounded-full border border-line bg-canvas object-cover")}
        height={size}
        loading="lazy"
        src={channel.avatar}
        width={size}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        box,
        "grid flex-none place-items-center rounded-full bg-highlight font-bold text-primary text-xs",
      )}
    >
      {(channel.name || channel.service).slice(0, 1).toUpperCase()}
    </span>
  );
}

const channelLabel = (c: ChannelSummary) => c.displayName || c.name;

function mediaLabel(n: number) {
  if (!n) return null;
  return n === 1 ? "1 attachment" : `${n} attachments`;
}

/**
 * One post in the list. On wide screens the row selects the post for the
 * summary panel; on narrow ones it opens the post's page.
 */
export function PostRow({ post, selected = false }: { post: PostSummary; selected?: boolean }) {
  const when = postWhen(post);
  const meta = [channelLabel(post.channel), serviceName(post.service), mediaLabel(post.assetCount)]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="border-line border-b last:border-b-0">
      <PostLink
        className={cn(
          "grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3.5 px-6 py-4 text-ink no-underline transition-colors hover:bg-canvas hover:no-underline focus-visible:bg-canvas max-[640px]:grid-cols-[auto_minmax(0,1fr)] max-[640px]:px-4",
          selected &&
            "bg-highlight/60 shadow-[inset_3px_0_0_var(--color-primary)] hover:bg-highlight/60",
        )}
        id={post.id}
        selected={selected}
      >
        <ChannelAvatar channel={post.channel} />
        <div className="min-w-0">
          <p className="line-clamp-2 whitespace-pre-line break-words text-base">
            {post.text.trim() || <span className="text-ink-3">No text</span>}
          </p>
          <p className="mt-1 truncate text-ink-3 text-sm">{meta}</p>
          {/* Phones: status and time move under the text. */}
          <div className="mt-2 hidden items-center gap-2 text-ink-2 text-sm max-[640px]:flex">
            <StatusPill status={post.status} />
            <span>
              {when.label} {postTime(when.at)}
            </span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1.5 max-[640px]:hidden">
          <StatusPill status={post.status} />
          <span className="whitespace-nowrap text-ink-2 text-sm tabular-nums">
            {when.label} {postTime(when.at)}
          </span>
        </div>
        {post.thumbnail && (
          <img
            alt=""
            className="col-start-2 mt-3 size-16 rounded-tile border border-line object-cover max-[640px]:size-14"
            height={64}
            loading="lazy"
            src={post.thumbnail}
            width={64}
          />
        )}
      </PostLink>
    </li>
  );
}

/**
 * Wide screens: select the post for the summary panel (?post=…, same page).
 * Narrow screens, where there's no panel: open the post's page.
 */
function PostLink({
  id,
  selected,
  className,
  children,
}: {
  id: string;
  selected: boolean;
  className: string;
  children: ReactNode;
}) {
  const wide = useMediaQuery("(min-width: 1024px)");
  if (!wide) {
    return (
      <Link className={className} params={{ id }} to="/posts/$id">
        {children}
      </Link>
    );
  }
  return (
    <Link
      aria-current={selected ? "true" : undefined}
      className={className}
      replace
      resetScroll={false}
      search={(prev: Record<string, unknown>) => ({ ...prev, post: id })}
      to="/posts"
    >
      {children}
    </Link>
  );
}
