import { describe, expect, it } from "vitest";
import { filterCountries, flag } from "./CountryPicker";

describe("country picker", () => {
  it("builds flag emoji from ISO codes", () => {
    expect(flag("GB")).toBe("🇬🇧");
    expect(flag("ng")).toBe("🇳🇬");
  });

  it("lists every country, names starting with the query first", () => {
    expect(filterCountries("").length).toBe(249);
    const united = filterCountries("united").map((c) => c.code);
    expect(united.slice(0, 4)).toEqual(expect.arrayContaining(["AE", "GB", "US"]));
    const nig = filterCountries("nig").map((c) => c.code);
    expect(nig.slice(0, 2).sort()).toEqual(["NE", "NG"]);
    expect(filterCountries("ng")[0]?.code).toBe("NG"); // exact code first
    expect(filterCountries("japan").map((c) => c.code)).toEqual(["JP"]);
    expect(filterCountries("zzz")).toEqual([]);
  });
});
