import {
  AUDIENCE_PLATFORM_NAMES,
  type AudiencePlatform,
  audiencePlatform,
  type IntegrationStatus,
} from "@surge/shared/audience";
import type { CountryCode } from "@surge/shared/countries";
import { button, card, cardTitle } from "@surge/ui";
import { useEffect, useState } from "react";
import { CountryPicker } from "@/components/CountryPicker";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { setCachedPreferences } from "@/lib/preferences";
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
  exchange: "The platform didn't let Forecast in. Check it's a professional account and try again.",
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
                    ? "Professional (business or creator) accounts."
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
