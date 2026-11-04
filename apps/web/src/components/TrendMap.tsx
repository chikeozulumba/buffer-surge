import { TREND_COUNTRIES } from "@surge/shared/trends";
import { geoEqualEarth, geoPath } from "d3-geo";
import world from "world-atlas/countries-110m.json";
import { type CountryFeature, features, NUMERIC_ID, type Topology } from "@/lib/topojson";

const WIDTH = 640;
const HEIGHT = 300;
const ANTARCTICA = "010";

const countries: CountryFeature[] = features(world as unknown as Topology, "countries").filter(
  (c) => c.id !== ANTARCTICA,
);
const projection = geoEqualEarth().fitSize([WIDTH, HEIGHT], {
  type: "FeatureCollection",
  features: countries,
});
const path = geoPath(projection);
const shapes = countries.map((c) => ({ id: c.id, name: c.properties.name, d: path(c) ?? "" }));

const POLLED = new Map<string, string>(
  TREND_COUNTRIES.map((c) => [NUMERIC_ID[c.code] ?? "", c.code]),
);
const NAMES = new Map<string, string>(TREND_COUNTRIES.map((c) => [c.code, c.name]));

type Match = { country: string; term: string; score: number };

/** Sequential single hue: stronger matches are deeper violet. */
function opacity(score: number) {
  return Math.min(1, 0.35 + (score - 0.3) * 1.6);
}

/**
 * The countries Surge follows, shaded by how closely the post matches what's
 * trending there right now. The channel's own country is outlined.
 */
export default function TrendMap({ matches, home }: { matches: Match[]; home: string | null }) {
  const byCountry = new Map(matches.map((m) => [m.country, m]));
  const sorted = [...matches].sort((a, b) => b.score - a.score);
  return (
    <div>
      <svg aria-hidden className="h-auto w-full" viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
        {shapes.map((s) => {
          const code = POLLED.get(s.id);
          const match = code ? byCountry.get(code) : undefined;
          return (
            <path
              d={s.d}
              fill={match ? "var(--color-chart-forecast)" : "var(--color-canvas-strong)"}
              fillOpacity={match ? opacity(match.score) : 1}
              key={s.id || s.name}
              stroke={code && code === home ? "var(--color-pitch)" : "var(--color-paper)"}
              strokeWidth={code && code === home ? 1.5 : 0.5}
            >
              <title>
                {match
                  ? `${NAMES.get(match.country) ?? match.country}: “${match.term}”`
                  : code
                    ? `${NAMES.get(code) ?? code}: no match`
                    : s.name}
              </title>
            </path>
          );
        })}
      </svg>
      <ul aria-label="Matching trends by country" className="mt-2 grid gap-1 text-sm">
        {sorted.map((m) => (
          <li className="flex items-baseline justify-between gap-3" key={m.country}>
            <span>
              <span className="text-ink-2">{NAMES.get(m.country) ?? m.country}</span>
              {m.country === home && <span className="text-ink-3 text-xs"> (your channel)</span>}
            </span>
            <span className="truncate font-semibold">{m.term}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
