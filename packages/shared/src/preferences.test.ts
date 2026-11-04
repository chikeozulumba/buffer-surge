import { describe, expect, it } from "vitest";
import { preferencesUpdate } from "./preferences.ts";

describe("target countries", () => {
  const ok = (cs: string[]) => preferencesUpdate.safeParse({ targetCountries: cs }).success;
  it("takes 1 to 5 distinct ISO countries", () => {
    expect(ok(["GB"])).toBe(true);
    expect(ok(["GB", "US", "NG", "IN", "DE"])).toBe(true);
    expect(ok([])).toBe(false);
    expect(ok(["GB", "US", "NG", "IN", "DE", "FR"])).toBe(false);
    expect(ok(["GB", "GB"])).toBe(false);
    expect(ok(["JP", "KE"])).toBe(true); // any country, not only the default 10
    expect(ok(["XX"])).toBe(false);
    expect(ok(["gb"])).toBe(false);
  });
});
