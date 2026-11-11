import type { CountryCode } from "@surge/shared/countries";
import type {
  ChannelSummary,
  PostStatusGroup,
  PostSummary,
  PostsResponse,
  SyncStatusResponse,
} from "@surge/shared/posts";
import { alert, button, card, input } from "@surge/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BufferSignInButton } from "@/components/BufferSignIn";
import { PostSummaryDialog } from "@/components/PostSummary";
import { groupForecast, groupPosts, PostCard, rangeScale } from "@/components/posts";
import { StateView } from "@/components/StateView";
import { SyncButton } from "@/components/SyncButton";
import { useTour } from "@/components/Tour";
import { PageHeader, Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export type PostsSearch = {
  status?: PostStatusGroup | undefined;
  channel?: string | undefined;
  /** The post whose summary is open in a modal. */
  post?: string | undefined;
  /** Only posts with a live alert. */
  alerts?: boolean | undefined;
};

export type PostsData = {
  page: PostsResponse;
  channels: ChannelSummary[];
  sync: SyncStatusResponse;
};

export async function loadPosts(search: Omit<PostsSearch, "post">): Promise<PostsData> {
  const [page, { channels }, sync] = await Promise.all([
    api.posts({
      status: search.status,
      channelId: search.channel,
      alerts: search.alerts ? "1" : undefined,
    }),
    api.channels(),
    api.syncStatus(),
  ]);
  return { page, channels, sync };
}

const STATUSES: { status: PostStatusGroup | undefined; label: string }[] = [
  { status: undefined, label: "All posts" },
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

export function PostsPage({
  data,
  search,
  targetCountries,
}: {
  data: PostsData;
  search: PostsSearch;
  targetCountries: CountryCode[];
}) {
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
      const next = await api.posts({
        status: search.status,
        channelId: search.channel,
        alerts: search.alerts ? "1" : undefined,
        cursor,
      });
      setPosts((prev) => [...prev, ...next.posts]);
      setCursor(next.nextCursor);
    } catch {
      toast.error("Couldn't load more posts", { description: "Try again in a moment." });
    } finally {
      setLoadingMore(false);
    }
  }

  const empty = EMPTY[search.status ?? "all"] ?? EMPTY.all;
  // The same post on several channels shows as one card.
  const groups = groupPosts(posts);
  // ?post=… opens that post's summary in a modal.
  const openGroup = search.post
    ? groups.find((g) => g.some((p) => p.id === search.post))
    : undefined;
  const open = openGroup?.find((p) => p.id === search.post);
  const closeSummary = () =>
    void navigate({
      to: "/posts",
      search: (prev: PostsSearch) => ({ ...prev, post: undefined }),
      replace: true,
      resetScroll: false,
    });
  // One scale for every range bar in the grid.
  const scale = rangeScale(groups.map((g) => ({ forecast: groupForecast(g) })));
  // The tour points at real rows, so it waits until there are some.
  useTour("posts", posts.length > 0);
  const firstSync = sync.status === "pending" && !sync.lastSucceededAt;

  return (
    <>
      <PageHeader
        actions={
          <Link className={button({ size: "sm", variant: "secondary" })} to="/accuracy">
            Forecast accuracy
          </Link>
        }
        description={<SyncLine sync={sync} />}
        title="Posts"
      />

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

      <div className="mb-4 flex flex-wrap items-center gap-2" data-tour="filters">
        <label className="flex items-center gap-2 text-ink-2 text-sm">
          <span className="sr-only">Status</span>
          <select
            className={cn(input({ size: "sm" }), "w-auto min-w-[170px] pr-8")}
            onChange={(e) =>
              void navigate({
                to: "/posts",
                search: (prev: PostsSearch) => ({
                  ...prev,
                  status: (e.target.value || undefined) as PostStatusGroup | undefined,
                  post: undefined,
                }),
              })
            }
            value={search.status ?? ""}
          >
            {STATUSES.map((t) => (
              <option key={t.label} value={t.status ?? ""}>
                {t.label} ({page.counts[t.status ?? "all"]})
              </option>
            ))}
          </select>
        </label>
        {channels.length > 1 && (
          <label className="flex items-center gap-2 text-ink-2 text-sm">
            <span className="sr-only">Channel</span>
            <select
              className={cn(input({ size: "sm" }), "w-auto min-w-[180px] pr-8")}
              onChange={(e) =>
                void navigate({
                  to: "/posts",
                  search: (prev: PostsSearch) => ({
                    ...prev,
                    channel: e.target.value || undefined,
                    post: undefined,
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
        <button
          aria-pressed={search.alerts === true}
          className={cn(
            "h-8 rounded-full px-3.5 font-semibold text-sm transition-colors",
            search.alerts ? "bg-highlight text-pitch" : "bg-fill text-ink-2 hover:bg-fill-hover",
          )}
          onClick={() =>
            void navigate({
              to: "/posts",
              search: (prev: PostsSearch) => ({
                ...prev,
                alerts: prev.alerts ? undefined : true,
                post: undefined,
              }),
            })
          }
          type="button"
        >
          With alerts
        </button>
        {sync.status !== "reauth_required" && <SyncButton lastSucceededAt={sync.lastSucceededAt} />}
      </div>

      <div className="min-w-0">
        {posts.length ? (
          <ul
            aria-label="Posts"
            className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,290px),1fr))] gap-4"
            data-tour="post-list"
          >
            {groups.map((g) => (
              <PostCard group={g} key={g[0]?.id} scale={scale} />
            ))}
          </ul>
        ) : (
          <div className={card({ flush: true })}>
            {sync.status === "reauth_required" ? (
              <StateView
                actions={<BufferSignInButton redirectTo="/posts" />}
                art="reconnect"
                title="Reconnect Buffer to see your posts"
              >
                Buffer stopped accepting Forecast's access. Sign in with Buffer again; Forecast
                still only reads your posts.
              </StateView>
            ) : firstSync ? (
              <StateView art="syncing" title="Fetching your posts">
                <span className="inline-flex items-center gap-2">
                  <Spinner /> This takes a minute or two. Drafts, scheduled and sent posts will
                  appear here.
                </span>
              </StateView>
            ) : search.status || search.channel ? (
              <StateView
                actions={
                  <Link className={button()} search={{}} to="/posts">
                    Show all posts
                  </Link>
                }
                art="no-posts"
                title={empty?.title ?? "No posts"}
              >
                {empty?.body}
              </StateView>
            ) : (
              <StateView
                actions={<SyncButton lastSucceededAt={sync.lastSucceededAt} />}
                art="no-posts"
                title={empty?.title ?? "No posts yet"}
              >
                {empty?.body}
              </StateView>
            )}
          </div>
        )}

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
      </div>

      {open && openGroup && (
        <PostSummaryDialog
          channels={openGroup}
          onClose={closeSummary}
          post={open}
          targetCountries={targetCountries}
        />
      )}
    </>
  );
}
