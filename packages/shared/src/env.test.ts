import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseEnv } from "./env.ts";

describe("parseEnv", () => {
  it("treats blank values as unset, so optional keys stay off and defaults apply", () => {
    const schema = z.object({
      KEY: z.string().min(1).optional(),
      PORT: z.coerce.number().default(3000),
      NEEDED: z.string().min(1),
    });
    expect(parseEnv(schema, { KEY: "", PORT: "", NEEDED: "x" })).toEqual({
      PORT: 3000,
      NEEDED: "x",
    });
    expect(() => parseEnv(schema, { NEEDED: "" })).toThrow(/NEEDED/);
  });
});
