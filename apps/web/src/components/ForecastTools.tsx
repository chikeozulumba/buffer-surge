import { Settings02Icon, Shield01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import {
  type CreateForecastRequest,
  DEFAULT_SOURCES,
  FORECAST_HORIZONS,
  FORECAST_SOURCES,
  type ForecastSourceId,
  type ForecastView,
  MODEL_HORIZON_DAYS,
  type PostForecastResponse,
  recommend,
} from "@surge/shared/forecasts";
import type { PostDetail } from "@surge/shared/posts";
import {
  RECHECK_DROP_ALERTS_PCT,
  RECHECK_LEADS_MIN,
  type RecheckSettings,
} from "@surge/shared/preferences";
import { badge, button, card, cardTitle, panelCell } from "@surge/ui";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { compact, fullTime, metricName, postTime, relativeTime, signedPercent } from "@/lib/format";
import { setCachedPreferences } from "@/lib/preferences";
import { cn } from "@/lib/utils";
import { CAPTIONS_ID } from "./CaptionIdeas";
import { Dialog, Segmented } from "./Dialog";
import { ActualSummary, ForecastChart } from "./forecast";
import { IconCheck, IconClock, IconWarning } from "./icons";
import { StateView } from "./StateView";
import { Spinner } from "./ui";
import { toast } from "./ui/sonner";

// ── Pre-publish check ─────────────────────────────────────────────────

export const leadLabel = (m: number) =>
  m < 60 ? `${m} min` : `${m / 60} ${m === 60 ? "hour" : "hours"}`;

function RecheckDialog({
  open,
  onClose,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  settings: RecheckSettings;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (open) setDraft(settings);
  }, [open, settings]);

  async function save() {
    setSaving(true);
    try {
      setCachedPreferences(await api.saveRecheck(draft));
      await router.invalidate();
      toast.success("Pre-publish check saved", {
        description: draft.enabled
          ? `Posts are re-checked ${leadLabel(draft.leadMinutes)} before they go out.`
          : "Scheduled posts won't be re-checked.",
      });
      onClose();
    } catch {
      toast.error("Couldn't save the pre-publish check", { description: "Try again in a moment." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      description="Before each scheduled post goes out, Forecast re-forecasts it against live trends and flags what changed."
      footer={
        <>
          <button className={button()} onClick={onClose} type="button">
            Cancel
          </button>
          <button
            className={button({ variant: "primary" })}
            disabled={saving}
            onClick={save}
            type="button"
          >
            {saving ? <Spinner /> : "Save check"}
          </button>
        </>
      }
      onClose={onClose}
      open={open}
      title="Pre-publish check"
    >
      <label className="flex items-center justify-between gap-4 rounded-tile bg-fill px-4 py-3">
        <span>
          <span className="block font-semibold text-sm">Re-check scheduled posts</span>
          <span className="block text-ink-3 text-xs">Applies to all your scheduled posts</span>
        </span>
        <input
          checked={draft.enabled}
          className="size-5 accent-primary"
          onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          type="checkbox"
        />
      </label>
      <fieldset
        className={cn("flex flex-col gap-5", !draft.enabled && "opacity-50")}
        disabled={!draft.enabled}
      >
        <Segmented
          format={leadLabel}
          label="When to check, before the post goes out"
          onChange={(leadMinutes) => setDraft({ ...draft, leadMinutes })}
          options={RECHECK_LEADS_MIN}
          value={draft.leadMinutes as (typeof RECHECK_LEADS_MIN)[number]}
        />
        <Segmented
          format={(p) => `${p}%`}
          label="Flag a forecast drop of more than"
          onChange={(dropAlertPct) => setDraft({ ...draft, dropAlertPct })}
          options={RECHECK_DROP_ALERTS_PCT}
          value={draft.dropAlertPct as (typeof RECHECK_DROP_ALERTS_PCT)[number]}
        />
      </fieldset>
    </Dialog>
  );
}

/** The pre-publish check at the top of a post: its result or schedule, and its settings. */
export function PrePublishStrip({
  post,
  data,
  settings,
}: {
  post: PostDetail;
  data: PostForecastResponse;
  settings: RecheckSettings;
}) {
  const [open, setOpen] = useState(false);
  const { recheck, recheckAt } = data;
  const drop = recheck?.p50Change ?? null;
  const bigDrop = drop !== null && drop <= -settings.dropAlertPct / 100;
  const alertTone = recheck?.newlySensitive || bigDrop;

  let status: React.ReactNode;
  if (recheck) {
    const parts = [
      recheck.newlySensitive
        ? `New: ${recheck.sensitiveReason ?? "a sensitive moment"}`
        : recheck.sensitive
          ? "Still flagged as sensitive"
          : "No sensitive moment",
      drop === null
        ? null
        : Math.abs(drop) < 0.05
          ? "forecast unchanged"
          : `forecast ${signedPercent(drop)}${bigDrop ? ` (more than your ${settings.dropAlertPct}% alert)` : ""}`,
      recheck.newTrends.length ? `now matches ${recheck.newTrends.join(", ")}` : null,
    ].filter(Boolean);
    status = (
      <>
        Checked{" "}
        <time dateTime={recheck.checkedAt} title={fullTime(recheck.checkedAt)}>
          {relativeTime(recheck.checkedAt)}
        </time>
        : {parts.join("; ")}.
      </>
    );
  } else if (!settings.enabled) {
    status = "Off. Scheduled posts aren't re-checked before they go out.";
  } else if (recheckAt) {
    status = (
      <>
        Runs{" "}
        <time dateTime={recheckAt} title={fullTime(recheckAt)}>
          {postTime(recheckAt)}
        </time>
        , {leadLabel(settings.leadMinutes)} before this post goes out.
      </>
    );
  } else {
    status =
      post.statusGroup === "scheduled"
        ? `Too close to the due time for a ${leadLabel(settings.leadMinutes)} check.`
        : `Runs ${leadLabel(settings.leadMinutes)} before a post is due, once it's scheduled.`;
  }

  const icon = alertTone ? (
    <IconWarning className="text-warn" />
  ) : recheck ? (
    <IconCheck className="text-success" />
  ) : (
    <IconClock className="text-ink-3" />
  );

  return (
    <section
      data-tour="prepublish"
      aria-label="Pre-publish check"
      className={cn(
        card(),
        "flex flex-wrap items-center gap-x-4 gap-y-3 py-3.5",
        alertTone && "bg-butter/15",
      )}
    >
      <span className="grid size-9 flex-none place-items-center rounded-full bg-fill text-ink-2">
        <HugeiconsIcon aria-hidden color="currentColor" icon={Shield01Icon} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="font-bold font-display text-base text-pitch">Pre-publish check</h2>
        <p className="flex items-start gap-1.5 text-ink-2 text-sm">
          <span className="mt-0.5 flex-none">{icon}</span>
          <span>{status}</span>
        </p>
      </div>
      <button
        className={cn(button({ size: "sm" }), "gap-1.5")}
        onClick={() => setOpen(true)}
        type="button"
      >
        <HugeiconsIcon aria-hidden color="currentColor" icon={Settings02Icon} size={15} />
        Configure
      </button>
      <RecheckDialog onClose={() => setOpen(false)} open={open} settings={settings} />
    </section>
  );
}

// ── Forecasts ─────────────────────────────────────────────────────────

const SOURCE_NAME = new Map<string, string>(FORECAST_SOURCES.map((s) => [s.id, s.name]));
export const sourcesLabel = (ids: readonly string[]) =>
  ids.length ? ids.map((id) => SOURCE_NAME.get(id) ?? id).join(" + ") : "Baseline only";
export const horizonLabel = (d: number) => (d === 1 ? "1 day" : `${d} days`);

function NewForecastDialog({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (req: CreateForecastRequest) => Promise<void>;
}) {
  const [horizonDays, setHorizon] = useState<CreateForecastRequest["horizonDays"]>(14);
  const [sources, setSources] = useState<ForecastSourceId[]>(DEFAULT_SOURCES);
  const [busy, setBusy] = useState(false);
  const toggle = (id: ForecastSourceId) =>
    setSources((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  async function create() {
    setBusy(true);
    try {
      await onCreate({ horizonDays, sources });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      description="The 7-day forecast is made for every post. Make another with a different timeline or sources; it's added to this post's forecasts."
      footer={
        <>
          <button className={button()} onClick={onClose} type="button">
            Cancel
          </button>
          <button
            className={button({ variant: "primary" })}
            disabled={busy}
            onClick={create}
            type="button"
          >
            {busy ? <Spinner /> : "Generate forecast"}
          </button>
        </>
      }
      onClose={onClose}
      open={open}
      title="New forecast"
    >
      <Segmented
        format={horizonLabel}
        label="Timeline"
        onChange={setHorizon}
        options={FORECAST_HORIZONS}
        value={horizonDays}
      />
      {horizonDays > MODEL_HORIZON_DAYS && (
        <p className="-mt-3 text-ink-3 text-xs">
          The model forecasts the first {MODEL_HORIZON_DAYS} days; later days extend its curve, with
          a wider range.
        </p>
      )}
      <fieldset>
        <legend className="mb-2 font-semibold text-sm">Sources</legend>
        <div className="flex flex-col gap-2">
          {FORECAST_SOURCES.map((s) => (
            <label
              className={cn(
                "flex items-center gap-3 rounded-tile bg-fill px-4 py-3 transition-colors has-checked:bg-highlight",
                s.available
                  ? "cursor-pointer hover:bg-fill-hover"
                  : "cursor-not-allowed opacity-60",
              )}
              key={s.id}
            >
              <input
                checked={sources.includes(s.id)}
                className="size-4 accent-primary"
                disabled={!s.available}
                onChange={() => toggle(s.id)}
                type="checkbox"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-sm">{s.name}</span>
                <span className="block text-ink-3 text-xs">{s.description}</span>
              </span>
              {!s.available && <span className={badge("neutral", { dot: false })}>Not set up</span>}
            </label>
          ))}
        </div>
        {sources.length === 0 && (
          <p className="mt-2 text-ink-3 text-xs">
            With no sources, it's a first estimate from typical posts on this platform.
          </p>
        )}
      </fieldset>
    </Dialog>
  );
}

// ── Recommendation ────────────────────────────────────────────────────

/** Buffer has no link to a single post, so actions open Buffer's publishing app. */
const BUFFER_APP = "https://publish.buffer.com/";

const RECOMMENDED_CTA =
  "animate-cta-glow motion-reduce:animate-none motion-reduce:shadow-[0_0_0_3px_rgb(124_77_223/0.35)]";

function openInBuffer(post: PostDetail, what: string) {
  window.open(BUFFER_APP, "_blank", "noopener,noreferrer");
  const snippet = post.text.trim().slice(0, 40) || "this post";
  toast(`${what} in Buffer`, {
    description: `Find “${snippet}${post.text.trim().length > 40 ? "…" : ""}” in ${post.channel.displayName || post.channel.name}'s queue. Forecast updates after your change syncs.`,
  });
}

/**
 * The forecast's recommendation and the two actions it can lead to, with the
 * recommended one highlighted. Forecast can't change posts, so both open Buffer.
 */
export function RecommendationPanel({
  post,
  forecast,
}: {
  post: PostDetail;
  forecast: ForecastView;
}) {
  const rec = recommend(forecast, post);
  const [confirm, setConfirm] = useState(false);
  if (!rec) return null;
  const reschedule = rec.kind === "RE_SCHEDULE";
  const slot = rec.slot;
  const timeLabel = post.dueAt ? "Change scheduled time" : "Schedule it";

  function changeTime() {
    // Buffer chose this time from the posting schedule: say what moving it means first.
    if (post.timeChosenBy === "buffer") setConfirm(true);
    else openInBuffer(post, "Change the time");
  }

  return (
    <section
      aria-label="Recommendation"
      className="flex flex-col gap-3 rounded-tile bg-highlight/60 p-4"
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className={badge("brand", { dot: false })}>
          {reschedule ? "Recommended: reschedule" : "Recommended: edit the post"}
        </span>
        {!reschedule && rec.gain >= 0.01 && (
          <span className="font-semibold text-sm text-success tabular-nums">
            about {signedPercent(rec.gain)} reach
          </span>
        )}
      </div>
      <p className="text-ink text-sm">
        {reschedule && slot ? (
          <>
            Posting{" "}
            <time className="font-semibold" dateTime={slot.at} title={fullTime(slot.at)}>
              {postTime(slot.at)}
            </time>{" "}
            instead could reach about {signedPercent(slot.lift)} more.
          </>
        ) : (
          rec.reason
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          className={cn(
            button({ variant: reschedule ? "primary" : "secondary", size: "sm" }),
            reschedule && RECOMMENDED_CTA,
          )}
          onClick={changeTime}
          type="button"
        >
          {timeLabel}
        </button>
        <button
          className={cn(
            button({ variant: reschedule ? "secondary" : "primary", size: "sm" }),
            !reschedule && RECOMMENDED_CTA,
          )}
          onClick={() => openInBuffer(post, "Edit the post")}
          type="button"
        >
          Edit post content
        </button>
        {!reschedule && (
          <a className={button({ variant: "link", size: "sm" })} href={`#${CAPTIONS_ID}`}>
            See caption ideas
          </a>
        )}
      </div>
      {post.timeChosenBy === "buffer" && (
        <p className="text-ink-3 text-xs">
          Buffer picked this post's time from your posting schedule.
        </p>
      )}
      <Dialog
        description="This post's time came from your Buffer posting schedule (its queue). If you move it, it becomes a custom time: it leaves that queue slot, and Buffer won't re-time it if you change your schedule."
        footer={
          <>
            <button className={button()} onClick={() => setConfirm(false)} type="button">
              Keep Buffer's time
            </button>
            <button
              className={button({ variant: "primary" })}
              onClick={() => {
                setConfirm(false);
                openInBuffer(post, "Change the time");
              }}
              type="button"
            >
              Change it in Buffer
            </button>
          </>
        }
        onClose={() => setConfirm(false)}
        open={confirm}
        title="Buffer picked this time"
      >
        {slot && (
          <p className="rounded-tile bg-fill px-4 py-3 text-sm">
            Forecast suggests{" "}
            <time className="font-semibold" dateTime={slot.at}>
              {postTime(slot.at)}
            </time>{" "}
            ({signedPercent(slot.lift)} reach) instead of{" "}
            {post.dueAt ? (
              <time dateTime={post.dueAt}>{postTime(post.dueAt)}</time>
            ) : (
              "the queue slot"
            )}
            .
          </p>
        )}
      </Dialog>
    </section>
  );
}

function forecastTitle(f: ForecastView) {
  return f.requestedBy === "user" ? `${horizonLabel(f.horizonDays)} forecast` : "7-day forecast";
}

/**
 * All of a post's forecasts: the default 7-day one (made for every post) and
 * the ones the user asked for. Pick one to see it in the chart.
 */
export function ForecastsSection({
  post,
  data,
  showRecommendation = true,
  flat = false,
}: {
  post: PostDetail;
  data: PostForecastResponse;
  /** False where the recommendation is shown elsewhere (the post page's Recommendations tab). */
  showRecommendation?: boolean;
  /** A section of a panel rather than its own card. */
  flat?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<{ jobId: string; since: number; label: string } | null>(
    null,
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  // The default forecast first (the one actuals are compared to), then the user's, newest first.
  const list = [
    ...(data.forecast ? [data.forecast] : []),
    ...data.forecasts.filter((f) => f.requestedBy === "user"),
  ];
  const selected = list.find((f) => f.id === selectedId) ?? list[0] ?? null;

  // A requested forecast is made in the background: follow its job until it's
  // done (then show it) or fails (then say so).
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      const age = Date.now() - waiting.since;
      try {
        const s = await api.forecastRequest(post.id, waiting.jobId);
        if (stop) return;
        if (s.state === "done") {
          await router.invalidate();
          setWaiting(null);
          if (s.forecastId) setSelectedId(s.forecastId);
          toast.success(`${waiting.label} ready`);
          return;
        }
        if (
          s.state === "failed" ||
          s.state === "skipped" ||
          (s.state === "unknown" && age > 20_000)
        ) {
          setWaiting(null);
          toast.error(`Couldn't make the ${waiting.label}`, {
            description: s.message ?? "The request was lost. Try again in a moment.",
          });
          return;
        }
      } catch {}
      if (age > 3 * 60_000) {
        setWaiting(null);
        toast("Still working on it", {
          description: "The forecast will appear here when it's done.",
        });
        return;
      }
      timer.current = setTimeout(tick, 3000);
    };
    timer.current = setTimeout(tick, 1500);
    return () => {
      stop = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [waiting, post.id, router]);

  async function create(req: CreateForecastRequest) {
    try {
      const { jobId } = await api.createForecast(post.id, req);
      setWaiting({ jobId, since: Date.now(), label: `${horizonLabel(req.horizonDays)} forecast` });
    } catch {
      toast.error("Couldn't start the forecast", { description: "Try again in a moment." });
    }
  }

  const sent = post.statusGroup === "sent";
  return (
    <section
      aria-label="Forecasts"
      className={cn(flat ? panelCell : card(), "flex flex-col gap-4")}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={cn(cardTitle, "mr-auto")}>Forecasts</h2>
        {data.pending && (
          <span className="inline-flex items-center gap-1.5 text-ink-3 text-xs">
            <Spinner /> Updating for your latest edits
          </span>
        )}
        <button
          className={button({ size: "sm", variant: "outline" })}
          disabled={!!waiting || !!post.deletedAt}
          onClick={() => setOpen(true)}
          type="button"
        >
          New forecast
        </button>
      </div>

      {(list.length > 0 || waiting) && (
        <div
          aria-label="This post's forecasts"
          className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
          role="tablist"
        >
          {list.map((f) => {
            const d = f.days.at(-1);
            const active = f.id === selected?.id;
            return (
              <button
                aria-selected={active}
                className={cn(
                  "flex min-w-[180px] flex-none flex-col items-start gap-0.5 rounded-tile px-3.5 py-2.5 text-left transition-colors",
                  active ? "bg-highlight" : "bg-fill hover:bg-fill-hover",
                )}
                key={f.id}
                onClick={() => setSelectedId(f.id)}
                role="tab"
                type="button"
              >
                <span className="flex w-full items-center justify-between gap-2">
                  <span className="font-semibold text-pitch text-sm">{forecastTitle(f)}</span>
                  {f.requestedBy === "system" && (
                    <span className="text-ink-3 text-xs">Default</span>
                  )}
                </span>
                {d && (
                  <span className="text-ink-2 text-xs tabular-nums">
                    {compact(d.p50)} {metricName(f.targetMetric)}
                  </span>
                )}
                <span className="truncate text-ink-3 text-xs">
                  {sourcesLabel(f.sources)}, {relativeTime(f.createdAt)}
                </span>
              </button>
            );
          })}
          {waiting && (
            <span className="flex min-w-[180px] flex-none items-center gap-2 rounded-tile bg-fill px-3.5 py-2.5 text-ink-2 text-sm">
              <Spinner /> Making the {waiting.label}…
            </span>
          )}
        </div>
      )}

      {selected ? (
        <div className="flex flex-col gap-3" role="tabpanel">
          {showRecommendation && <RecommendationPanel forecast={selected} post={post} />}
          <p className="max-w-[72ch] text-ink-2">{selected.explanation}</p>
          <ForecastChart
            actual={selected.requestedBy === "system" ? data.actual : []}
            forecast={selected}
          />
          {sent && selected.requestedBy === "system" && (
            <ActualSummary actual={data.actual} forecast={selected} />
          )}
          <p className="text-ink-3 text-xs">
            {selected.method === "service-prior"
              ? "A typical estimate for the platform, adjusted for this post, until Forecast has this channel's results"
              : `Based on ${selected.sources.map((id) => SOURCE_NAME.get(id) ?? id).join(" and ")}`}
            {selected.horizonDays > MODEL_HORIZON_DAYS &&
              `; days ${MODEL_HORIZON_DAYS + 1}–${selected.horizonDays} extend the model's curve`}
            . Model {selected.modelVersion}, made{" "}
            <time dateTime={selected.createdAt} title={fullTime(selected.createdAt)}>
              {relativeTime(selected.createdAt)}
            </time>
            .
          </p>
        </div>
      ) : data.pending ? (
        <StateView art="forecasting" size="sm" title="Forecast on its way">
          <span className="inline-flex items-center gap-2">
            <Spinner /> Working out this post's first 7 days. This usually takes under a minute.
          </span>
        </StateView>
      ) : (
        <StateView
          actions={
            !post.deletedAt && (
              <button
                className={button({ size: "sm", variant: "outline" })}
                onClick={() => setOpen(true)}
                type="button"
              >
                Make a forecast
              </button>
            )
          }
          art="no-forecast"
          size="sm"
          title="No forecast for this post"
        >
          It went out before Forecast was following it. You can still make one to compare.
        </StateView>
      )}

      <NewForecastDialog onClose={() => setOpen(false)} onCreate={create} open={open} />
    </section>
  );
}
