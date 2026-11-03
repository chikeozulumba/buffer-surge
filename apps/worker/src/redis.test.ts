import { describe, expect, it } from "vitest";
import { redisOptions } from "./redis.ts";

describe("redisOptions", () => {
  it("parses redis urls", () => {
    expect(redisOptions("redis://:s%40cret@redis.railway.internal:6380")).toMatchObject({
      host: "redis.railway.internal",
      port: 6380,
      password: "s@cret",
      maxRetriesPerRequest: null,
    });
  });
});
