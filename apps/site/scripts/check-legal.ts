// Refuses to deploy the public site while the legal pages are incomplete.
import { SITE } from "../src/site.config.ts";

const missing: string[] = [];
if (!SITE.operator.name) missing.push("operator.name (the company's registered name)");
if (missing.length) {
  console.error(`apps/site/src/site.config.ts is missing:\n  - ${missing.join("\n  - ")}`);
  console.error("The terms and privacy policy must name the company before the site goes live.");
  process.exit(1);
}
console.log("Legal pages: complete.");
