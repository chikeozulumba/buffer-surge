import { describe, expect, it } from "vitest";
import {
  buildChannelBreakdown,
  composedKey,
  median,
  rateChannel,
  type SiblingInput,
  xNeutralP50,
} from "./channels.ts";

const f = (over: Partial<NonNullable<SiblingInput["forecast"]>> = {}) => ({
  metric: "impressions",
  p50: 1000,
  sources: ["google_trends", "channel_history", "x"],
  trendEffect: 0.2,
  matched: [
    { source: "x", score: 0.6 },
    { source: "google_trends", score: 0.6 },
  ],
  ...over,
});
const sib = (id: string, over: Partial<SiblingInput> = {}): SiblingInput => ({
  postId: `00000000-0000-4000-8000-00000000000${id}`,
  service: "instagram",
  channelName: `c${id}`,
  status: "scheduled",
  current: id === "1",
  forecast: f(),
  usual: 800,
  ...over,
});

describe("xNeutralP50", () => {
  it("takes out X's share of the trend lift", () => {
    // 1000 = base × 1.2; half the matched trend weight is X, so base × 1.1.
    expect(xNeutralP50(f())).toBeCloseTo((1000 / 1.2) * 1.1);
  });
  it("leaves forecasts that didn't use X, or had no trend lift, alone", () => {
    expect(xNeutralP50(f({ sources: ["google_trends", "channel_history"] }))).toBe(1000);
    expect(xNeutralP50(f({ trendEffect: -0.1 }))).toBe(1000);
    expect(xNeutralP50(f({ matched: [{ source: "google_trends", score: 0.7 }] }))).toBe(1000);
    expect(xNeutralP50(f({ matched: [] }))).toBe(1000);
  });
  it("removes the whole trend lift when every match came from X", () => {
    expect(xNeutralP50(f({ matched: [{ source: "x", score: 0.9 }] }))).toBeCloseTo(1000 / 1.2);
  });
});

describe("buildChannelBreakdown", () => {
  it("stops X trends from tilting the split towards X", () => {
    const b = buildChannelBreakdown([
      sib("1", {
        service: "instagram",
        forecast: f({ sources: ["google_trends", "channel_history"] }),
      }),
      sib("2", {
        service: "twitter",
        forecast: f({ matched: [{ source: "x", score: 0.9 }], trendEffect: 0.5 }),
      }),
    ]);
    const x = b.slices.find((s) => s.service === "twitter");
    const ig = b.slices.find((s) => s.service === "instagram");
    expect(x?.share).toBeCloseTo(0.5);
    expect(x?.neutralShare).toBeLessThan(0.5);
    expect(ig?.neutralShare).toBeGreaterThan(0.5);
    expect(x?.xLift).toBeCloseTo(0.5);
    expect(b.xAdjusted).toBe(true);
    expect(b.slices[0]?.service).toBe("instagram");
  });
  it("rates each channel against its usual, on the X-neutral figure", () => {
    const b = buildChannelBreakdown([
      sib("1", { usual: 500, forecast: f({ sources: ["channel_history"] }) }),
      sib("2", { usual: 1000, forecast: f({ sources: ["channel_history"] }) }),
      sib("3", { usual: 2000, forecast: f({ sources: ["channel_history"] }) }),
      sib("4", { usual: null }),
    ]);
    const by = Object.fromEntries(b.slices.map((s) => [s.channelName, s.rating]));
    expect(by).toEqual({ c1: "strong", c2: "typical", c3: "weak", c4: "new" });
  });
  it("counts siblings without a forecast and flags mixed metrics", () => {
    const b = buildChannelBreakdown([
      sib("1"),
      sib("2", { forecast: f({ metric: "views" }) }),
      sib("3", { forecast: null }),
    ]);
    expect(b.pending).toBe(1);
    expect(b.mixedMetrics).toBe(true);
    const last = b.slices.at(-1);
    expect(last?.p50).toBeNull();
    expect(last?.share).toBe(0);
    expect(b.slices.reduce((t, s) => t + s.share, 0)).toBeCloseTo(1);
  });
});

describe("helpers", () => {
  it("rates thresholds and takes medians", () => {
    expect(rateChannel(1.2)).toBe("strong");
    expect(rateChannel(0.79)).toBe("weak");
    expect(rateChannel(null)).toBe("new");
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("composedKey", () => {
  const t = "2026-11-11T10:00:20Z";
  it("matches the same text in the same minute, and nothing else", () => {
    const a = composedKey({ text: " Hello ", sentAt: null, dueAt: t, createdAt: t });
    expect(
      composedKey({ text: "Hello", sentAt: null, dueAt: "2026-11-11T10:00:50Z", createdAt: t }),
    ).toBe(a);
    expect(
      composedKey({ text: "Hello", sentAt: null, dueAt: "2026-11-11T10:01:00Z", createdAt: t }),
    ).not.toBe(a);
    expect(composedKey({ text: "Hello!", sentAt: null, dueAt: t, createdAt: t })).not.toBe(a);
  });
});
