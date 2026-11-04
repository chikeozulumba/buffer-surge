import { describe, expect, it } from "vitest";
import { type ForecastDay, forecastVsActual, verdictFor } from "./forecasts.ts";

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
