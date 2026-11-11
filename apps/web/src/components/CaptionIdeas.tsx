import { Copy01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  CAPTION_REQUESTS_PER_DAY,
  type CaptionSet,
  type CaptionVariant,
} from "@surge/shared/captions";
import type { PostDetail } from "@surge/shared/posts";
import { badge, button, card, cardTitle, panelCell } from "@surge/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { compact, metricName, relativeTime, serviceName, signedPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { IconWarning } from "./icons";
import { StateView } from "./StateView";
import { Spinner } from "./ui";
import { toast } from "./ui/sonner";

/** Buffer has no link to a single post, so copying opens Buffer's publishing app. */
const BUFFER_APP = "https://publish.buffer.com/";

export const CAPTIONS_ID = "caption-ideas";

function requestError(err: unknown) {
  if (err instanceof ApiError && err.status === 429) {
    return `You've asked for caption ideas ${CAPTION_REQUESTS_PER_DAY} times today. Try again tomorrow.`;
  }
  if (err instanceof ApiError && err.status === 409) {
    return "Caption ideas are for posts that haven't gone out yet and have a forecast.";
  }
  return "Try again in a moment.";
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Caption copied", {
      description: "Paste it over the post's text in Buffer. Forecast updates after it syncs.",
      action: {
        label: "Open Buffer",
        onClick: () => window.open(BUFFER_APP, "_blank", "noopener,noreferrer"),
      },
    });
  } catch {
    toast.error("Couldn't copy the caption", {
      description: "Select the text and copy it yourself.",
    });
  }
}

function Idea({ idea, metric, best }: { idea: CaptionVariant; metric: string; best: boolean }) {
  return (
    <li
      className={cn("flex flex-col gap-3 rounded-tile p-4", best ? "bg-highlight/60" : "bg-fill")}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="mr-auto font-semibold text-pitch text-sm">{idea.angle}</h3>
        <span
          className={cn(
            "font-semibold text-sm tabular-nums",
            idea.lift >= 0.01 ? "text-success" : "text-ink-2",
          )}
        >
          {signedPercent(idea.lift)} {metricName(metric)}
        </span>
        <span className="text-ink-3 text-xs tabular-nums">about {compact(idea.p50)} by day 7</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-ink text-sm leading-relaxed">
        {idea.text}
      </p>
      {idea.sensitive && (
        <p className="flex items-center gap-1.5 text-warn text-xs">
          <IconWarning size={14} />
          {idea.sensitiveReason ?? "Still touches a sensitive moment"}. Check the tone.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        {idea.changes.map((c) => (
          <span className={badge("neutral", { dot: false, compact: true })} key={c}>
            {c}
          </span>
        ))}
        <button
          className={cn(button({ variant: best ? "primary" : "secondary", size: "sm" }), "ml-auto")}
          onClick={() => copy(idea.text)}
          type="button"
        >
          <HugeiconsIcon aria-hidden color="currentColor" icon={Copy01Icon} size={15} />
          Copy caption
        </button>
      </div>
    </li>
  );
}

/**
 * Up to three rewrites of an unsent post's caption, each forecast against
 * the one it has. Forecast can't edit posts, so the user copies the one they
 * like into Buffer.
 */
export function CaptionIdeas({
  post,
  flat = false,
  className,
}: {
  post: PostDetail;
  /** A section of a panel rather than its own card. */
  flat?: boolean;
  className?: string;
}) {
  const [set, setSet] = useState<CaptionSet | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [waiting, setWaiting] = useState<{ jobId: string; since: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      setSet((await api.captions(post.id)).captions);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [post.id]);

  // Reload when the post changes (a sync can make the ideas stale).
  // biome-ignore lint/correctness/useExhaustiveDependencies: contentHash isn't on PostDetail; updatedAt stands in
  useEffect(() => {
    void load();
  }, [load, post.updatedAt]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // Follow the job until the ideas are saved (then show them) or it fails (then say so).
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      const age = Date.now() - waiting.since;
      try {
        const s = await api.captionsRequest(post.id, waiting.jobId);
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
          toast.error("Couldn't write caption ideas", {
            description: s.message ?? "The request was lost. Try again in a moment.",
          });
          return;
        }
      } catch {}
      if (age > 3 * 60_000) {
        setWaiting(null);
        toast("Still working on caption ideas", {
          description: "They'll appear here when they're ready.",
        });
        return;
      }
      timer.current = setTimeout(tick, 2500);
    };
    timer.current = setTimeout(tick, 1500);
    return () => {
      stop = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [waiting, post.id, load]);

  async function suggest() {
    try {
      const { jobId } = await api.createCaptions(post.id);
      setWaiting({ jobId, since: Date.now() });
    } catch (err) {
      toast.error("Couldn't ask for caption ideas", { description: requestError(err) });
    }
  }

  const service = serviceName(post.service);
  const busy = !!waiting;
  const askButton = (label: string, primary = false) => (
    <button
      className={button({ variant: primary ? "primary" : "outline", size: "sm" })}
      disabled={busy || !!post.deletedAt}
      onClick={suggest}
      type="button"
    >
      {busy && <Spinner />}
      {label}
    </button>
  );

  return (
    <section
      aria-label="Caption ideas"
      className={cn(flat ? panelCell : card(), "flex scroll-mt-24 flex-col gap-4", className)}
      id={CAPTIONS_ID}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={cn(cardTitle, "mr-auto")}>Caption ideas</h2>
        {set && !busy && askButton(set.stale ? "Suggest for the new version" : "Suggest again")}
      </div>

      {busy ? (
        <p className="flex items-center gap-2 text-ink-2 text-sm" role="status">
          <Spinner /> Writing three rewrites and forecasting each one. This takes under a minute.
        </p>
      ) : set === undefined ? (
        failed ? (
          <p className="text-ink-2 text-sm">
            Couldn't load caption ideas.{" "}
            <button
              className={button({ variant: "link", size: "sm" })}
              onClick={load}
              type="button"
            >
              Try again
            </button>
          </p>
        ) : (
          <p className="flex items-center gap-2 text-ink-3 text-sm">
            <Spinner /> Loading caption ideas…
          </p>
        )
      ) : set === null ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-tile bg-fill px-4 py-3">
          <p className="max-w-[56ch] text-ink-2 text-sm">
            Get up to three rewrites of this caption for {service}, each forecast against the one it
            has now. Copy the one you like into Buffer.
          </p>
          {askButton("Suggest captions", true)}
        </div>
      ) : (
        <>
          {set.stale && (
            <p className="rounded-tile bg-fill px-4 py-3 text-ink-2 text-sm">
              The post changed in Buffer after these were written, so they're for an earlier
              version.
            </p>
          )}
          {set.variants.length === 0 ? (
            <StateView art="no-forecast" size="sm" title="Nothing to change">
              This caption already does what Forecast would suggest for {service}. The time it goes
              out may matter more.
            </StateView>
          ) : (
            <ol className={cn("flex flex-col gap-3", set.stale && "opacity-60")}>
              {set.variants.map((v, i) => (
                <Idea
                  best={i === 0 && !set.stale}
                  idea={v}
                  key={v.text}
                  metric={set.targetMetric}
                />
              ))}
            </ol>
          )}
          <p className="text-ink-3 text-xs">
            Compared with about {compact(set.original.p50)} {metricName(set.targetMetric)} by day 7
            for the current caption.{" "}
            {set.basis === "model"
              ? "Scored with this channel's model."
              : `A rough estimate from what tends to work on ${service}, until this channel has enough posts for its own model.`}{" "}
            {set.llmMode === "offline"
              ? "Written by Forecast's built-in rules."
              : "Written by Claude; check the facts before posting."}{" "}
            Made {relativeTime(set.createdAt)}.
          </p>
        </>
      )}
    </section>
  );
}
