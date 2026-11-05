import type { PostForecastResponse } from "@surge/shared/forecasts";
import { describe, expect, it } from "vitest";
import { direction, growthCards } from "./GrowthCards";

const at = "2026-11-04T12:00:00.000Z";
const days = Array.from({ length: 8 }, (_, day) => ({
  day,
  p10: 50 * (day + 1),
  p50: 100 * (day + 1),
  p90: 200 * (day + 1),
}));
const base: PostForecastResponse = {
  forecast: {
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: at,
    reason: "new",
    method: "channel-baseline",
    modelVersion: "baseline-v1",
    targetMetric: "impressions",
    days,
    drivers: [],
    explanation: "",
    topics: [],
    sensitive: false,
    sensitiveReason: null,
    trendRelevance: 0,
    matchedTrends: [],
    countryMatches: [],
    countryScores: [],
    bestSlots: [],
    llmMode: "offline",
    current: true,
    horizonDays: 7,
    sources: ["google_trends", "channel_history"],
    requestedBy: "system",
  },
  forecasts: [],
  pending: false,
  actual: [],
  recheck: null,
  recheckAt: null,
  revisions: [{ at, p50: 800, reason: "new" }],
  trendMomentum: [],
};

describe("growth cards", () => {
  it("reads small changes as flat", () => {
    expect(direction(0.1)).toBe("up");
    expect(direction(-0.1)).toBe("down");
    expect(direction(0.01)).toBe("flat");
  });

  it("shows the forecast and its changes before a post has results", () => {
    const cards = growthCards(base);
    expect(cards.map((c) => c.title)).toEqual(["7-day forecast", "Forecast changes"]);
    expect(cards[0]?.change).toBeNull(); // cumulative: no growth claim
    expect(cards[0]?.note).toBe("Half of it by day 3"); // 400 of 800
    expect(cards[1]?.change).toBeNull(); // one forecast: nothing to compare
  });

  it("adds actual vs forecast and trend momentum when there's data", () => {
    const cards = growthCards({
      ...base,
      revisions: [
        { at, p50: 1000, reason: "new" },
        { at, p50: 800, reason: "pre-publish-recheck" },
      ],
      actual: [
        { day: 0, value: 150, capturedAt: at },
        { day: 1, value: 260, capturedAt: at },
      ],
      trendMomentum: [
        {
          term: "knitwear",
          country: "GB",
          points: [
            { ts: "2026-11-03T10:00:00.000Z", value: 1000 },
            { ts: "2026-11-04T10:00:00.000Z", value: 1500 },
          ],
        },
      ],
    });
    const byTitle = new Map(cards.map((c) => [c.title, c]));
    expect(byTitle.get("Forecast changes")?.change).toBeCloseTo(-0.2);
    expect(byTitle.get("Actual vs forecast")?.change).toBeCloseTo(0.3); // 260 vs 200
    expect(byTitle.get("Actual vs forecast")?.values).toEqual([1.5, 1.3]);
    expect(byTitle.get("“knitwear” in United Kingdom")?.change).toBeCloseTo(0.5);
  });
});
