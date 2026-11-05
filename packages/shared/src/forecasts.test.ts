import { describe, expect, it } from "vitest";
import {
  type ForecastDay,
  type ForecastView,
  forecastVsActual,
  recommend,
  verdictFor,
} from "./forecasts.ts";

const days: ForecastDay[] = Array.from({ length: 8 }, (_, day) => ({
  day,
  p10: 100 * (day + 1),
  p50: 200 * (day + 1),
  p90: 400 * (day + 1),
}));
const at = "2026-11-04T12:00:00.000Z";

describe("forecast vs actual", () => {
  it("classifies a value against the band", () => {
    const d0 = days[0] as ForecastDay;
    expect(verdictFor(d0, 99)).toBe("below");
    expect(verdictFor(d0, 100)).toBe("within");
    expect(verdictFor(d0, 400)).toBe("within");
    expect(verdictFor(d0, 401)).toBe("above");
  });

  it("compares the latest actual day and counts days inside the band", () => {
    const result = forecastVsActual(days, [
      { day: 2, value: 1300, capturedAt: at }, // above 1200
      { day: 0, value: 150, capturedAt: at },
      { day: 1, value: 500, capturedAt: at },
    ]);
    expect(result).toMatchObject({ day: 2, actual: 1300, verdict: "above", within: 2, of: 3 });
    expect(result?.error).toBeCloseTo((1300 - 600) / 600);
  });

  it("is null before the first snapshot", () => {
    expect(forecastVsActual(days, [])).toBeNull();
  });
});

describe("recommendations", () => {
  const base = {
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-11-04T12:00:00.000Z",
    reason: "new",
    method: "lightgbm" as const,
    modelVersion: "m",
    targetMetric: "impressions",
    days,
    drivers: [] as ForecastView["drivers"],
    explanation: "",
    topics: [],
    sensitive: false,
    sensitiveReason: null,
    trendRelevance: 0.5,
    matchedTrends: [],
    countryMatches: [],
    countryScores: [],
    bestSlots: [] as ForecastView["bestSlots"],
    llmMode: "offline" as const,
    current: true,
    horizonDays: 7,
    sources: ["google_trends" as const],
    requestedBy: "system" as const,
  };
  const scheduled = { statusGroup: "scheduled" };

  it("recommends a reschedule when a better time beats the content levers", () => {
    const r = recommend(
      {
        ...base,
        bestSlots: [{ at: "2026-11-06T10:00:00.000Z", lift: 0.18, basis: "channel" }],
        drivers: [{ feature: "link", label: "Includes a link", effect: -0.06 }],
      },
      scheduled,
    );
    expect(r).toMatchObject({ kind: "RE_SCHEDULE", gain: 0.18, slot: { lift: 0.18 } });
  });

  it("recommends editing when content drags more, or the post is sensitive", () => {
    const drag = recommend(
      {
        ...base,
        bestSlots: [{ at: "2026-11-06T10:00:00.000Z", lift: 0.04, basis: "channel" }],
        drivers: [{ feature: "hashtags", label: "Using 9 hashtags", effect: -0.12 }],
      },
      scheduled,
    );
    expect(drag).toMatchObject({
      kind: "EDIT_POST_CONTENT",
      reason: "Using 9 hashtags is holding it back.",
    });
    const sensitive = recommend(
      {
        ...base,
        sensitive: true,
        sensitiveReason: "Mentions “floods”",
        bestSlots: [{ at: "2026-11-06T10:00:00.000Z", lift: 0.2, basis: "channel" }],
      },
      scheduled,
    );
    expect(sensitive?.kind).toBe("EDIT_POST_CONTENT");
  });

  it("always gives one for unsent posts, none once sent", () => {
    expect(recommend(base, scheduled)?.kind).toBe("EDIT_POST_CONTENT");
    expect(recommend(base, { statusGroup: "sent" })).toBeNull();
  });
});
