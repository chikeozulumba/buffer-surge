import type { alertsResponse } from "@surge/shared/alerts";
import { card } from "@surge/ui";
import { Link } from "@tanstack/react-router";
import type { z } from "zod";
import { AlertPill } from "@/components/alerts/AlertPill";
import { StateView } from "@/components/StateView";
import { PageHeader } from "@/components/ui";
import { fullTime, postTime, relativeTime, serviceName } from "@/lib/format";

type Data = z.infer<typeof alertsResponse>;

/** Every alert on the account: its post, state, score and when it last fired. */
export function AlertsPage({ data }: { data: Data }) {
  return (
    <>
      <PageHeader
        description="Alerts watch the trends around your scheduled posts and tell you when to post. Create one from a post's page."
        title="Alerts"
      />
      <div className={card({ flush: true })}>
        {data.alerts.length ? (
          <ul aria-label="Alerts">
            {data.alerts.map((a) => (
              <li className="border-line border-b last:border-b-0" key={a.id}>
                <Link
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 text-ink no-underline hover:bg-fill/60 hover:no-underline max-[640px]:px-4"
                  params={{ id: a.postId }}
                  search={{ tab: "alerts" }}
                  to="/posts/$id"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-pitch">{a.preview || "No text"}</p>
                    <p className="truncate text-ink-3 text-sm">
                      {a.channel}, {serviceName(a.service)}
                      {a.dueAt && (
                        <>
                          {" · due "}
                          <time dateTime={a.dueAt} title={fullTime(a.dueAt)}>
                            {postTime(a.dueAt)}
                          </time>
                        </>
                      )}
                      {a.summary.topKeyword && ` · “${a.summary.topKeyword}”`}
                    </p>
                  </div>
                  {a.summary.firedAt && (
                    <span className="text-ink-3 text-xs">
                      fired {relativeTime(a.summary.firedAt)}
                    </span>
                  )}
                  <AlertPill alert={a.summary} />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <StateView art="no-trends" title="No alerts yet">
            Open a scheduled post and choose Create alert. Forecast then watches the trends for its
            keywords and tells you when to post.
          </StateView>
        )}
      </div>
    </>
  );
}
