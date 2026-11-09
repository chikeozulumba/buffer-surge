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

export default defineConfig({
  plugins: [tailwindcss(), siteFacts()],
  build: {
    rollupOptions: {
      input: {
        home: resolve(import.meta.dirname, "index.html"),
        terms: resolve(import.meta.dirname, "terms/index.html"),
        privacy: resolve(import.meta.dirname, "privacy/index.html"),
        notFound: resolve(import.meta.dirname, "404.html"),
      },
    },
  },
});
