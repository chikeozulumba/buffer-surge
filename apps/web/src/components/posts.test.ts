import type { PostSummary } from "@surge/shared/posts";
import { describe, expect, it } from "vitest";
import { stackWidth } from "./MediaStack";
import { groupForecast, groupPosts, rangeScale, scalePosition } from "./posts";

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

describe("grouping posts across channels", () => {
  const mk = (
    id: string,
    channel: string,
    text: string,
    dueAt: string | null,
    forecast: PostSummary["forecast"] = null,
  ) =>
    ({
      id,
      text,
      dueAt,
      sentAt: null,
      createdAt: "2026-11-01T09:00:00.000Z",
      channel: { id: channel },
      forecast,
    }) as unknown as PostSummary;

  it("groups the same text at the same minute on different channels", () => {
    const groups = groupPosts([
      mk("a", "ig", "Launch!", "2026-11-08T10:00:00.000Z"),
      mk("b", "li", "Launch! ", "2026-11-08T10:00:30.000Z"), // same minute, trailing space
      mk("c", "ig", "Launch!", "2026-11-09T10:00:00.000Z"), // another day
      mk("d", "ig", "Launch!", "2026-11-08T10:00:10.000Z"), // same channel twice: its own row
    ]);
    expect(groups.map((g) => g.map((p) => p.id))).toEqual([["a", "b"], ["c"], ["d"]]);
  });

  it("sums forecasts across channels only when the metric matches", () => {
    const f = (p50: number, metric = "impressions") => ({
      p10: p50 / 2,
      p50,
      p90: p50 * 2,
      metric,
    });
    expect(
      groupForecast([mk("a", "ig", "x", null, f(100)), mk("b", "li", "x", null, f(300))]),
    ).toEqual({ p10: 200, p50: 400, p90: 800, metric: "impressions" });
    expect(
      groupForecast([mk("a", "ig", "x", null, f(100)), mk("b", "yt", "x", null, f(300, "views"))])
        ?.p50,
    ).toBe(100);
    expect(groupForecast([mk("a", "ig", "x", null)])).toBeNull();
  });
});

describe("media stack", () => {
  it("peeks up to three tiles collapsed and lays them all out expanded", () => {
    expect(stackWidth(1, false)).toBe(64);
    expect(stackWidth(5, false)).toBe(64 + 2 * 6);
    expect(stackWidth(3, true)).toBe(3 * 64 + 2 * 8);
  });
});
