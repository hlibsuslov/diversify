/** Which of a stock buy's checks said no, for the verdict, the preview and the held token. */
export type PricingCheck = "market_session" | "reference_price" | "reference_agreement" | "corporate_action" | "premium" | "issuer_halt";

export const NO_EXTENDED_SOURCE =
  "no reference price source covers pre-market and after-hours, so this policy waits for the regular session like STRICT_MARKET_HOURS";
