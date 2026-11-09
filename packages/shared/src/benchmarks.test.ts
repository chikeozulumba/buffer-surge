import { describe, expect, it } from "vitest";
import { contentType, daypart, percentile } from "./benchmarks.ts";

describe("benchmark groups", () => {
  it("classifies content: video, then image, then link, then text", () => {
    expect(contentType(["image/jpeg", "video/mp4"], "")).toBe("video");
    expect(contentType(["image/png"], "see https://x.example")).toBe("image");
    expect(contentType([], "Read it: https://blog.example/post")).toBe("link");
    expect(contentType([], "Just words #autumn")).toBe("text");
  });

  it("buckets posting time in the channel's own time zone", () => {
    const at = new Date("2026-11-09T18:30:00Z");
    expect(daypart(at, "Europe/London")).toBe("evening");
    expect(daypart(at, "Asia/Tokyo")).toBe("night"); // 03:30
    expect(daypart(at, "America/New_York")).toBe("afternoon"); // 13:30
    expect(daypart(at, "Not/AZone")).toBe("evening");
  });

  it("interpolates percentiles", () => {
    expect(percentile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(percentile([10, 20, 30, 40], 0.25)).toBe(17.5);
    expect(percentile([5], 0.75)).toBe(5);
  });
});
