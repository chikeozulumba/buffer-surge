import type { PostSummary } from "@surge/shared/posts";
import { describe, expect, it } from "vitest";
import { rangeScale, scalePosition } from "./posts";

const post = (forecast: PostSummary["forecast"]) => ({ forecast }) as PostSummary;

describe("range bar scale", () => {
  it("spans the list's lowest low to highest high, on a log scale", () => {
    const scale = rangeScale([
      post({ p10: 99, p50: 300, p90: 900, metric: "impressions" }),
      post(null),
      post({ p10: 400, p50: 2000, p90: 9999, metric: "impressions" }),
    ]);
    expect(scale).toEqual({ lo: 99, hi: 9999 });
    if (!scale) throw new Error("scale");
    expect(scalePosition(99, scale)).toBe(0);
    expect(scalePosition(9999, scale)).toBe(1);
    expect(scalePosition(999, scale)).toBeCloseTo(0.5, 2); // log midpoint
    expect(scalePosition(5, scale)).toBe(0); // clamped
  });

  it("has no scale without forecasts, and centres a single value", () => {
    expect(rangeScale([post(null)])).toBeNull();
    expect(scalePosition(10, { lo: 10, hi: 10 })).toBe(0.5);
  });
});
