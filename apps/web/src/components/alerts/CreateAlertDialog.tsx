import {
  ALERT_ACTION_NAMES,
  ALERT_DEFAULT_CONSECUTIVE,
  ALERT_DEFAULT_INTERVAL,
  ALERT_DEFAULT_THRESHOLD,
  ALERT_INTERVALS,
  ALERT_MAX_KEYWORDS,
  ALERT_MAX_TRIGGERS,
  type AlertActionType,
  type AlertInput,
  type AlertSource,
  type AlertSuggestion,
  type AlertTriggerInput,
  type AlertView,
  alertActionType,
  alertSources,
} from "@surge/shared/alerts";
import type { CountryCode } from "@surge/shared/countries";
import { button, field, fieldHint, input } from "@surge/ui";
import { type FormEvent, useEffect, useId, useState } from "react";
import { CountryPicker } from "@/components/CountryPicker";
import { Dialog, Segmented } from "@/components/Dialog";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { type KeywordItem, KeywordList } from "./KeywordList";

const SOURCE_NAMES: Record<AlertSource, string> = {
  google: "Google Trends",
  x: "X trends",
  search: "Search interest",
  news: "News headlines",
};

const intervalLabel = (m: number) => (m < 60 ? `${m} min` : `${m / 60} h`);

const STEPS = ["Keywords", "Watch", "Triggers"] as const;

const newTrigger = (): AlertTriggerInput => ({
  direction: "rising",
  threshold: ALERT_DEFAULT_THRESHOLD,
  consecutive: ALERT_DEFAULT_CONSECUTIVE,
  repeatAfterMinutes: null,
  actions: ["email", "in_app", "suggest_time"],
});

function requestError(err: unknown): string {
  if (err instanceof ApiError && err.status === 429)
    return "You can have up to 10 alerts at a time.";
  if (err instanceof ApiError && err.status === 409) {
    return "This post already has an alert, or its time has passed.";
  }
  return "Try again in a moment.";
}

/** Step 1: suggested keywords, your own, and their order. */
function KeywordsStep({
  postId,
  items,
  onChange,
}: {
  postId: string;
  items: KeywordItem[];
  onChange: (next: KeywordItem[]) => void;
}) {
  const [suggestions, setSuggestions] = useState<AlertSuggestion[] | null>(null);
  const [draft, setDraft] = useState("");
  const inputId = useId();
  useEffect(() => {
    void api
      .alertSuggestions(postId)
      .then((r) => setSuggestions(r.suggestions))
      .catch(() => setSuggestions([]));
  }, [postId]);
  const full = items.length >= ALERT_MAX_KEYWORDS;
  const has = (k: string) => items.some((i) => i.keyword.toLowerCase() === k.toLowerCase());
  const toggle = (s: AlertSuggestion) =>
    onChange(
      has(s.keyword)
        ? items.filter((i) => i.keyword.toLowerCase() !== s.keyword.toLowerCase())
        : [...items, { keyword: s.keyword, origin: s.origin }],
    );
  const add = (e: FormEvent) => {
    e.preventDefault();
    const k = draft.trim().replace(/\s+/g, " ");
    if (k.length < 2 || k.length > 60 || has(k) || full) return;
    onChange([...items, { keyword: k, origin: "user" }]);
    setDraft("");
  };
  const groups: [string, AlertSuggestion[]][] = [
    ["Hashtags", suggestions?.filter((s) => s.origin === "hashtag") ?? []],
    ["From the text", suggestions?.filter((s) => s.origin !== "hashtag") ?? []],
  ];
  return (
    <div className="flex flex-col gap-5">
      <section aria-label="Suggested keywords" className="flex flex-col gap-3">
        {suggestions === null ? (
          <Spinner />
        ) : suggestions.length === 0 ? (
          <p className="text-ink-3 text-sm">No suggestions from this post. Add your own below.</p>
        ) : (
          groups.map(([label, list]) =>
            list.length ? (
              <fieldset key={label}>
                <legend className="mb-2 font-semibold text-sm">{label}</legend>
                <div className="flex flex-wrap gap-1.5">
                  {list.map((s) => {
                    const on = has(s.keyword);
                    return (
                      <button
                        aria-pressed={on}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition-colors",
                          on
                            ? "bg-highlight font-semibold text-pitch"
                            : "bg-fill text-ink-2 hover:bg-fill-hover",
                        )}
                        disabled={!on && full}
                        key={s.keyword}
                        onClick={() => toggle(s)}
                        type="button"
                      >
                        {s.keyword}
                        {s.trending && (
                          <span className="font-semibold text-success text-xs">trending now</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            ) : null,
          )
        )}
      </section>

      <form className={field} onSubmit={add}>
        <label htmlFor={inputId}>Add a keyword</label>
        <div className="flex gap-2">
          <input
            className={input()}
            disabled={full}
            id={inputId}
            maxLength={60}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={
              full ? `${ALERT_MAX_KEYWORDS} is the most an alert can watch` : "e.g. autumn knitwear"
            }
            value={draft}
          />
          <button
            className={button({ variant: "secondary" })}
            disabled={full || draft.trim().length < 2}
            type="submit"
          >
            Add
          </button>
        </div>
      </form>

      <section aria-label="Your keywords" className="flex flex-col gap-2">
        <p className="flex items-baseline justify-between font-semibold text-sm">
          Your keywords
          <span className="font-normal text-ink-3 text-xs">
            {items.length} of {ALERT_MAX_KEYWORDS}, most important first
          </span>
        </p>
        <KeywordList items={items} onChange={onChange} />
      </section>
    </div>
  );
}

/** Step 2: how often, where, from which sources, and until when. */
function WatchStep({
  interval,
  setInterval,
  countries,
  setCountries,
  sources,
  setSources,
  endsAt,
  setEndsAt,
}: {
  interval: number;
  setInterval: (n: number) => void;
  countries: CountryCode[];
  setCountries: (c: CountryCode[]) => void;
  sources: AlertSource[];
  setSources: (s: AlertSource[]) => void;
  endsAt: string | null;
  setEndsAt: (v: string | null) => void;
}) {
  const endId = useId();
  return (
    <div className="flex flex-col gap-5">
      <Segmented
        format={intervalLabel}
        label="Check every"
        onChange={setInterval}
        options={ALERT_INTERVALS}
        value={interval}
      />
      <p className="-mt-3 text-ink-3 text-xs">
        Google trends refresh hourly and X every 3 hours, so checking more often than every 15
        minutes wouldn't find anything new.
      </p>
      <CountryPicker legend="Countries (1 to 5)" onChange={setCountries} value={countries} />
      <fieldset>
        <legend className="mb-2 font-semibold text-sm">Sources</legend>
        <div className="grid grid-cols-2 gap-2 max-[520px]:grid-cols-1">
          {alertSources.map((s) => (
            <label
              className="flex items-center gap-2.5 rounded-tile bg-fill px-3 py-2.5 text-sm"
              key={s}
            >
              <input
                checked={sources.includes(s)}
                className="size-4 accent-primary"
                disabled={sources.length === 1 && sources.includes(s)}
                onChange={() =>
                  setSources(sources.includes(s) ? sources.filter((x) => x !== s) : [...sources, s])
                }
                type="checkbox"
              />
              {SOURCE_NAMES[s]}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 font-semibold text-sm">Stop watching</legend>
        <div className="flex flex-col gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input
              checked={endsAt === null}
              className="size-4 accent-primary"
              name="ends"
              onChange={() => setEndsAt(null)}
              type="radio"
            />
            When the post goes out
          </label>
          <label className="flex flex-wrap items-center gap-2" htmlFor={endId}>
            <input
              checked={endsAt !== null}
              className="size-4 accent-primary"
              name="ends"
              onChange={() => setEndsAt(new Date(Date.now() + 86_400_000).toISOString())}
              type="radio"
            />
            At a set time
          </label>
          {endsAt !== null && (
            <input
              aria-label="Stop watching at"
              className={cn(input({ size: "sm" }), "max-w-[260px]")}
              id={endId}
              onChange={(e) => e.target.value && setEndsAt(new Date(e.target.value).toISOString())}
              type="datetime-local"
              value={toLocalInput(endsAt)}
            />
          )}
        </div>
      </fieldset>
    </div>
  );
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** One trigger: a threshold, how it counts, and what it does. */
function TriggerEditor({
  index,
  trigger,
  score,
  onChange,
  onRemove,
}: {
  index: number;
  trigger: AlertTriggerInput;
  score: number | null;
  onChange: (t: AlertTriggerInput) => void;
  onRemove: (() => void) | null;
}) {
  const id = useId();
  const set = (patch: Partial<AlertTriggerInput>) => onChange({ ...trigger, ...patch });
  const fires =
    score === null
      ? null
      : trigger.direction === "rising"
        ? score >= trigger.threshold
        : score < trigger.threshold;
  return (
    <fieldset className="flex flex-col gap-4 rounded-tile bg-fill p-4">
      <legend className="sr-only">Trigger {index + 1}</legend>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">When the score</span>
        <select
          aria-label="Direction"
          className={cn(input({ size: "sm" }), "w-auto pr-8")}
          onChange={(e) => set({ direction: e.target.value === "falling" ? "falling" : "rising" })}
          value={trigger.direction}
        >
          <option value="rising">reaches</option>
          <option value="falling">falls below</option>
        </select>
        <input
          aria-label="Threshold"
          className={cn(input({ size: "sm" }), "w-[72px] text-center tabular-nums")}
          max={99}
          min={0}
          onChange={(e) =>
            set({ threshold: Math.max(0, Math.min(99, Number(e.target.value) || 0)) })
          }
          type="number"
          value={trigger.threshold}
        />
        <span>for</span>
        <select
          aria-label="Checks in a row"
          className={cn(input({ size: "sm" }), "w-auto pr-8")}
          onChange={(e) => set({ consecutive: Number(e.target.value) })}
          value={trigger.consecutive}
        >
          {[1, 2, 3].map((n) => (
            <option key={n} value={n}>
              {n} {n === 1 ? "check" : "checks in a row"}
            </option>
          ))}
        </select>
        {onRemove && (
          <button
            className={cn(button({ size: "xs", variant: "ghost" }), "ml-auto")}
            onClick={onRemove}
            type="button"
          >
            Remove
          </button>
        )}
      </div>
      <input
        aria-label="Threshold slider"
        className="w-full accent-primary"
        max={99}
        min={0}
        onChange={(e) => set({ threshold: Number(e.target.value) })}
        type="range"
        value={trigger.threshold}
      />
      <div>
        <p className="mb-2 font-semibold text-sm">Then</p>
        <div className="grid grid-cols-2 gap-1.5 max-[520px]:grid-cols-1">
          {alertActionType.options.map((a: AlertActionType) => (
            <label className="flex items-center gap-2 text-sm" key={a}>
              <input
                checked={trigger.actions.includes(a)}
                className="size-4 accent-primary"
                disabled={trigger.actions.length === 1 && trigger.actions.includes(a)}
                onChange={() =>
                  set({
                    actions: trigger.actions.includes(a)
                      ? trigger.actions.filter((x) => x !== a)
                      : [...trigger.actions, a],
                  })
                }
                type="checkbox"
              />
              {ALERT_ACTION_NAMES[a]}
            </label>
          ))}
        </div>
      </div>
      <label className={cn(field, "max-w-[320px]")} htmlFor={`${id}-repeat`}>
        Repeat
        <select
          className={input({ size: "sm" })}
          id={`${id}-repeat`}
          onChange={(e) =>
            set({ repeatAfterMinutes: e.target.value ? Number(e.target.value) : null })
          }
          value={trigger.repeatAfterMinutes ?? ""}
        >
          <option value="">Once</option>
          {[60, 180, 360, 720, 1440].map((m) => (
            <option key={m} value={m}>
              Again after {m / 60} h, if the score dips first
            </option>
          ))}
        </select>
      </label>
      <p className={fieldHint}>
        {fires === null
          ? "Forecast checks the score as soon as you create the alert."
          : `With the score at ${score} now, this ${fires ? "would fire" : "wouldn't fire yet"}.`}
      </p>
    </fieldset>
  );
}

/**
 * Create (or edit) an alert on a scheduled post, in three steps:
 * keywords, what to watch, and triggers.
 */
export function CreateAlertDialog({
  postId,
  targetCountries,
  existing,
  open,
  onClose,
  onSaved,
}: {
  postId: string;
  targetCountries: CountryCode[];
  existing: AlertView | null;
  open: boolean;
  onClose: () => void;
  onSaved: (alert: AlertView) => void;
}) {
  const [step, setStep] = useState(0);
  const [keywords, setKeywords] = useState<KeywordItem[]>([]);
  const [interval, setIntervalMinutes] = useState(ALERT_DEFAULT_INTERVAL);
  const [countries, setCountries] = useState<CountryCode[]>(targetCountries);
  const [sources, setSources] = useState<AlertSource[]>([...alertSources]);
  const [endsAt, setEndsAt] = useState<string | null>(null);
  const [triggers, setTriggers] = useState<AlertTriggerInput[]>([newTrigger()]);
  const [saving, setSaving] = useState(false);

  // Opening starts over (or from the alert being edited).
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only when it opens
  useEffect(() => {
    if (!open) return;
    setStep(0);
    setSaving(false);
    setKeywords(existing?.keywords.map((k) => ({ keyword: k.keyword, origin: k.origin })) ?? []);
    setIntervalMinutes(existing?.intervalMinutes ?? ALERT_DEFAULT_INTERVAL);
    setCountries((existing?.countries as CountryCode[] | undefined) ?? targetCountries);
    setSources(existing?.sources ?? [...alertSources]);
    setEndsAt(existing?.endsAt ?? null);
    setTriggers(
      existing?.triggers.map(({ id: _id, lastFiredAt: _f, ...t }) => t) ?? [newTrigger()],
    );
  }, [open]);

  const ready = [
    keywords.length > 0,
    countries.length > 0 && sources.length > 0,
    triggers.length > 0,
  ];
  const last = step === STEPS.length - 1;

  async function save() {
    const body: AlertInput = {
      keywords,
      intervalMinutes: interval,
      countries,
      sources,
      endsAt,
      triggers,
    };
    setSaving(true);
    try {
      const { alert } = existing
        ? await api.updateAlert(existing.id, body)
        : await api.createAlert(postId, body);
      if (!alert) throw new Error("no alert");
      toast.success(existing ? "Alert saved" : "Alert created", {
        description: `Forecast checks “${keywords[0]?.keyword}”${keywords.length > 1 ? ` and ${keywords.length - 1} more` : ""} every ${intervalLabel(interval)}.`,
      });
      onSaved(alert);
    } catch (err) {
      setSaving(false);
      toast.error(existing ? "Couldn't save the alert" : "Couldn't create the alert", {
        description: requestError(err),
      });
    }
  }

  return (
    <Dialog
      description="Forecast watches these keywords in the trends and tells you when the moment is right."
      footer={
        <>
          {step > 0 && (
            <button
              className={button({ variant: "secondary" })}
              disabled={saving}
              onClick={() => setStep(step - 1)}
              type="button"
            >
              Back
            </button>
          )}
          {last ? (
            <button
              className={button({ variant: "primary" })}
              disabled={!ready.every(Boolean) || saving}
              onClick={() => void save()}
              type="button"
            >
              {saving ? <Spinner /> : existing ? "Save alert" : "Create alert"}
            </button>
          ) : (
            <button
              className={button({ variant: "primary" })}
              disabled={!ready[step]}
              onClick={() => setStep(step + 1)}
              type="button"
            >
              Next
            </button>
          )}
        </>
      }
      onClose={onClose}
      open={open}
      title={existing ? "Edit alert" : "Create alert"}
      wide
    >
      <ol aria-label="Steps" className="flex gap-2 text-sm">
        {STEPS.map((s, i) => (
          <li
            aria-current={i === step ? "step" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-full px-3 py-1",
              i === step ? "bg-highlight font-semibold text-pitch" : "text-ink-3",
            )}
            key={s}
          >
            <span className="tabular-nums">{i + 1}.</span> {s}
          </li>
        ))}
      </ol>
      <div className="max-h-[min(60vh,560px)] overflow-y-auto pr-1">
        {step === 0 && <KeywordsStep items={keywords} onChange={setKeywords} postId={postId} />}
        {step === 1 && (
          <WatchStep
            countries={countries}
            endsAt={endsAt}
            interval={interval}
            setCountries={setCountries}
            setEndsAt={setEndsAt}
            setInterval={setIntervalMinutes}
            setSources={setSources}
            sources={sources}
          />
        )}
        {step === 2 && (
          <div className="flex flex-col gap-3">
            {triggers.map((t, i) => (
              <TriggerEditor
                index={i}
                // biome-ignore lint/suspicious/noArrayIndexKey: triggers have no id until saved
                key={i}
                onChange={(next) => setTriggers(triggers.map((x, j) => (j === i ? next : x)))}
                onRemove={
                  triggers.length > 1 ? () => setTriggers(triggers.filter((_, j) => j !== i)) : null
                }
                score={existing?.lastScore ?? null}
                trigger={t}
              />
            ))}
            {triggers.length < ALERT_MAX_TRIGGERS && (
              <button
                className={cn(button({ size: "sm", variant: "secondary" }), "self-start")}
                onClick={() => setTriggers([...triggers, newTrigger()])}
                type="button"
              >
                Add a trigger
              </button>
            )}
            <p className="text-ink-3 text-xs">
              Forecast can't change posts in Buffer, so it tells you when to act and suggests a
              time; you make the change in Buffer.
            </p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
