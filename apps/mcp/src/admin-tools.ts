import { z } from "zod";
import {
  PricingPolicy,
  BaseUnits,
  Basket,
  BasketInput,
  ChainKey,
  Deposit,
  Execution,
  Overview,
  Settings,
  SettingsPatch,
  Strategy,
  StrategyInput,
  StrategyUpdate,
  Token,
  Wallet,
  WalletRole,
  defaultTriggerAssets,
  normalizeAsset,
  MAX_BASKET_ITEMS,
} from "@diversify/shared";
import { basketLine, nextRunsText, strategyLine, untrusted, untrustedJson, tokenDetailText, units, usd, walletLine } from "./format.ts";
import type { DiversifyClient } from "./client.ts";
import { depositPlacesText, notChosenText, placesOf, purchasesText } from "./strategy-places.ts";
import {
  ADDS,
  CHANGES,
  SAFE_WRITE,
  SPENDS,
  ToolError,
  addressField,
  amountFields,
  assetField,
  defineTool,
  findWallet,
  idField,
  issuesText,
  pageOf,
  toBaseUnits,
  tokenPath,
  type Shape,
  type Tool,
} from "./toolkit.ts";

// ---------- field definitions ----------

/** Descriptions the model sees for every strategy field. */
const STRATEGY_DOCS: Record<string, string> = {
  name: "Strategy name, up to 80 characters.",
  walletId:
    "Deposit wallet the strategy runs on: deposits arrive there and, with destination hold, what it buys stays there. Before creating, ask the human: a wallet of their choice (list_wallets), or a free address of its own that the engine picks (leave it out)? The answer names a wallet nobody chose: tell the human. If another strategy has the wallet, both share every deposit there. Its chain decides which baskets can be used.",
  triggerAssets:
    'What pays for the buys: token addresses, "*" for any token except the native coin, and "native" for the chain\'s coin (ETH, BNB, SOL). Leave it out and the strategy pays with the wallet chain\'s USDC and USDT (any token on a chain with no listed stablecoin). The native coin on a wallet pays the network fees, so "*" never spends it and "native" should be listed only when the owner asks for it.',
  retryMinutes:
    "How long a buy the market refused (the price moved, a venue failed) is tried again before its money returns to the pot, minutes (5-360, default 30).",
  gasWaitHours:
    'How long a batch that is due on its schedule may wait for a cheaper network fee on a chain with costly gas (Ethereum), whole hours 0-12, default 0 (never waits). It is bought once the base fee is at or under the median of the last 7 days, and when the hours are up whatever the fee; with less than a day of fee samples it does not wait. The lane shows wait code "gas" with the latest time. run_strategy_now and a manual buy are not held, nor is a transfer between chains; no limit changes. Suggest 12 for a strategy that buys daily or less often on Ethereum.',
  depositChains:
    'Chains the strategy also takes USDT and USDC on, besides those its baskets buy on: "ethereum", "bsc", "solana". It gets an address there (list_strategy_lanes), and what lands on it is moved to the chains it buys on, while the owner has "Moves between chains" on; until then the money waits there. For a human who can send cheaply on one chain and buys on another (USDT withdrawn to BNB Smart Chain for a Solana basket). Then triggerAssets may name only USDT and USDC. That wallet needs a little of its chain\'s coin for fees. Default: none; left out of an update, they stay.',
  laneWallets:
    'Which free wallet to use on a chain the strategy has none on yet: {"bsc":"wallet id"}. Left out, the engine picks one and the answer names it: tell the human. A wallet, once given, stays.',
  feePolicy:
    'What maxFeePct is held to: "individual" (default): every buy by itself; "portfolio": the batch as a whole, one buy up to maxLegFeePct; "hybrid": portfolio with a maxLegFeePct that you must give.',
  maxLegFeePct: "With feePolicy portfolio or hybrid: the most one buy's network fee may be of it, % (0.1-50). Null: three times maxFeePct.",
  unavailableFunds:
    'The share of a token that can\'t be bought right now: "keep" (default) saves it in the pot for that token, "redistribute" lets the batch spend it on the others.',
  onClose: 'What closing the strategy proposes for the money left in its pot: "ask" (default), "return_primary" or "keep". Only a suggestion.',
  percentBps: "Share of each deposit put into the pot, in basis points (2500 = 25%, 10000 = 100%).",
  allocation:
    'What to buy: {"mode":"basket","basketId":"..."} or a rotation {"mode":"rotation","period":"day"|"week"|"month","basketIds":[2-12 ids],"anchor":"ISO date, slot 0 starts here"}. ',
  catchUpBps:
    "Catch-up speed, basis points of each batch (0-10000) that go to the tokens furthest below their target weight; the rest is split by the weights. Buy-only, never sells. 0 (off, the default for new strategies): every batch by weights, whatever is held. 3000 (gently): every token keeps being bought and the holdings move to the weights over many batches. 10000 (fast): all of each batch to the tokens under target; with maxAssetsPerBuy 1 a small deposit is one swap into the most underweight token. With maxAssetsPerBuy below the number of basket tokens use more than 0, or every batch buys the same highest-weighted tokens. At 0, the tokens a small batch leaves out to stay within the fee limit are owed their share and go first in the next batches. A token taken out of the basket still counts in what is held. Wins over rebalance.",
  rebalance: 'Older form of catchUpBps, still accepted: "weights" = 0, "drift" = 10000. Ignored when catchUpBps is given.',
  maxAssetsPerBuy: `At most this many different tokens per batch (1-${MAX_BASKET_ITEMS}, default 1), "auto": as many as are worth making (with catchUpBps 0: a buy whose network fee is at most a quarter of maxFeePct, or at most $0.01 for a buy of $0.10 or more within maxFeePct, and a pot that pays for none of those buys one token; with a catch-up speed: every buy within maxFeePct), or "all": every token of the basket gets its weight's share of every batch. No buy is planned below the smallest one maxFeePct allows (one buy's network fee divided by maxFeePct/100). With a number or "auto" a leg below it is dropped and its share goes to the others; with "all" (and with a number in the adaptive and economy modes) it is kept in the pot for its token and bought once what is kept for it is worth a buy.`,
  executionMode:
    'How eagerly the strategy spends: "instant" (buys what is buyable now within its limits: what strategies made before this setting do), "adaptive" (buys the legs worth their network fee; with a number of tokens or "all" it accumulates the rest per token, with "auto" the money buys the tokens worth making now (network fee within a quarter of the limit, or a cent at most) and the others go first next time; the default for a new strategy) or "economy" (like adaptive, but a leg is bought only once its fee is within half of maxFeePct). Leave it out when updating to keep the current mode.',
  schedule:
    'When the pot is spent (never how much of it, nor at what price): {"mode":"per_deposit"} (default) | {"mode":"threshold","minBatchUsd":N} | {"mode":"interval","every":"hour"|"day"|"week","atUtc":"HH:MM","weekday":0-6}, one time in UTC | {"mode":"calendar","every":"day"|"week"|"month","times":["HH:MM",...],"timeZone":"Europe/Kyiv"} with "weekdays":[0-6] (0 = Sunday) for week or "monthDays":[1-31] for month, and "everyN" with "anchorDate" for every Nth day or week. Example, every other Monday and Thursday at 9 in Kyiv: {"mode":"calendar","every":"week","weekdays":[1,4],"everyN":2,"anchorDate":"2027-01-04","times":["09:00"],"timeZone":"Europe/Kyiv"}. The answer gives the next times (state.nextRuns): show them to the human. Counted from the last buy: a time already past since then makes the pot buy at once.',
  minBatchUsd: "Do not spend the pot until it holds at least this many USD (null = no minimum). Applies to every schedule.",
  maxFeePct:
    "No buy is planned whose network fee (the swap, plus an approval when it pays with a token) is above this percent of it (0.1-50, default 2). A pot smaller than that smallest buy keeps accumulating and waitingReason gives the numbers; a buy whose fee rose above the limit after planning goes back to the pot.",
  feeLevel: 'Network fee level: "economy" (default, cheapest), "standard" or "fast".',
  minDepositUsd: "Ignore deposits below this many USD (dust and spam). Null = none.",
  minTradeUsd: "Smallest single swap in USD. Null = none.",
  maxTradeUsd: "Largest single swap in USD. Null = none.",
  dailyCapUsd: "Most this strategy may spend per UTC day in USD. Null = none.",
  slippageBps: "Slippage tolerance in basis points (default 100 = 1%).",
  maxPriceImpactBps: "Skip a swap whose price impact exceeds this many basis points (default 300 = 3%).",
  minLiquidityUsd: "Skip tokens whose pool liquidity is below this many USD. Null = none.",
  stockRules:
    '{"maxPremiumPct":number|null,"tradingHours":"market_hours"|"any","closedMarket":"wait"|"last_close","maxLastClosePremiumPct":number|null}: every stock buy with a current share price must be within maxPremiumPct (default 2) of it (null: no premium limit, allowed only with STRICT_MARKET_HOURS and ANY_TIME_DEX). maxLastClosePremiumPct (ANY_TIME_DEX only, default null = off): while no current share price exists (nights, weekends) the DEX price may be at most this percent above the last close of the share, so a broken pool cannot fill far off it. tradingHours and closedMarket are the older form of pricingPolicy, still read: when you send only these, pricingPolicy follows them. Crypto legs are unaffected.',
  pricingPolicy:
    'When and against which price tokenized stocks are bought; crypto legs are unaffected. "STRICT_MARKET_HOURS": only in the regular US session (09:30-16:00 New York), with a current reference price. "EXTENDED_HOURS": also pre-market and after-hours (04:00-20:00 New York), only with a current extended-hours reference price; while no reference source prices those hours (get_capabilities: extendedHours) it behaves exactly like STRICT_MARKET_HOURS. "ADAPTIVE": the regular session as above, and outside it only when two independent current reference prices agree within the premium limit. "TWENTY_FOUR_SEVEN_VERIFIED": any time, but only with a verified current reference price, never without one (overnight the 24/5 quote of the issuer counts while it moves; weekends wait). "ANY_TIME_DEX" (the default for a new strategy unless the owner set another in Settings: get_settings): any time, at once; the premium is checked when a current reference price exists, otherwise (night, weekends) the buy goes at the DEX price, guarded by slippage, the price impact limit and the aggregator check. Every policy but STRICT_MARKET_HOURS and ANY_TIME_DEX needs stockRules.maxPremiumPct. Changing it is a change of plan: unsigned buys planned under the old one are replanned, and tokens set aside under the old policy are looked at again at once. get_market_status and get_strategy_readiness (stockWindow) say when the next stock buy could run. When both it and stockRules are sent, the policy wins; the older fields are stored to match.',
  dex: '"auto" (default, best quote across the chain\'s DEXes) or one DEX id.',
  destination:
    '{"mode":"hold"} keeps bought tokens in the wallet (default, the only value an agent key may create with). {"mode":"forward","address":"...","delivery":"forward"|"direct_or_defer"|"direct_or_forward"} sends them to an address-book address (list_address_book): "forward" buys to the wallet and sends on, "direct_or_defer" pays the address in the swap itself and waits where a route cannot, "direct_or_forward" does the same but forwards where a route cannot. The owner sets this in the panel: an API key, whatever its scope, is refused when it creates a strategy with a forward destination or changes the address or policy of an existing one (resend the current destination unchanged to edit other fields). A basket with tokens on several chain families (Ethereum or BNB Smart Chain, and Solana) delivers chain by chain: "address" is for the own family of the strategy and "family":{"evm"?:"...","solana"?:"..."} holds an address-book address for each other family the basket buys on (one EVM address covers Ethereum and BNB Smart Chain; it must be in the book on each chain). A strategy that forwards is refused without an address for every family its basket buys on.',
};

/**
 * The hours of the older stock rules name a pricing policy, and a default filled in here would name one for a caller who didn't: the
 * strategy would get STRICT_MARKET_HOURS in place of the owner's default. So nothing is filled in: what is left out the server knows.
 */
const createStockRules = z
  .object({
    ...StrategyInput.shape.stockRules.removeDefault().shape,
    tradingHours: z.enum(["market_hours", "any"]).optional(),
    closedMarket: z.enum(["wait", "last_close"]).optional(),
  })
  .optional();

const CREATE_FIELDS: Shape = {
  // No schema default for the payment assets: they depend on the wallet's chain, so create_strategy fills them in.
  triggerAssets: StrategyInput.shape.triggerAssets.removeDefault().optional(),
  walletId: StrategyInput.shape.walletId.optional(),
  stockRules: createStockRules,
};

/** Create: every field of StrategyInput except `enabled` (strategies are always created disabled). */
function strategyCreateShape(): Shape {
  const shape: Shape = { laneWallets: LANE_WALLETS };
  for (const [key, field] of Object.entries(StrategyInput.omit({ enabled: true }).shape)) {
    shape[key] = (CREATE_FIELDS[key] ?? field).describe(STRATEGY_DOCS[key] ?? key);
  }
  return shape;
}

/** Only the request carries it, so it is no field of a strategy. */
const LANE_WALLETS = StrategyUpdate.shape.laneWallets.describe(STRATEGY_DOCS.laneWallets!);

/** Update: the same fields, all optional and without defaults, so that omitted fields keep their current value. */
function strategyUpdateShape(): Shape {
  const shape: Shape = { strategyId: idField("Strategy"), laneWallets: LANE_WALLETS };
  for (const [key, field] of Object.entries(StrategyInput.omit({ enabled: true }).shape)) {
    let inner = field as z.ZodType;
    while (inner instanceof z.ZodDefault) inner = inner.removeDefault() as z.ZodType;
    shape[key] = inner.optional().describe(STRATEGY_DOCS[key] ?? key);
  }
  return shape;
}

const BASKET_DOCS = {
  name: "Basket name, up to 60 characters.",
  chain: "The basket's own chain: where every item without a `chain` of its own is bought.",
  description: "Short description (up to 300 characters).",
  sector: 'Sector or theme label for grouping, e.g. "AI", "Blue chips", "US tech stocks".',
  items: `1-${MAX_BASKET_ITEMS} tokens: [{token: address, weightBps, chain?, alternatives?: [address]}]. A basket can buy on several chains: give \`chain\` to each item that is not on the basket's own chain (for example "bsc" in a Solana basket) and keep it on such items when you resend the list. Weights are basis points and must add up to exactly 10000 (100%); each token once. Tokens are added to the catalog and risk-checked when the basket is saved. \`alternatives\` (up to 5, optional) lists other tokens on the item's chain that stand for the same thing, chosen by the owner: the planner buys the first one that is not set aside only while the item's own token is, and never a token that is not listed. What the alternatives hold counts toward the item's weight.`,
};

function definedOnly(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
}

async function currentStrategy(api: DiversifyClient, id: string) {
  return api.get(`/api/strategies/${encodeURIComponent(id)}`, Strategy);
}

/** Rule 1 of placement: said to the agent, so the owner hears it before money goes there. */
const unverifiedText = (b: z.infer<typeof Basket>): string =>
  b.unverified?.length
    ? `\nWARNING: no trusted source confirms the address of ${b.unverified.map((u) => `${untrusted(u.symbol, 24)} on ${u.chain} (${u.token})`).join(", ")}. A look-alike can carry any symbol: tell the owner.`
    : "";

/** The wallets a call names. The server has checked `laneWallets`. */
const walletsNamed = (walletId: string | undefined, laneWallets: unknown): ReadonlySet<string> => {
  const lanes = StrategyUpdate.shape.laneWallets.safeParse(laneWallets).data ?? {};
  return new Set([...(walletId === undefined ? [] : [walletId]), ...Object.values(lanes)]);
};

/** Only for names in a text about something already saved: never a reason to fail. */
const basketNames = (api: DiversifyClient) => api.get("/api/baskets", z.array(Basket)).catch(() => []);

/** Where a new strategy's money and purchases go, and what of it nobody chose: `named` holds the wallets the call gave. */
async function newPlacesText(api: DiversifyClient, s: Strategy, named: ReadonlySet<string>, destinationGiven: boolean): Promise<string> {
  const places = await placesOf(api, s);
  const picked = notChosenText(places.filter((p) => !named.has(p.walletId)));
  const stay = places.length > 1 ? "on the wallet of its chain" : "on that wallet";
  const buys = `What the strategy buys ${purchasesText(s, stay)}${destinationGiven ? "" : ": no other destination was given"}.`;
  const change =
    s.lanes.length > 0
      ? "delete_strategy and create it again with walletId and laneWallets"
      : "update_strategy with walletId, as long as no money went through the strategy";
  const ask =
    picked || !destinationGiven
      ? ` Tell the human both and ask whether that is right before set_strategy_enabled. For another wallet: ${change}. To have the purchases sent elsewhere, the owner sets the destination in the panel.`
      : "";
  return `\n${depositPlacesText(s, places)}.${picked && ` ${picked}`} ${buys}${ask} Next: agree the plan with the human, then set_strategy_enabled.`;
}

/** The wallets a change gave the strategy: on chains it had none on, or in place of the one it had. */
async function addedPlacesText(api: DiversifyClient, before: Strategy, after: Strategy, named: ReadonlySet<string>): Promise<string> {
  const had = new Set([before.walletId, ...before.lanes.map((l) => l.walletId)]);
  if ([after.walletId, ...after.lanes.map((l) => l.walletId)].every((id) => had.has(id))) return "";
  const added = (await placesOf(api, after)).filter((p) => !had.has(p.walletId));
  const picked = notChosenText(added.filter((p) => !named.has(p.walletId)));
  return `\nIt has a new address: ${depositPlacesText(after, added)}.${picked && ` ${picked} Tell the human, with its address.`}`;
}

/** Why a deposit went into no pot, when it did not. */
async function idleText(api: DiversifyClient, walletId: string): Promise<string> {
  const strategies = await api.get("/api/strategies", z.array(Strategy)).catch(() => null);
  const own = strategies?.filter((s) => s.lifecycle !== "archived" && (s.walletId === walletId || s.lanes.some((l) => l.walletId === walletId)));
  if (!own || own.some((s) => s.enabled)) return "";
  return own.length
    ? ` Its strategy is off (${own.map((s) => s.id).join(", ")}), so no pot took it: turn it on (set_strategy_enabled), then simulate the deposit again.`
    : " No strategy uses this wallet, so no pot took it.";
}

/** The mode a batch runs in; it is queued already, so not knowing is no failure. */
const modeText = (api: DiversifyClient) =>
  api.get("/api/overview", Overview).then(
    (o) => ` Engine mode: ${o.tradingMode.toUpperCase()}.`,
    () => "",
  );

/** The executions a run just queued: the newest ones of the strategy. */
async function queuedText(api: DiversifyClient, strategyId: string, count: number): Promise<{ text: string; ids: string[] }> {
  const page = await api.get("/api/executions", pageOf(Execution), { query: { strategyId, limit: Math.min(count, 100) } }).catch(() => null);
  const ids = page?.items.map((e) => e.id) ?? [];
  return { ids, text: ids.length ? ` Newest: ${ids.slice(0, 10).join(", ")}.` : "" };
}

async function currentBasket(api: DiversifyClient, id: string) {
  const baskets = await api.get("/api/baskets", z.array(Basket));
  const basket = baskets.find((b) => b.id === id);
  if (!basket) throw new ToolError(`No basket with id ${id}. Use list_baskets to see ids.`);
  return basket;
}

/** Creates, changes and deletes configuration. The server enforces the admin scope and its own limits. */
export function adminTools(): Tool[] {
  return [
    // ---------- baskets ----------
    defineTool({
      name: "create_basket",
      title: "Create a basket",
      description:
        "Create a basket: a named set of tokens with target weights, on one chain or several (`chain` on an item). Needs an API key with the admin scope. Before building one, check each token with search_tokens or get_token (liquidity, risk level, asset class, halted flag).",
      inputSchema: {
        name: BasketInput.shape.name.describe(BASKET_DOCS.name),
        chain: ChainKey.describe(BASKET_DOCS.chain),
        description: BasketInput.shape.description.describe(BASKET_DOCS.description),
        sector: BasketInput.shape.sector.describe(BASKET_DOCS.sector),
        items: BasketInput.shape.items.describe(BASKET_DOCS.items),
      },
      annotations: ADDS,
      async run(args, { api, resolveAssets }) {
        const input = BasketInput.safeParse(args);
        if (!input.success) throw new ToolError(`Invalid basket: ${issuesText(input.error)}`);
        const result = await api.post("/api/baskets", input.data, z.unknown(), { timeoutMs: 90_000 });
        const basket = Basket.safeParse(result);
        const lookup = await resolveAssets(input.data.items.map((i) => ({ chain: i.chain ?? input.data.chain, asset: i.token })));
        return {
          text: basket.success
            ? `Basket created.\n${basketLine(basket.data, lookup)}${unverifiedText(basket.data)}`
            : `Basket created.\n${untrustedJson(result)}`,
          data: { basket: basket.success ? basket.data : result },
        };
      },
    }),

    defineTool({
      name: "update_basket",
      title: "Update a basket",
      description:
        "Change a basket: its tokens, weights, name. Pass only the fields to change; the rest keep their value. `items` replaces the whole list (weights must add up to 10000): start from list_baskets, keep each item's `chain` and `alternatives`. The basket's own chain cannot change while strategies use the basket. If an enabled strategy buys this basket (list_strategies), the edit changes its next purchases: show the owner what changes (preview_next_split with these items) and get their yes first. Needs the admin scope.",
      inputSchema: {
        basketId: idField("Basket"),
        name: BasketInput.shape.name.optional().describe(BASKET_DOCS.name),
        chain: ChainKey.optional().describe(BASKET_DOCS.chain),
        description: z.string().max(300).optional().describe(BASKET_DOCS.description),
        sector: z.string().max(40).optional().describe(BASKET_DOCS.sector),
        items: BasketInput.shape.items.optional().describe(BASKET_DOCS.items),
      },
      annotations: CHANGES,
      async run({ basketId, ...changes }, { api, resolveAssets }) {
        const current = await currentBasket(api, basketId);
        const merged = BasketInput.safeParse({ ...BasketInput.parse(current), ...definedOnly(changes) });
        if (!merged.success) throw new ToolError(`Invalid basket: ${issuesText(merged.error)}`);
        const result = await api.put(`/api/baskets/${encodeURIComponent(basketId)}`, merged.data, z.unknown(), { timeoutMs: 90_000 });
        const basket = Basket.safeParse(result);
        const lookup = await resolveAssets(merged.data.items.map((i) => ({ chain: i.chain ?? merged.data.chain, asset: i.token })));
        return {
          text: basket.success ? `Basket updated.\n${basketLine(basket.data, lookup)}${unverifiedText(basket.data)}` : "Basket updated.",
          data: { basket: basket.success ? basket.data : result },
        };
      },
    }),

    defineTool({
      name: "delete_basket",
      title: "Delete a basket",
      description: "Delete a basket. Refused while a strategy that is not archived uses it. Needs the admin scope.",
      inputSchema: { basketId: idField("Basket") },
      annotations: CHANGES,
      async run({ basketId }, { api }) {
        const basket = await currentBasket(api, basketId);
        await api.delete(`/api/baskets/${encodeURIComponent(basketId)}`, z.unknown());
        return { text: `Basket ${untrusted(basket.name, 60)} [id ${basketId}] deleted.`, data: { basketId, deleted: true } };
      },
    }),

    // ---------- strategies ----------
    defineTool({
      name: "create_strategy",
      title: "Create a strategy (always disabled)",
      description:
        "Create an auto-buy strategy: which deposits feed its pot, which basket (or rotation) it buys, when it spends, how it rebalances, fee guard, stock rules, limits and destination. The strategy is ALWAYS created disabled; there is no way to enable it here. On a basket across chains it also starts with 'Moves between chains' off: each deposit buys on the chain it lands on, and only the owner turns the switch on, in the panel. Show the plan (preview_batch or quote_swap, get_wallet_gas) to the human and enable it with set_strategy_enabled only after explicit approval. Needs the admin scope.",
      inputSchema: strategyCreateShape(),
      annotations: ADDS,
      async run(args, { api }) {
        const input = StrategyInput.partial({ walletId: true }).safeParse({ ...args, triggerAssets: args.triggerAssets ?? ["*"], enabled: false });
        if (!input.success) throw new ToolError(`Invalid strategy: ${issuesText(input.error)}`);
        const { walletId, allocation } = input.data;
        // Without a wallet the strategy runs on its basket's chain, where the server gives it one.
        const chainOf = async () =>
          walletId === undefined
            ? (await currentBasket(api, allocation.mode === "basket" ? allocation.basketId : allocation.basketIds[0]!)).chain
            : (await findWallet(api, walletId)).chain;
        // Left out, the payment assets are that chain's stablecoins.
        const triggerAssets = args.triggerAssets === undefined ? defaultTriggerAssets(await chainOf()) : input.data.triggerAssets;
        const { stockRules, laneWallets } = args;
        const result = await api.post("/api/strategies", { ...input.data, triggerAssets, stockRules, laneWallets }, z.unknown());
        const strategy = Strategy.safeParse(result);
        return {
          text: strategy.success
            ? `Strategy created DISABLED [id ${strategy.data.id}]. It does nothing until it is enabled.\n${strategyLine(strategy.data, await basketNames(api))}${nextRunsText(strategy.data)}${await newPlacesText(api, strategy.data, walletsNamed(walletId, laneWallets), args.destination !== undefined)}`
            : "Strategy created disabled.",
          data: { strategy: strategy.success ? strategy.data : result },
        };
      },
    }),

    defineTool({
      name: "update_strategy",
      title: "Update a strategy",
      description:
        "Change a strategy's configuration. Pass only the fields to change; omitted fields keep their value, nested objects (allocation, schedule, stockRules, destination) are replaced whole. To change when stocks are bought, send pricingPolicy. This never changes whether the strategy is enabled (use set_strategy_enabled). Changing an enabled strategy takes effect on its next batch: get the human's approval first. Needs the admin scope.",
      inputSchema: strategyUpdateShape(),
      annotations: CHANGES,
      async run(args, { api }) {
        const { strategyId, laneWallets, ...changes } = args as { strategyId: string } & Record<string, unknown>;
        const current = await currentStrategy(api, strategyId);
        const base: Record<string, unknown> = StrategyInput.parse(current);
        // A caller that changes only `rebalance` means that: the current speed would otherwise win over it.
        if (changes.rebalance !== undefined && changes.catchUpBps === undefined) delete base.catchUpBps;
        const merged = StrategyInput.safeParse({ ...base, ...definedOnly(changes) });
        if (!merged.success) throw new ToolError(`Invalid strategy: ${issuesText(merged.error)}`);
        const result = await api.put(`/api/strategies/${encodeURIComponent(strategyId)}`, { ...merged.data, laneWallets }, z.unknown());
        const strategy = Strategy.safeParse(result);
        return {
          text: strategy.success
            ? `Strategy updated (${strategy.data.enabled ? "ENABLED" : "disabled"}).\n${strategyLine(strategy.data, await basketNames(api))}${nextRunsText(strategy.data)}${await addedPlacesText(api, current, strategy.data, walletsNamed(changes.walletId as string | undefined, laneWallets))}`
            : "Strategy updated.",
          data: { strategy: strategy.success ? strategy.data : result },
        };
      },
    }),

    defineTool({
      name: "delete_strategy",
      title: "Delete a strategy",
      description:
        "Delete a strategy: a draft, or an archived one. One money went through is refused with not_closed until close_strategy has archived it. Its purchases stay in the portfolio, unless the owner set history to be erased: then only the owner can delete it. Refused here while it is enabled. Needs the admin scope.",
      inputSchema: { strategyId: idField("Strategy") },
      annotations: CHANGES,
      async run({ strategyId }, { api }) {
        const strategy = await currentStrategy(api, strategyId);
        if (strategy.enabled) throw new ToolError(`Strategy ${untrusted(strategy.name, 60)} is enabled. Disable it with set_strategy_enabled first.`);
        await api.delete(`/api/strategies/${encodeURIComponent(strategyId)}`, z.unknown());
        const pot = strategy.state.potUsd ? ` Its pot held ${usd(strategy.state.potUsd)}.` : "";
        return { text: `Strategy ${untrusted(strategy.name, 60)} [id ${strategyId}] deleted.${pot}`, data: { strategyId, deleted: true } };
      },
    }),

    defineTool({
      name: "run_strategy_now",
      title: "Spend a strategy's pot now",
      description:
        "Spend the strategy's pot immediately, ignoring its schedule, minimum batch and fee guard. Stock legs of a strategy that buys stocks during the US session only still wait for the open. In live mode this trades real funds. Refused while the kill switch is on or the pot is empty. Counts toward the owner's daily limit for buying by keys (get_permissions shows what is left); money a key added with fund_strategy isn't counted again, and a run larger than what is left is refused whole (buy_limit). Run preview_batch first, show the result to the human and call this only after explicit approval. Needs the admin scope.",
      inputSchema: {
        strategyId: idField("Strategy"),
        confirm: z.literal(true).describe("Must be true: confirms the human approved spending the pot now."),
      },
      annotations: SPENDS,
      async run({ strategyId }, { api }) {
        const strategy = await currentStrategy(api, strategyId);
        const result = await api.post(`/api/strategies/${encodeURIComponent(strategyId)}/run-now`, {}, z.object({ executions: z.number() }), {
          timeoutMs: 90_000,
        });
        const mode = await modeText(api);
        const queued = await queuedText(api, strategyId, result.executions);
        return {
          text: `Strategy ${untrusted(strategy.name, 60)}: ${result.executions} execution(s) queued.${mode}${queued.text} Follow them with list_executions, strategyId ${strategyId}.`,
          data: { strategyId, executions: result.executions, executionIds: queued.ids },
        };
      },
    }),

    // ---------- tokens ----------
    defineTool({
      name: "import_token",
      title: "Import a token into the catalog",
      description:
        "Add a token by address to the catalog (reads its metadata on-chain, fetches market data, runs the risk checks) and return it. Use it for tokens search_tokens does not find. Only the public address leaves the engine. Needs the admin scope.",
      inputSchema: { chain: ChainKey.describe("Chain key, e.g. ethereum, bsc, solana."), address: addressField },
      annotations: SAFE_WRITE,
      async run({ chain, address }, { api }) {
        const result = await api.post("/api/tokens/import", { chain, address }, z.unknown(), { timeoutMs: 90_000 });
        const token = Token.safeParse(result);
        return {
          text: token.success ? `Imported.\n${tokenDetailText(token.data)}` : "Imported.",
          data: { token: token.success ? token.data : result },
        };
      },
    }),

    defineTool({
      name: "set_token_favorite",
      title: "Mark a token as favorite",
      description: "Set or clear the favorite flag of a catalog token (a bookmark in the admin panel; it has no trading effect). Needs the admin scope.",
      inputSchema: {
        chain: ChainKey.describe("Chain key, e.g. ethereum, bsc, solana."),
        address: addressField,
        favorite: z.boolean().describe("true to mark, false to clear."),
      },
      annotations: SAFE_WRITE,
      async run({ chain, address, favorite }, { api }) {
        const result = await api.patch(tokenPath(chain, address), { favorite }, z.unknown());
        const token = Token.safeParse(result);
        const label = token.success ? untrusted(token.data.symbol, 24) : address;
        return { text: `${label} ${favorite ? "marked as favorite" : "is no longer a favorite"}.`, data: { token: token.success ? token.data : result } };
      },
    }),

    // ---------- settings ----------
    defineTool({
      name: "update_settings",
      title: "Update engine settings",
      description:
        "Change global limits and engine options: global per-trade and daily USD caps, gas reserve per chain, gas top-up, confirmations, deposit age guard, market-data sources and the pricing policy new strategies start on. Pass only what changes; nested objects are merged with the current values. Cannot change trading mode or the kill switch. Needs the admin scope.",
      inputSchema: {
        globalMaxTradeUsd: z
          .number()
          .nonnegative()
          .nullable()
          .optional()
          .describe("Cap for any single trade in USD across all strategies; null removes the cap."),
        globalDailyCapUsd: z.number().nonnegative().nullable().optional().describe("Cap for all trades per UTC day in USD; null removes the cap."),
        gasReserve: z
          .record(
            z.string(),
            BaseUnits.refine((v) => BigInt(v) > 0n, "must be above 0"),
          )
          .optional()
          .describe(
            'Native coin kept untouched for fees, per chain, in base units and above 0, e.g. {"ethereum":"5000000000000000"}. Merged with the current map.',
          ),
        confirmations: z
          .record(z.string(), z.number().int().min(0).max(200))
          .optional()
          .describe("Confirmations to wait per chain. Merged with the current map."),
        maxDepositAgeSec: SettingsPatch.shape.maxDepositAgeSec.describe(
          "Deposits older than this many seconds when first seen are recorded but not traded (min 60).",
        ),
        marketData: z
          .object({ dexscreener: z.boolean().optional(), tokenLists: z.boolean().optional() })
          .optional()
          .describe("Which public market-data sources are used (only token addresses are sent)."),
        gasTopUp: z
          .object({ enabled: z.boolean().optional(), refillMultiple: z.number().min(1).max(10).optional() })
          .optional()
          .describe("Swap part of a token batch to the native coin when the wallet runs low on gas."),
        defaultPricingPolicy: PricingPolicy.optional().describe(
          "The pricing policy a new strategy starts on when it names none (see create_strategy pricingPolicy). Saved strategies keep theirs. Change it only when the human asked.",
        ),
      },
      annotations: CHANGES,
      async run(args, { api }) {
        const changes = definedOnly(args);
        if (Object.keys(changes).length === 0) throw new ToolError("Nothing to change: pass at least one setting.");
        const current = await api.get("/api/settings", Settings);
        const patch: Record<string, unknown> = { ...changes };
        if (args.gasReserve) patch.gasReserve = { ...current.gasReserve, ...args.gasReserve };
        if (args.confirmations) patch.confirmations = { ...current.confirmations, ...args.confirmations };
        if (args.marketData) patch.marketData = { ...current.marketData, ...definedOnly(args.marketData) };
        if (args.gasTopUp) patch.gasTopUp = { ...current.gasTopUp, ...definedOnly(args.gasTopUp) };
        const parsed = SettingsPatch.safeParse(patch);
        if (!parsed.success) throw new ToolError(`Invalid settings: ${issuesText(parsed.error)}`);
        const result = await api.patch("/api/settings", parsed.data, z.unknown());
        const settings = Settings.safeParse(result);
        return { text: `Settings updated: ${Object.keys(changes).join(", ")}.`, data: { settings: settings.success ? settings.data : result } };
      },
    }),

    // ---------- wallets and test deposits ----------
    defineTool({
      name: "derive_wallet",
      title: "Derive a new wallet",
      description:
        "Create the next wallet from the owner's recovery phrase for a chain (EVM or Solana), usually the address of a new strategy. The key stays encrypted in the vault and is never shown. Returns the public address for the human to fund. Needs the admin scope and an unlocked vault with a phrase.",
      inputSchema: {
        chain: ChainKey.describe("Chain the wallet is for."),
        label: z.string().min(1).max(64).describe("Name shown in the admin panel."),
        role: WalletRole.default("deposit").describe('"deposit" (default; strategies run on these) or "vault".'),
      },
      annotations: ADDS,
      async run({ chain, label, role }, { api }) {
        const result = await api.post("/api/wallets", { mode: "derive", chain, label, role }, z.unknown());
        const wallet = Wallet.safeParse(result);
        return {
          text: wallet.success
            ? `Wallet derived. Tell the human to send funds to this address; the key is not shown.\n${walletLine(wallet.data)}`
            : "Wallet derived.",
          data: { wallet: wallet.success ? wallet.data : result },
        };
      },
    }),

    defineTool({
      name: "simulate_deposit",
      title: "Simulate a deposit (test funds)",
      description:
        "Record a fake incoming deposit on a wallet to exercise its enabled strategies. No real funds exist behind it, and everything it triggers runs in paper mode even when the engine is live. Only enabled strategies receive it. Needs the admin scope.",
      inputSchema: { walletId: idField("Wallet"), asset: assetField("Deposited asset"), ...amountFields },
      annotations: ADDS,
      async run(a, { api, resolveAssets }) {
        const wallet = await findWallet(api, a.walletId);
        const asset = normalizeAsset(wallet.chain, a.asset);
        const info = (await resolveAssets([{ chain: wallet.chain, asset }]))(wallet.chain, asset);
        const amount = toBaseUnits(a, info, asset);
        const result = await api.post("/api/deposits/simulate", { walletId: a.walletId, asset, amount }, z.unknown(), { timeoutMs: 45_000 });
        const deposit = Deposit.safeParse(result);
        return {
          text: `Simulated deposit of ${units(amount, info)} recorded on ${untrusted(wallet.label, 40)} (${wallet.chain}). It is paper-only.${deposit.success ? ` [id ${deposit.data.id}]` : ""}${await idleText(api, wallet.id)}`,
          data: { deposit: deposit.success ? deposit.data : result },
        };
      },
    }),
  ];
}
