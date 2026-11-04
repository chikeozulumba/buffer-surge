import type { CountryCode } from "@surge/shared/countries";
import { MIN_TARGET_COUNTRIES } from "@surge/shared/preferences";
import { button } from "@surge/ui";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { AuthCard } from "@/components/AuthCard";
import { CountryPicker, localeCountry } from "@/components/CountryPicker";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
import { setCachedPreferences } from "@/lib/preferences";

/** First-run step: where the user's audience is (1–5 countries). */
export function WelcomePage({ redirectTo }: { redirectTo?: string | undefined }) {
  const navigate = useNavigate();
  const [countries, setCountries] = useState<CountryCode[]>(() => {
    const here = localeCountry();
    return here ? [here] : [];
  });
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      setCachedPreferences(await api.savePreferences({ targetCountries: countries }));
      // Only same-origin paths: the redirect comes from the URL.
      const to =
        redirectTo?.startsWith("/") && !redirectTo.startsWith("//") ? redirectTo : "/posts";
      await navigate({ to });
    } catch {
      toast.error("Couldn't save your countries", { description: "Try again in a moment." });
      setSaving(false);
    }
  }

  return (
    <AuthCard
      footer="You can change these any time in Settings."
      subtitle="Pick 1 to 5 countries where your audience is. Forecast matches your posts against what's trending there."
      title="Where's your audience?"
    >
      <CountryPicker onChange={setCountries} value={countries} />
      <button
        className={button({ variant: "primary", size: "lg", block: true })}
        disabled={saving || countries.length < MIN_TARGET_COUNTRIES}
        onClick={save}
        type="button"
      >
        {saving ? <Spinner /> : "Continue"}
      </button>
    </AuthCard>
  );
}
