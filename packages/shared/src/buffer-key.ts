import { z } from "zod";

// A user's own Buffer personal API key. Buffer serves post results (metrics)
// only to personal API keys, not to app clients like Sign in with Buffer, so
// results need one: https://developers.buffer.com/guides/post-metrics.html

export const bufferKeyStatus = z.object({
  connected: z.boolean(),
  /** The key's last four characters. */
  last4: z.string().nullable(),
  verifiedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Why Buffer stopped accepting the key, when it has. */
  error: z.string().nullable(),
});
export type BufferKeyStatus = z.infer<typeof bufferKeyStatus>;

export const bufferKeyInput = z.object({
  key: z
    .string()
    .trim()
    .min(16, "That doesn't look like a Buffer API key")
    .max(512, "That doesn't look like a Buffer API key")
    .regex(/^\S+$/, "That doesn't look like a Buffer API key"),
});
export type BufferKeyInput = z.infer<typeof bufferKeyInput>;
