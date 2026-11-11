import { describe, expect, it } from "vitest";
import { forecastPayload, QUEUES } from "./queues.ts";

describe("queues", () => {
  it("uses the spec's queue names", () => {
    expect(Object.values(QUEUES).sort()).toEqual([
      "alert-action",
      "alert-check",
      "audience-sync",
      "benchmarks",
      "buffer-sync",
      "country-context",
      "db-backup",
      "forecast",
      "metric-snapshot",
      "social-trends",
      "train",
      "trends-keyword",
      "trends-rss",
      "x-trends",
    ]);
  });

  it("validates forecast payloads", () => {
    expect(forecastPayload.safeParse({ postId: "p1", reason: "new" }).success).toBe(true);
    expect(forecastPayload.safeParse({ postId: "", reason: "new" }).success).toBe(false);
  });
});
