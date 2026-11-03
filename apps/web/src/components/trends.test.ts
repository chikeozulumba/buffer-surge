import { describe, expect, it } from "vitest";
import { countdown } from "./trends";

describe("countdown", () => {
  it("shows hours and minutes, then minutes, then seconds", () => {
    expect(countdown(2 * 3_600_000)).toBe("2h 0m");
    expect(countdown(3_600_000 + 54 * 60_000 + 30_000)).toBe("1h 54m");
    expect(countdown(23 * 60_000)).toBe("23m");
    expect(countdown(22 * 60_000 + 1_000)).toBe("23m");
    expect(countdown(42_000)).toBe("0:42");
    expect(countdown(-5_000)).toBe("0:00");
  });
});
