import { describe, expect, it } from "vitest";
import { exportUrl, rangeError } from "./exports";

describe("exports page", () => {
  it("builds download URLs with only the filters that are set", () => {
    const q = { from: "2026-10-01", to: "2026-10-31", channelId: "", status: "" };
    expect(exportUrl("csv", q)).toBe("/api/exports/forecasts.csv?from=2026-10-01&to=2026-10-31");
    expect(exportUrl("pdf", { ...q, status: "sent" })).toBe(
      "/api/exports/forecasts.pdf?from=2026-10-01&to=2026-10-31&status=sent",
    );
  });

  it("checks the range like the API does", () => {
    expect(rangeError("2026-10-01", "2026-10-01")).toBeUndefined();
    expect(rangeError("2026-10-02", "2026-10-01")).toMatch(/on or before/);
    expect(rangeError("2025-01-01", "2026-10-01")).toMatch(/at most 366/);
    expect(rangeError("", "2026-10-01")).toMatch(/both/);
  });
});
