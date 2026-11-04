import type { PreferencesResponse } from "@surge/shared/preferences";
import { api } from "./api";

// Preferences rarely change: fetch once per session and reuse across navigations.
let cached: Promise<PreferencesResponse> | null = null;

export function getPreferences(): Promise<PreferencesResponse> {
  cached ??= api.preferences().catch((err) => {
    cached = null;
    throw err;
  });
  return cached;
}

export function setCachedPreferences(p: PreferencesResponse) {
  cached = Promise.resolve(p);
}

export function clearPreferences() {
  cached = null;
}
