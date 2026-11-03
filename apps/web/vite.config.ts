import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Buffer's OAuth redirect must be HTTPS, even on localhost. `pnpm --filter
// @pulse/web certs` creates a self-signed cert; without one, dev runs on http
// and Sign in with Buffer can't complete.
const certDir = fileURLToPath(new URL("./.certs/", import.meta.url));
const https = existsSync(`${certDir}cert.pem`)
  ? { key: readFileSync(`${certDir}key.pem`), cert: readFileSync(`${certDir}cert.pem`) }
  : undefined;
if (!https && process.env.NODE_ENV !== "production") {
  console.warn(
    "[pulse] No dev certificate: run `pnpm --filter @pulse/web certs` for https://localhost",
  );
}

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: { port: Number(process.env.WEB_PORT ?? 5173), strictPort: true, https },
});
