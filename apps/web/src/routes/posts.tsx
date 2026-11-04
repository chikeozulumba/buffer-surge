import type {
  ChannelSummary,
  PostStatusGroup,
  PostSummary,
  PostsResponse,
  SyncStatusResponse,
} from "@surge/shared/posts";
import { alert, button, card, input, tab, tabs } from "@surge/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BufferSignInButton } from "@/components/BufferSignIn";
import { PostRow } from "@/components/posts";
import { EmptyState, PageHeader, Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export type PostsSearch = { status?: PostStatusGroup | undefined; channel?: string | undefined };

export type PostsData = {
  page: PostsResponse;
  channels: ChannelSummary[];
  sync: SyncStatusResponse;
};

export async function loadPosts(search: PostsSearch): Promise<PostsData> {
  const [page, { channels }, sync] = await Promise.all([
    api.posts({ status: search.status, channelId: search.channel }),
    api.channels(),
    api.syncStatus(),
  ]);
  return { page, channels, sync };
}

const TABS: { status: PostStatusGroup | undefined; label: string }[] = [
  { status: undefined, label: "All" },
  { status: "draft", label: "Drafts" },
  { status: "scheduled", label: "Scheduled" },
  { status: "sent", label: "Sent" },
  { status: "error", label: "Failed" },
];

const EMPTY: Record<string, { title: string; body: string }> = {
  all: {
    title: "No posts yet",
    body: "Posts you draft or schedule in Buffer show up here within 15 minutes.",
  },
  draft: { title: "No drafts", body: "Drafts and posts awaiting approval in Buffer appear here." },
  scheduled: { title: "Nothing scheduled", body: "Posts queued in Buffer appear here." },
  sent: { title: "Nothing sent yet", body: "Posts Buffer has published appear here." },
  error: { title: "No failed posts", body: "Posts Buffer couldn't publish would appear here." },
};

function SyncLine({ sync }: { sync: SyncStatusResponse }) {
  if (sync.status === "pending" && !sync.lastSucceededAt) {
    return (
      <span className="inline-flex items-center gap-2">
        <Spinner /> Reading your posts from Buffer for the first time…
      </span>
    );
  }
  if (!sync.lastSucceededAt) return <>Synced from Buffer every 15 minutes.</>;
  return (
    <>
      Synced from Buffer {relativeTime(sync.lastSucceededAt)}. Forecast only reads your posts; it
      never changes them.
    </>
  );
}

export function PostsPage({ data, search }: { data: PostsData; search: PostsSearch }) {
  const navigate = useNavigate();
  const { page, channels, sync } = data;
  const [posts, setPosts] = useState<PostSummary[]>(page.posts);
  const [cursor, setCursor] = useState(page.nextCursor);
  const [loadingMore, setLoadingMore] = useState(false);

  // New filters or a refetch: start the list over from the loader's page.
  useEffect(() => {
    setPosts(page.posts);
    setCursor(page.nextCursor);
  }, [page]);

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const next = await api.posts({ status: search.status, channelId: search.channel, cursor });
      setPosts((prev) => [...prev, ...next.posts]);
      setCursor(next.nextCursor);
    } catch {
      toast.error("Couldn't load more posts", { description: "Try again in a moment." });
    } finally {
      setLoadingMore(false);
    }
  }

  const empty = EMPTY[search.status ?? "all"] ?? EMPTY.all;
  const firstSync = sync.status === "pending" && !sync.lastSucceededAt;

  return (
    <>
      <PageHeader description={<SyncLine sync={sync} />} title="Posts" />

      {sync.status === "reauth_required" && (
        <div className={cn(alert("warn"), "mb-5 flex flex-wrap items-center gap-x-4 gap-y-3")}>
          <div className="min-w-[24ch] flex-1">
            <p className="font-semibold">Reconnect Buffer to keep posts up to date</p>
            <p className="text-sm">
              Buffer stopped accepting Forecast's access, so new and edited posts aren't coming
              through. Sign in with Buffer again to reconnect.
            </p>
          </div>
          <div className="w-full max-w-[260px]">
            <BufferSignInButton redirectTo="/posts" />
          </div>
        </div>
      )}
      {sync.status === "error" && sync.lastError && (
        <div className={cn(alert("neutral", { compact: true }), "mb-5")}>{sync.lastError}</div>
      )}

      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <nav aria-label="Post status" className={cn(tabs, "min-w-0 overflow-x-auto")}>
          {TABS.map((t) => {
            const count = page.counts[t.status ?? "all"];
            return (
              <Link
                // Exact match on path and search: "All" is active only with no status filter.
                activeOptions={{ exact: true }}
                className={cn(tab, "whitespace-nowrap")}
                key={t.label}
                search={(prev: PostsSearch) => ({ ...prev, status: t.status })}
                to="/posts"
              >
                {t.label}
                <span className="ml-1.5 font-normal text-ink-3 tabular-nums">{count}</span>
              </Link>
            );
          })}
        </nav>

        {channels.length > 1 && (
          <label className="flex items-center gap-2 text-ink-2 text-sm">
            <span className="max-[640px]:sr-only">Channel</span>
            <select
              className={cn(input({ size: "sm" }), "w-auto min-w-[180px] pr-8")}
              onChange={(e) =>
                void navigate({
                  to: "/posts",
                  search: (prev: PostsSearch) => ({
                    ...prev,
                    channel: e.target.value || undefined,
                  }),
                })
              }
              value={search.channel ?? ""}
            >
              <option value="">All channels</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.displayName || c.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className={card({ flush: true })}>
        {posts.length ? (
          <ul aria-label="Posts">
            {posts.map((p) => (
              <PostRow key={p.id} post={p} />
            ))}
          </ul>
        ) : firstSync ? (
          <EmptyState title="Fetching your posts">
            This takes a minute or two. Drafts, scheduled and sent posts will appear here.
          </EmptyState>
        ) : (
          <EmptyState title={empty?.title ?? ""}>{empty?.body}</EmptyState>
        )}
      </div>

      {cursor && (
        <div className="mt-5 flex justify-center">
          <button
            className={button({ variant: "secondary" })}
            disabled={loadingMore}
            onClick={loadMore}
            type="button"
          >
            {loadingMore ? <Spinner /> : "Show more"}
          </button>
        </div>
      )}
    </>
  );
}
