import { describe, expect, it } from "vitest";
import { dateToDay, dayToDate } from "./DateField";

describe("date field", () => {
  it("round-trips a calendar day without shifting it across time zones", () => {
    const d = dayToDate("2026-03-29");
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(2);
    expect(d?.getDate()).toBe(29);
    expect(dateToDay(d)).toBe("2026-03-29");
  });

  it("treats empty or malformed values as no date", () => {
    expect(dayToDate("")).toBeNull();
    expect(dayToDate("29/03/2026")).toBeNull();
    expect(dateToDay(null)).toBe("");
  });
});
