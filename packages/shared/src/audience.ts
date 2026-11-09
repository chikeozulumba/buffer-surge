import { z } from "zod";

/**
 * Audience insights from the platforms themselves (read-only): who follows
 * or watches a user's account, by country, age and gender. Each platform is
 * switched off until its app credentials are set on the api and worker.
 */
export const AUDIENCE_PLATFORMS = ["instagram", "youtube"] as const;
export const audiencePlatform = z.enum(AUDIENCE_PLATFORMS);
export type AudiencePlatform = z.infer<typeof audiencePlatform>;

export const AUDIENCE_PLATFORM_NAMES: Record<AudiencePlatform, string> = {
  instagram: "Instagram",
  youtube: "YouTube",
};

/** One slice of an audience: a country code, age band or gender, and its share (0–1). */
export const audienceShare = z.object({ key: z.string(), share: z.number().min(0).max(1) });
export type AudienceShare = z.infer<typeof audienceShare>;

export const audienceBreakdown = z.object({
  /** Instagram: followers; YouTube: views (by country) and viewers (age and gender). */
  basis: z.enum(["followers", "views"]),
  countries: z.array(audienceShare),
  ages: z.array(audienceShare),
  genders: z.array(audienceShare),
});
export type AudienceBreakdown = z.infer<typeof audienceBreakdown>;

export const integrationStatus = z.object({
  platform: audiencePlatform,
  /** The app credentials are set, so users can connect. */
  available: z.boolean(),
  connected: z.boolean(),
  /** The connected account's name (@handle or channel title). */
  accountName: z.string().nullable(),
  status: z.enum(["ok", "reauth_required", "error", "pending"]).nullable(),
  lastSyncedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Why there's no breakdown yet (e.g. under 100 followers), in plain words. */
  note: z.string().nullable(),
});
export type IntegrationStatus = z.infer<typeof integrationStatus>;
export const integrationsResponse = z.object({ integrations: z.array(integrationStatus) });

/** Audience syncs: one job per connection, daily and right after connecting. */
export const audienceSyncPayload = z.object({ connectionId: z.uuid() });
export type AudienceSyncPayload = z.infer<typeof audienceSyncPayload>;
export const AUDIENCE_SYNC_EVERY_MS = 24 * 3600 * 1000;

/** A user's audience in one country, per connected platform, for the country view. */
export const countryAudience = z.object({
  platform: audiencePlatform,
  accountName: z.string(),
  basis: z.enum(["followers", "views"]),
  /** Share of the audience in this country, 0–1 (0 when it isn't listed). */
  share: z.number(),
  /** The country's rank among the audience's countries (1 = biggest); null when not listed. */
  rank: z.number().int().nullable(),
  /** The whole audience's largest age band and gender split (not per country: platforms don't say). */
  topAge: audienceShare.nullable(),
  genders: z.array(audienceShare),
  syncedAt: z.iso.datetime({ offset: true }),
});
export type CountryAudience = z.infer<typeof countryAudience>;
