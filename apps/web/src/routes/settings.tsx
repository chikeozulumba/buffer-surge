import type { CountryCode } from "@surge/shared/countries";
import { button, card, cardTitle } from "@surge/ui";
import { useState } from "react";
import { CountryPicker } from "@/components/CountryPicker";
import { Spinner } from "@/components/ui";
import { toast } from "@/components/ui/sonner";
import { api } from "@/lib/api";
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
