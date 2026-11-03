import { defineConfig } from "vitest/config";

export default defineConfig({ test: { env: loadDotEnv() } });

function loadDotEnv(): Record<string, string> {
  try {
    process.loadEnvFile(new URL("../../.env", import.meta.url));
  } catch {}
  return {};
}
