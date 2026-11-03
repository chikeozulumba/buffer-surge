import { describe, expect, it } from "vitest";
import { redisConnection } from "./redis.ts";

describe("redisConnection", () => {
  it("parses redis urls", () => {
    expect(redisConnection("redis://:s%40cret@redis.railway.internal:6380")).toMatchObject({
      host: "redis.railway.internal",
      port: 6380,
      password: "s@cret",
      maxRetriesPerRequest: null,
    });
  });
});
