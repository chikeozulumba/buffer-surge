/**
 * Facts the public site and its legal pages state. Change them here only.
 *
 * `operator.name` must be the company's registered name (as on its CAC
 * certificate) before the site is deployed: `pnpm --filter @surge/site deploy`
 * refuses to run while it's null.
 */
export const SITE = {
  product: "Forecast",
  operator: {
    /** The company's registered name. TODO before launch. */
    name: "Chell Technologies Limited",
    /** Registered address, if it should be shown. Optional. */
    address: "Lagos, Nigeria",
    country: "Nigeria",
  },
  /** Privacy, data and legal requests. */
  contact: "privacy@bufferforecast.live",
  siteUrl: "https://bufferforecast.live",
  appUrl: "https://app.bufferforecast.live",
  /** When the current terms and privacy policy took effect. */
  effectiveDate: "11 November 2026",
} as const;

/** The operator as the pages name it; a visible placeholder until it's set. */
export const operatorName = () => SITE.operator.name ?? "[Company name to be added]";
