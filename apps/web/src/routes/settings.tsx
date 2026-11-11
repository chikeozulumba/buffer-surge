import { DELETE_ACCOUNT_PHRASE } from "@surge/shared/account";
import {
  AUDIENCE_PLATFORM_NAMES,
  type AudiencePlatform,
  audiencePlatform,
  type IntegrationStatus,
} from "@surge/shared/audience";
import { BENCHMARK_MAX_POSTS, BENCHMARK_MIN_ACCOUNTS } from "@surge/shared/benchmarks";
import type { CountryCode } from "@surge/shared/countries";
import { DEFAULT_NOTIFICATIONS, type NotificationSettings } from "@surge/shared/preferences";
import { button, card, cardTitle, field, fieldHint, input } from "@surge/ui";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { CountryPicker } from "@/components/CountryPicker";
import { Dialog } from "@/components/Dialog";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { clearPreferences, getPreferences, setCachedPreferences } from "@/lib/preferences";
import { PRIVACY_URL } from "@/lib/site";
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

/** Settings → Integrations: Buffer, connected at sign-in. */
export function BufferConnectionCard() {
  return (
    <section aria-label="Buffer" className={cn(card(), "mt-5")}>
      <h2 className={cn(cardTitle, "mb-1")}>Buffer</h2>
      <p className="max-w-[60ch] text-ink-2 text-sm">
        Connected through Sign in with Buffer, with read-only access to your account and posts. To
        disconnect, remove Forecast from your Buffer account's connected apps, or delete your
        Forecast account in Account.
      </p>
      <p className="mt-2 max-w-[60ch] text-ink-3 text-xs">
        Forecast is an independent product built on the Buffer API. It isn't made, endorsed or
        sponsored by Buffer.
      </p>
    </section>
  );
}

const ERRORS: Record<string, string> = {
  denied: "You didn't give Forecast access, so nothing was connected.",
  state: "The connection link expired. Try connecting again.",
  "no-account":
    "Meta didn't share an Instagram account. When it asks, pick your business portfolio, then tick the Instagram business or creator account (it must be in that portfolio).",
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
    if (connected.success || failed.success) {
      window.history.replaceState(null, "", "/settings/integrations");
    }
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

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** Settings → notifications: alert emails and quiet hours. */
export function NotificationsCard() {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void getPreferences()
      .then((p) => setSettings(p.notifications))
      .catch(() => setSettings(DEFAULT_NOTIFICATIONS));
  }, []);
  async function save(next: NotificationSettings) {
    setSettings(next);
    setSaving(true);
    try {
      const res = await api.saveNotifications(next);
      setCachedPreferences(res);
      toast.success("Notification settings saved");
    } catch {
      toast.error("Couldn't save that", { description: "Try again in a moment." });
    } finally {
      setSaving(false);
    }
  }
  return (
    <section aria-label="Notifications" className={cn(card(), "mt-5")}>
      <h2 className={cn(cardTitle, "mb-1")}>Notifications</h2>
      <p className="mb-4 max-w-[62ch] text-ink-2 text-sm">
        When an alert fires, Forecast notifies you in the app and, if you like, by email. In quiet
        hours emails wait until morning, unless the post is due within two hours.
      </p>
      {settings === null ? (
        <Spinner />
      ) : (
        <div className="flex max-w-[560px] flex-col gap-3">
          <label className="flex items-center justify-between gap-4 rounded-tile bg-fill px-4 py-3">
            <span className="font-semibold text-sm">Email me when an alert fires</span>
            <input
              checked={settings.alertEmails}
              className="size-5 accent-primary"
              disabled={saving}
              onChange={(e) => void save({ ...settings, alertEmails: e.target.checked })}
              type="checkbox"
            />
          </label>
          <fieldset className="flex flex-wrap items-center gap-2 rounded-tile bg-fill px-4 py-3 text-sm">
            <legend className="sr-only">Quiet hours</legend>
            <span className="font-semibold">Quiet hours</span>
            <span className="text-ink-2">from</span>
            <select
              aria-label="Quiet hours start"
              className={cn(input({ size: "sm" }), "w-auto pr-8")}
              disabled={saving}
              onChange={(e) => void save({ ...settings, quietStart: Number(e.target.value) })}
              value={settings.quietStart}
            >
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
            <span className="text-ink-2">to</span>
            <select
              aria-label="Quiet hours end"
              className={cn(input({ size: "sm" }), "w-auto pr-8")}
              disabled={saving}
              onChange={(e) => void save({ ...settings, quietEnd: Number(e.target.value) })}
              value={settings.quietEnd}
            >
              {HOURS.map((h) => (
                <option key={h} value={h}>
                  {hourLabel(h)}
                </option>
              ))}
            </select>
            <span className="text-ink-3 text-xs">in each channel's timezone</span>
          </fieldset>
        </div>
      )}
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

/**
 * Settings → delete account: removes the Forecast account and everything it
 * holds, after the user types a phrase to confirm. Nothing changes in Buffer.
 */
export function DeleteAccountCard() {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const router = useRouter();
  const navigate = useNavigate();
  const inputId = useId();
  const confirmed = typed.trim().toLowerCase() === DELETE_ACCOUNT_PHRASE;

  function close() {
    if (deleting) return;
    setOpen(false);
    setTyped("");
  }

  async function remove() {
    setDeleting(true);
    try {
      await api.deleteAccount(DELETE_ACCOUNT_PHRASE);
      clearPreferences();
      await router.invalidate();
      await navigate({ to: "/login", search: { deleted: true } });
    } catch {
      setDeleting(false);
      toast.error("Couldn't delete your account", {
        description: "Nothing was deleted. Try again in a moment.",
      });
    }
  }

  return (
    <section aria-label="Delete account" className={cn(card(), "mt-5")}>
      <h2 className={cn(cardTitle, "mb-1")}>Delete account</h2>
      <p className="mb-4 max-w-[62ch] text-ink-2 text-sm">
        Deletes your Forecast account, the posts it copied from Buffer, their forecasts and results,
        your settings and your Instagram and YouTube connections. Your Buffer account and posts
        aren't touched.
      </p>
      <button className={button({ variant: "danger" })} onClick={() => setOpen(true)} type="button">
        Delete account
      </button>

      <Dialog
        description="This can't be undone."
        footer={
          <>
            <button
              className={button({ variant: "secondary" })}
              disabled={deleting}
              onClick={close}
              type="button"
            >
              Keep my account
            </button>
            <button
              className={button({ variant: "destructive" })}
              disabled={!confirmed || deleting}
              form="delete-account"
              type="submit"
            >
              {deleting ? <Spinner /> : "Delete account"}
            </button>
          </>
        }
        onClose={close}
        open={open}
        title="Delete your Forecast account?"
      >
        <form
          className="flex flex-col gap-4"
          id="delete-account"
          onSubmit={(e) => {
            e.preventDefault();
            if (confirmed && !deleting) void remove();
          }}
        >
          <ul className="flex list-disc flex-col gap-1.5 pl-5 text-ink-2 text-sm">
            <li>
              Everything Forecast holds for you is deleted straight away, and leaves our daily
              backups within 7 days.
            </li>
            <li>
              Forecast's access to YouTube is revoked. For Instagram, also remove Forecast in your
              Meta business settings.
            </li>
            <li>
              If you share benchmark results, they leave the pooled figures at tonight's update.
            </li>
            <li>Signing in with Buffer again starts a new, empty account.</li>
          </ul>
          <label className={field} htmlFor={inputId}>
            Type "{DELETE_ACCOUNT_PHRASE}" to confirm
            <input
              autoCapitalize="off"
              autoComplete="off"
              className={input()}
              disabled={deleting}
              id={inputId}
              onChange={(e) => setTyped(e.target.value)}
              spellCheck={false}
              value={typed}
            />
            <span className={fieldHint}>
              See the{" "}
              <a className="underline" href={PRIVACY_URL} rel="noreferrer" target="_blank">
                privacy policy
              </a>{" "}
              for what's kept and why.
            </span>
          </label>
        </form>
      </Dialog>
    </section>
  );
}
