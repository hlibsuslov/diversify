/**
 * What Relay's `POST /quote/v3` would have answered for a recorded `/quote/v2` answer, by the mapping in Relay's migration guide
 * (docs.relay.link/references/api/api_guides/migrating-to-quote-v3, "Response shape" and "What changed"):
 *
 *  - every item of a step becomes a step of its own (`status`, `data`, `check` move up); the step's own `requestId` goes;
 *  - `fees` takes the breakdown v2 kept in `details.expandedPriceImpact` (execution, swap, relay -> platform, app, sponsored) and
 *    gains `currency`; v2's `fees.gas` becomes the top-level `originGas`; `expandedPriceImpact` leaves `details`;
 *  - `deprecation` is a v2 notice; the empty `depositAddress` v2 printed on Solana steps is not carried.
 *
 * This is NOT a recording: no /quote/v3 answer has been seen (it needs a key). The amounts of the fee components are only what the
 * USD figures come to in the quote's input coin, so the structure is the guide's and the numbers are not Relay's. Replace the derived
 * files with recordings once a key exists.
 */

interface V2Item {
  status: string;
  data: unknown;
  check?: unknown;
}
interface V2Step {
  id: string;
  action: string;
  description: string;
  kind: string;
  items: V2Item[];
  requestId?: string;
  depositAddress?: unknown;
}
export interface V2Answer {
  requestId: string;
  steps: V2Step[];
  fees: { gas: unknown };
  details: { currencyIn: { currency: { decimals: number } }; expandedPriceImpact: Record<string, { usd: string }> } & Record<string, unknown>;
  protocol?: unknown;
  deprecation?: unknown;
}

const STEP_ID: Record<string, string> = { approval: "approve", authorize1: "authorize", authorize2: "authorize" };

/** A fee component as v3 writes it: costs are negative USD, and "0" is written for none. */
function component(usd: string, decimals: number) {
  const cost = Math.abs(Number(usd));
  const amount = BigInt(Math.round(cost * 1e6)) * 10n ** BigInt(decimals - 6);
  const whole = amount / 10n ** BigInt(decimals);
  const fraction = (amount % 10n ** BigInt(decimals)).toString().padStart(decimals, "0").replace(/0+$/, "");
  return { usd, amount: amount.toString(), amountFormatted: fraction ? `${whole}.${fraction}` : whole.toString() };
}

export function deriveV3(v2: V2Answer): unknown {
  const { expandedPriceImpact, ...details } = v2.details;
  const currency = v2.details.currencyIn.currency;
  const decimals = currency.decimals;
  const impact = (name: string) => expandedPriceImpact[name]?.usd ?? "0";
  return {
    requestId: v2.requestId,
    steps: v2.steps.flatMap((step) =>
      step.items.map((item) => ({
        id: STEP_ID[step.id] ?? step.id,
        action: step.action,
        description: step.description,
        kind: step.kind,
        status: item.status,
        data: item.data,
        ...(item.check !== undefined && { check: item.check }),
      })),
    ),
    fees: {
      execution: component(impact("execution"), decimals),
      swap: component(impact("swap"), decimals),
      platform: component(impact("relay"), decimals),
      app: component(impact("app"), decimals),
      sponsored: component(impact("sponsored"), decimals),
      currency,
    },
    originGas: v2.fees.gas,
    details,
    ...(v2.protocol !== undefined && { protocol: v2.protocol }),
  };
}
