import {
  AUDIENCE_PLATFORM_NAMES,
  type AudiencePlatform,
  audiencePlatform,
  type IntegrationStatus,
} from "@surge/shared/audience";
import { BENCHMARK_MAX_POSTS, BENCHMARK_MIN_ACCOUNTS } from "@surge/shared/benchmarks";
import type { CountryCode } from "@surge/shared/countries";
import { button, card, cardTitle } from "@surge/ui";
import { useEffect, useState } from "react";
import { CountryPicker } from "@/components/CountryPicker";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { getPreferences, setCachedPreferences } from "@/lib/preferences";
import { cn } from "@/lib/utils";

/** Settings → target countries. Saving re-forecasts live posts against the new countries. */
export function TargetCountriesCard({ initial }: { initial: CountryCode[] }) {
  const [saved, setSaved] = useState(initial);
  const [countries, setCountries] = useState(initial);
  const [saving, setSaving] = useState(false);
  const dirty = [...countries].sort().join() !== [...saved].sort().join();

  async function save() {
    setSaving(true);
    try {
      const res = await api.savePreferences({ targetCountries: countries });
      setCachedPreferences(res);
      setSaved(res.targetCountries ?? countries);
      toast.success("Target countries saved", {
        description: "Your posts are being re-forecast for them.",
      });
    } catch {
      toast.error("Couldn't save your countries", { description: "Try again in a moment." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={cn(card(), "mt-5")}>
      <h2 className={cn(cardTitle, "mb-1")}>Target countries</h2>
      <p className="mb-4 max-w-[60ch] text-ink-2 text-sm">
        Where your audience is. Forecast matches posts against what's trending in these countries
        and shows how each post fits them.
      </p>
      <div className="max-w-[460px]">
        <CountryPicker legend="Countries (1 to 5)" onChange={setCountries} value={countries} />
      </div>
      <button
        className={cn(button({ variant: "primary" }), "mt-4")}
        disabled={!dirty || saving || countries.length === 0}
        onClick={save}
        type="button"
      >
        {saving ? <Spinner /> : "Save countries"}
      </button>
    </section>
  );
}

const ERRORS: Record<string, string> = {
  denied: "You didn't give Forecast access, so nothing was connected.",
  state: "The connection link expired. Try connecting again.",
  exchange:
    "The platform didn't let Forecast in. For Instagram, share a business or creator account when Meta asks, then try again.",
};

/**
 * Settings → your audience: connect Instagram (professional accounts) or
 * YouTube, read-only, so country views show where your own audience is.
 * Shown only when at least one platform's app is set up.
 */
export function AudienceCard() {
  const [items, setItems] = useState<IntegrationStatus[] | null>(null);
  const [busy, setBusy] = useState<AudiencePlatform | null>(null);

  useEffect(() => {
    void api
      .integrations()
      .then((r) => setItems(r.integrations))
      .catch(() => setItems([]));
    // Back from a platform's consent screen: say how it went, then tidy the URL.
    const q = new URLSearchParams(window.location.search);
    const connected = audiencePlatform.safeParse(q.get("connected"));
    const failed = audiencePlatform.safeParse(q.get("integration"));
    if (connected.success) {
      toast.success(`${AUDIENCE_PLATFORM_NAMES[connected.data]} connected`, {
        description: "Forecast is reading your audience. It shows in country views in a minute.",
      });
    } else if (failed.success) {
      toast.error(`Couldn't connect ${AUDIENCE_PLATFORM_NAMES[failed.data]}`, {
        description: ERRORS[q.get("error") ?? ""] ?? "Try again in a moment.",
      });
    }
    if (connected.success || failed.success) window.history.replaceState(null, "", "/settings");
  }, []);

  async function disconnect(platform: AudiencePlatform) {
    setBusy(platform);
    try {
      await api.disconnectIntegration(platform);
      setItems(
        (prev) =>
          prev?.map((i) =>
            i.platform === platform
              ? {
                  ...i,
                  connected: false,
                  accountName: null,
                  status: null,
                  lastSyncedAt: null,
                  note: null,
                }
              : i,
          ) ?? null,
      );
      toast.success(`${AUDIENCE_PLATFORM_NAMES[platform]} disconnected`);
    } catch {
      toast.error("Couldn't disconnect", { description: "Try again in a moment." });
    } finally {
      setBusy(null);
    }
  }

  const offered = items?.filter((i) => i.available || i.connected) ?? [];
  if (!offered.length) return null;
  return (
    <section aria-label="Your audience" className={cn(card(), "mt-5")}>
      <h2 className={cn(cardTitle, "mb-1")}>Your audience</h2>
      <p className="mb-4 max-w-[60ch] text-ink-2 text-sm">
        Connect your accounts so country views show where your own followers and viewers are, by
        country, age and gender. Read-only: Forecast can't post or change anything.
      </p>
      <ul className="flex flex-col gap-3">
        {offered.map((i) => (
          <li
            className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-tile bg-fill px-4 py-3"
            key={i.platform}
          >
            <div className="min-w-[22ch] flex-1">
              <p className="font-semibold text-pitch text-sm">
                {AUDIENCE_PLATFORM_NAMES[i.platform]}
                {i.accountName && (
                  <span className="font-normal text-ink-2"> ({i.accountName})</span>
                )}
              </p>
              <p className="text-ink-3 text-xs">
                {!i.connected
                  ? i.platform === "instagram"
                    ? "A business or creator account, shared through your Meta business portfolio."
                    : "The channel on your Google account."
                  : (i.note ??
                    (i.lastSyncedAt
                      ? `Updated ${relativeTime(i.lastSyncedAt)}.`
                      : "Reading your audience…"))}
              </p>
            </div>
            {i.connected && i.status !== "reauth_required" ? (
              <button
                className={button({ size: "sm", variant: "secondary" })}
                disabled={busy === i.platform}
                onClick={() => void disconnect(i.platform)}
                type="button"
              >
                {busy === i.platform ? <Spinner /> : "Disconnect"}
              </button>
            ) : (
              i.available && (
                <a
                  className={button({ size: "sm", variant: "primary" })}
                  href={api.integrationConnectUrl(i.platform)}
                >
                  {i.connected ? "Connect again" : `Connect ${AUDIENCE_PLATFORM_NAMES[i.platform]}`}
                </a>
              )
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Settings → benchmarks: opt in to pooling your results, anonymised, with
 * other users' so everyone sees how similar posts usually do. Off by default.
 */
export function BenchmarksCard() {
  const [share, setShare] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void getPreferences()
      .then((p) => setShare(p.shareBenchmarks))
      .catch(() => setShare(false));
  }, []);

  async function change(next: boolean) {
    setSaving(true);
    try {
      const res = await api.saveBenchmarks(next);
      setCachedPreferences(res);
      setShare(res.shareBenchmarks);
      toast.success(next ? "You're sharing anonymised results" : "You've stopped sharing", {
        description: next
          ? "From tonight's update, your sent posts' results join the benchmarks."
          : "Your results leave the benchmarks at tonight's update.",
      });
    } catch {
      toast.error("Couldn't save that", { description: "Try again in a moment." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Benchmarks" className={cn(card(), "mt-5")}>
      <h2 className={cn(cardTitle, "mb-1")}>Benchmarks</h2>
      <p className="mb-4 max-w-[62ch] text-ink-2 text-sm">
        Each post's summary compares its forecast with how similar posts usually do: the same
        platform, type of post and time of day. The figures pool the results of people who share
        theirs, and appear only once at least {BENCHMARK_MIN_ACCOUNTS} accounts are in a group.
        Nobody sees your posts, captions, account or individual results.
      </p>
      <label className="flex max-w-[560px] items-center justify-between gap-4 rounded-tile bg-fill px-4 py-3">
        <span>
          <span className="block font-semibold text-sm">
            Include my results in anonymised benchmarks
          </span>
          <span className="block text-ink-3 text-xs">
            Sent posts from the last 6 months, up to {BENCHMARK_MAX_POSTS} per platform. You can
            stop any time.
          </span>
        </span>
        <span className="flex items-center gap-2">
          {saving && <Spinner />}
          <input
            checked={share ?? false}
            className="size-5 accent-primary"
            disabled={saving || share === null}
            onChange={(e) => void change(e.target.checked)}
            type="checkbox"
          />
        </span>
      </label>
    </section>
  );
}
