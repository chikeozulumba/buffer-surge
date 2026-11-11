import { describe, expect, it } from "vitest";
import { alertInput, postHashtags, postPhrases, splitHashtag } from "./alerts.ts";

describe("alert keyword suggestions", () => {
  it("splits hashtags into words", () => {
    expect(splitHashtag("#AutumnDrop")).toBe("autumn drop");
    expect(splitHashtag("#made_in_leeds")).toBe("made in leeds");
    expect(postHashtags("New #AutumnDrop and #cosy #cosy! email@x.com #a")).toEqual([
      "autumn drop",
      "cosy",
    ]);
  });

  it("picks content words and phrases, not links, tags or stopwords", () => {
    const text =
      "Autumn knitwear drops Friday. Cosy autumn knitwear for cold mornings https://x.co @shop #sale";
    const phrases = postPhrases(text);
    expect(phrases[0]).toBe("autumn knitwear");
    expect(phrases).not.toContain("https");
    expect(phrases.some((p) => p.includes("shop") || p.includes("sale"))).toBe(false);
  });
});

describe("alert input", () => {
  const base = {
    keywords: [{ keyword: "cosy", origin: "user" }],
    intervalMinutes: 30,
    countries: ["GB"],
    sources: ["google"],
    endsAt: null,
    triggers: [{ direction: "rising", threshold: 70, actions: ["email"] }],
  };
  it("applies trigger defaults and limits", () => {
    const ok = alertInput.parse(base);
    expect(ok.triggers[0]).toMatchObject({ consecutive: 2, repeatAfterMinutes: null });
    expect(alertInput.safeParse({ ...base, intervalMinutes: 10 }).success).toBe(false);
    const tooMany = Array.from({ length: 10 }, (_, i) => ({ keyword: `k${i}x`, origin: "user" }));
    expect(alertInput.safeParse({ ...base, keywords: tooMany }).success).toBe(false);
    const badThreshold = { ...base, triggers: [{ ...base.triggers[0], threshold: 100 }] };
    expect(alertInput.safeParse(badThreshold).success).toBe(false);
  });
});
