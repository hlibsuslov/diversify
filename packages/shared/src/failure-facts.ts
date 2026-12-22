import { z } from "zod";
import type { LimitHit, LimitKind } from "./limits.ts";

/** The limit of the owner's that a buy ran into. `last_close_premium` is the one used while no current share price exists. */
export const FailureLimit = z.enum([
  "slippage",
  "price_impact",
  "below_market",
  "premium",
  "last_close_premium",
  "fee",
  "min_trade",
  "daily_cap",
  "global_daily_cap",
  "liquidity",
]);
export type FailureLimit = z.infer<typeof FailureLimit>;

/** What a failure measured against which limit: percent (4 = 4%) or dollars, as `unit` says. */
export const FailureFacts = z.object({
  limit: FailureLimit,
  unit: z.enum(["pct", "usd"]),
  measured: z.number().nullable(),
  allowed: z.number().nullable(),
  /** The size of the buy, and the smallest one that would pass, when the failure says so. */
  buyUsd: z.number().nullable(),
  passesFromUsd: z.number().nullable(),
});
export type FailureFacts = z.infer<typeof FailureFacts>;

const USD = "\\$([\\d,]+(?:\\.\\d+)?)";
const PCT = "(\\d+(?:\\.\\d+)?)%";
const num = (s: string | undefined): number | null => (s === undefined ? null : Number(s.replaceAll(",", "")));
const facts = (limit: FailureLimit, unit: "pct" | "usd", f: Partial<FailureFacts>): FailureFacts => ({
  limit,
  unit,
  measured: null,
  allowed: null,
  buyUsd: null,
  passesFromUsd: null,
  ...f,
});

/** The texts are the engine's own (apps/server/src/engine/buy-checks.ts, limits.ts); a changed wording fails apps/server/test/error-fixes.test.ts. */
const READERS: readonly [RegExp, (m: RegExpMatchArray) => FailureFacts][] = [
  [new RegExp(`Price impact ${PCT} exceeds the ${PCT} limit`, "i"), (m) => facts("price_impact", "pct", { measured: num(m[1]), allowed: num(m[2]) })],
  [
    new RegExp(`Quote pays ${USD} for ${USD}, more than ${PCT} below our own prices(?:.*about ${USD} or more per buy)?`, "i"),
    (m) => {
      const paid = num(m[1])!;
      const buyUsd = num(m[2])!;
      const measured = buyUsd > 0 ? Math.round((1 - paid / buyUsd) * 10_000) / 100 : null;
      return facts("below_market", "pct", { measured, allowed: num(m[3]), buyUsd, passesFromUsd: num(m[4]) });
    },
  ],
  [
    new RegExp(`DEX price is ${PCT} above the (share price|last close) \\([^)]*\\), limit ${PCT}`, "i"),
    (m) => facts(m[2]!.toLowerCase() === "share price" ? "premium" : "last_close_premium", "pct", { measured: num(m[1]), allowed: num(m[3]) }),
  ],
  [
    new RegExp(`fee ~${USD} is too high for a ${USD} buy \\(over the ${PCT} limit`, "i"),
    (m) => {
      const fee = num(m[1])!;
      const buyUsd = num(m[2])!;
      const allowed = num(m[3])!;
      return facts("fee", "pct", {
        measured: buyUsd > 0 ? Math.round((fee / buyUsd) * 10_000) / 100 : null,
        allowed,
        buyUsd,
        passesFromUsd: allowed > 0 ? Math.round((fee / allowed) * 10_000) / 100 : null,
      });
    },
  ],
  [new RegExp(`Liquidity ${USD} is below the ${USD} minimum`, "i"), (m) => facts("liquidity", "usd", { measured: num(m[1]), allowed: num(m[2]) })],
  [
    new RegExp(`Trade ${USD} is below the ${USD} minimum`, "i"),
    (m) => facts("min_trade", "usd", { measured: num(m[1]), allowed: num(m[2]), buyUsd: num(m[1]) }),
  ],
  [new RegExp(`(?<!Global )daily cap of ${USD}`, "i"), (m) => facts("daily_cap", "usd", { allowed: num(m[1]) })],
  [new RegExp(`Global daily cap of ${USD}`, "i"), (m) => facts("global_daily_cap", "usd", { allowed: num(m[1]) })],
];

const LIMIT_OF: Record<LimitKind, FailureLimit> = {
  slippage: "slippage",
  price_impact: "price_impact",
  own_price: "below_market",
  stock_premium: "premium",
  last_close_premium: "last_close_premium",
  network_fee: "fee",
  liquidity: "liquidity",
};

/**
 * The facts of one failure: which limit, what was measured, what was allowed; null when no limit of the owner's was hit.
 * The ONE place that knows where they come from: the numbers the engine kept with the buy (`limitHit`), and the recorded text for what
 * they leave out (the size, the smallest buy that would pass) and for rows from before they were kept.
 */
export function failureFactsOf(failure: { text: string | null; usd?: number | null; limitHit?: LimitHit | null }): FailureFacts | null {
  const said = factsInText(failure.text, failure.usd ?? null);
  const hit = failure.limitHit;
  if (!hit) return said;
  const limit = LIMIT_OF[hit.kind];
  const same = said?.limit === limit ? said : null;
  return facts(limit, hit.unit, {
    measured: hit.measured,
    allowed: hit.limit,
    buyUsd: same?.buyUsd ?? failure.usd ?? null,
    passesFromUsd: same?.passesFromUsd ?? null,
  });
}

function factsInText(text: string | null, usd: number | null): FailureFacts | null {
  if (!text) return null;
  for (const [pattern, read] of READERS) {
    const m = text.match(pattern);
    if (!m) continue;
    const found = read(m);
    return { ...found, buyUsd: found.buyUsd ?? usd };
  }
  return null;
}
