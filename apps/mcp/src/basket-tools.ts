import {
  AssetKind,
  BasketCheck,
  type BasketCheckRow,
  CASH,
  ChainKey,
  MAX_ALTERNATIVES,
  MAX_BASKET_ITEMS,
  MAX_CHECKED_READS,
  WeightsMode,
} from "@diversify/shared";
import { z } from "zod";
import { untrusted, usd } from "./format.ts";
import { defineTool, READ_ONLY, type Tool } from "./toolkit.ts";

/** A basket before it is saved: the engine's own rules on it, and what is known about its tokens. */

const share = (bps: number | null) => (bps === null ? "no weight" : `${bps / 100}%`);

/** One item: its token and weight, then only what an agent has to weigh. What isn't known is named as such. */
function rowText(r: BasketCheckRow): string {
  const weight = `${share(r.weightBps)}${r.buyUsd === null ? "" : `, ${usd(r.buyUsd)} a batch`}`;
  if (r.token === CASH) return `- Stablecoins: ${weight}`;
  if (r.token === null || r.symbol === null) return `- ${untrusted(r.asked, 100)}: ${weight}; no token: ${untrusted(r.reason ?? "not known", 300)}`;
  const { placement, liquidity, price, marketCap, hold } = r;
  const best = placement?.best;
  const parts = [
    hold ? `NOT ALLOWED: ${untrusted(hold.reason, 200)}` : "",
    r.halted ? "HALTED by its issuer" : "",
    r.verified === false ? "address NOT verified" : "",
    placement ? `placement ${placement.state ?? "unknown"}: ${untrusted(placement.reason, 260)}` : "",
    best && best.token !== r.token ? `the rules rank ${untrusted(best.symbol, 24)} on ${best.chain} first` : "",
    liquidity ? `liquidity ${liquidity.grade}${liquidity.reason ? ` (${liquidity.reason})` : ""}` : "",
    price ? `price ${price.status ?? "not checked"}${price.status && price.reason ? ` (${price.reason})` : ""}` : "",
    marketCap ? `market cap ${marketCap.usd === null ? `unknown (${marketCap.reason ?? "no source"})` : usd(marketCap.usd)}` : "",
  ];
  return `- ${untrusted(r.symbol, 24)} on ${r.chain} ${r.token}: ${weight}; ${parts.filter(Boolean).join("; ")}`;
}

export function basketCheckText(c: BasketCheck): string {
  const next = c.refusal?.nextAction ? ` Next: ${untrusted(c.refusal.nextAction, 300)}` : "";
  return [
    c.refusal
      ? `This basket can't be saved: ${untrusted(c.refusal.message, 600)} (${c.refusal.code}).${next}`
      : "This basket can be saved as it is: pass `basket` to create_basket with a name.",
    ...c.items.map(rowText),
    ...(c.unverified.length > 0
      ? [`Not verified by any trusted source: ${c.unverified.map((u) => `${untrusted(u.symbol, 24)} on ${u.chain}`).join(", ")}. Tell the human before saving.`]
      : []),
    ...c.notes.map((n) => `Note: ${n}`),
  ].join("\n");
}

const Item = z.object({
  asset: z
    .string()
    .min(1)
    .max(40)
    .optional()
    .describe("A ticker (NVDA), gold or a crypto symbol: the engine picks the issuer's token and the chain. Or give token."),
  kind: AssetKind.optional().describe(
    "With asset. Give it whenever you know it: a symbol that is both a coin and a share is refused with the choices (code ambiguous). Ask the owner, never pick.",
  ),
  token: z.string().min(1).optional().describe('One token by its address, or "cash" for the stablecoin share (manual weights only).'),
  chain: ChainKey.optional().describe("With token: its chain, when it is not the basket's own."),
  alternatives: z
    .array(z.string().min(20))
    .max(MAX_ALTERNATIVES)
    .optional()
    .describe("With token: other tokens of the same asset on its chain, as in create_basket."),
  weightBps: z.number().int().min(1).max(10_000).optional().describe("With the mode manual only: basis points, 2500 is 25%."),
});

export function basketTools(): Tool[] {
  return [
    defineTool({
      name: "check_basket",
      title: "Check a basket before saving it",
      description: `Runs exactly the rules create_basket runs, and saves nothing: what passes here saves, and a refusal is the one saving would give. Items are tokens by address, or assets by ticker, for which the engine picks the issuer's token and the chain. Weights are yours (manual), equal, or by market cap, with a stablecoin share, a cap and a floor per token; they come out as basis points that add up to exactly 10000. For each token it says what the placement rules make of it at its share of amountUsd, its liquidity grade, whether its price is believed, whether its issuer halted it, and whether it is a known look-alike. What is not known is null with the reason: report it as unknown, never as fine. It measures nothing (get_liquidity does) and reads at most ${MAX_CHECKED_READS} tokens the catalog doesn't know. It says what is known, not what to buy. It checks a new basket: an edit of one that strategies buy meets their conditions when it is saved.`,
      inputSchema: {
        chain: ChainKey.describe("The basket's own chain: where its stablecoin share is kept, and a token without a chain."),
        items: z.array(Item).min(1).max(MAX_BASKET_ITEMS),
        weights: z
          .object({
            mode: WeightsMode.optional().describe("Default manual."),
            cashBps: z.number().int().min(0).max(9_999).optional().describe("Stablecoin share, basis points of the basket."),
            capBps: z.number().int().min(1).max(10_000).optional().describe("The most one token may have of the basket."),
            floorBps: z.number().int().min(1).max(10_000).optional().describe("The least one token may have of it."),
          })
          .optional()
          .describe("Manual weights alone must add up to 10000; with cashBps, capBps or floorBps they are proportions."),
        amountUsd: z.number().positive().max(1_000_000).describe("One typical batch over the whole basket, USD: a token is judged at its share of it."),
        deposit: z
          .object({ chain: ChainKey, coin: z.enum(["USDT", "USDC"]) })
          .optional()
          .describe("Where the money lands. Without it, moving money between chains is not counted."),
      },
      outputSchema: BasketCheck.shape,
      annotations: READ_ONLY,
      async run(args, { api }) {
        const check = await api.post("/api/baskets/check", args, BasketCheck, { timeoutMs: 60_000 });
        return { text: basketCheckText(check), data: { ...check } };
      },
    }),
  ];
}
