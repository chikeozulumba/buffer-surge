import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import { operatorName, SITE } from "./src/site.config.ts";

/** Fills {{placeholders}} in the HTML pages from site.config.ts. */
function siteFacts(): Plugin {
  const operator = operatorName();
  const facts: Record<string, string> = {
    PRODUCT: SITE.product,
    OPERATOR: operator,
    OPERATOR_LINE: SITE.operator.address ? `${operator}, ${SITE.operator.address}` : operator,
    COUNTRY: SITE.operator.country,
    CONTACT: SITE.contact,
    APP_URL: SITE.appUrl,
    SITE_URL: SITE.siteUrl,
    EFFECTIVE: SITE.effectiveDate,
    YEAR: String(new Date().getFullYear()),
  };
  return {
    name: "site-facts",
    transformIndexHtml(html) {
      return html.replace(/\{\{([A-Z_]+)\}\}/g, (whole, key: string) => {
        const v = facts[key];
        if (v === undefined) throw new Error(`Unknown placeholder ${whole}`);
        return v;
      });
    },
  };
}

/** The site's pages, each a folder with an index.html. */
const PAGES = ["terms", "privacy", "sources"];

/**
 * Serve pages the way Cloudflare does in production: /sources redirects to
 * /sources/, and an unknown path is a 404 instead of the home page.
 */
function pageRoutes(): Plugin {
  const redirect = (url: string | undefined, res: import("node:http").ServerResponse) => {
    const path = url?.split("?")[0] ?? "";
    const page = path.replace(/^\//, "");
    if (!PAGES.includes(page)) return false;
    res.statusCode = 307;
    res.setHeader("location", `/${page}/`);
    res.end();
    return true;
  };
  return {
    name: "page-routes",
    configureServer(server) {
      server.middlewares.use((req, res, next) => (redirect(req.url, res) ? undefined : next()));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => (redirect(req.url, res) ? undefined : next()));
    },
  };
}

export default defineConfig({
  appType: "mpa",
  plugins: [tailwindcss(), siteFacts(), pageRoutes()],
  build: {
    rollupOptions: {
      input: {
        home: resolve(import.meta.dirname, "index.html"),
        terms: resolve(import.meta.dirname, "terms/index.html"),
        privacy: resolve(import.meta.dirname, "privacy/index.html"),
        sources: resolve(import.meta.dirname, "sources/index.html"),
        notFound: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
});
