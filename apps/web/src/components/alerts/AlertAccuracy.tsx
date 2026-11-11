import type { AlertAccuracy } from "@surge/shared/accuracy";
import { ALERT_ACCURACY_DAYS, ALERT_ACCURACY_THRESHOLD } from "@surge/shared/accuracy";
import { card, cardTitle } from "@surge/ui";
import { cn } from "@/lib/utils";

const pct = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);

/** How well alert scores anticipated trends, on the accuracy page. */
export function AlertAccuracySection({ data }: { data: AlertAccuracy | null }) {
  if (!data) return null;
  return (
    <section aria-label="Alerts accuracy" className={cn(card(), "mt-5 flex flex-col gap-4")}>
      <div>
        <h2 className={cardTitle}>Alerts</h2>
        <p className="mt-1 max-w-[72ch] text-ink-2 text-sm">
          Over the last {ALERT_ACCURACY_DAYS} days: how often a score of {ALERT_ACCURACY_THRESHOLD}{" "}
          or more came before one of the alert's keywords trending in its countries, and how many of
          those trends an alert flagged in time.
        </p>
      </div>
      <div className="grid grid-cols-3 gap-3 max-[720px]:grid-cols-1">
        <div className="rounded-tile bg-fill px-4 py-3.5">
          <p className="font-bold font-display text-[28px] text-pitch tabular-nums leading-none">
            {pct(data.precision)}
          </p>
          <p className="mt-1.5 text-ink-2 text-sm">
            of {data.flagged} high scores were followed by the trend within 6 hours
          </p>
        </div>
        <div className="rounded-tile bg-fill px-4 py-3.5">
          <p className="font-bold font-display text-[28px] text-pitch tabular-nums leading-none">
            {pct(data.recall)}
          </p>
          <p className="mt-1.5 text-ink-2 text-sm">
            of {data.appearances} keyword trends were flagged in time
          </p>
        </div>
        <div className="rounded-tile bg-fill px-4 py-3.5">
          <p className="font-bold font-display text-[28px] text-pitch tabular-nums leading-none">
            {data.checks}
          </p>
          <p className="mt-1.5 text-ink-2 text-sm">checks run</p>
        </div>
      </div>
    </section>
  );
}
