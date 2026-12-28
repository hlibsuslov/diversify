import { z } from "zod";
import {
  AssetCatalog,
  type AssetCatalog as AssetCatalogT,
  type AssetCatalogRow as AssetCatalogRowT,
  AssetKind,
  AssetTheme,
  AssetRepresentationGroup,
  BasketAlternatives,
  CLOSE_CONFIRMATION,
  Capabilities,
  ChainKey,
  MAINNET_CHAINS,
  MarketStatus,
  Operation,
  StrategyClosePreview,
  StrategyCloseResult,
  Strategy,
  Tradability,
  WithdrawalGroup,
  TransferRequest,
  PrimaryWallets,
  WalletResiduals,
  BenchmarkReport,
  type Operation as OperationT,
  type Tradability as TradabilityT,
  Placement,
  type Placement as PlacementT,
  LiquidityAnswer,
  type LiquidityAnswer as LiquidityAnswerT,
  type LiquidityGrade,
  type MeasureWait,
  MAX_BASKET_ITEMS,
  isPriceOnly,
  type VenueQuote,
} from "@diversify/shared";
import { TRADING_WORDS, untrusted, usd } from "./format.ts";

const MainnetChain = z.enum(MAINNET_CHAINS as [ChainKey, ...ChainKey[]]);

const pctText = (n: number | null) => (n === null ? "?" : `${n.toFixed(2)}%`);

/** What the panel's chain comparison shows beside the cost: why an option loses, how far a good one goes, and a stock's context. */
function comparisonText(o: PlacementT["options"][number]): string[] {
  const parts: string[] = [];
  if (o.why) parts.push(`why not: ${untrusted(o.why.text, 160)}`);
  if (o.comfortableUsd !== null) parts.push(`comfortable up to ${o.comfortableAtMax ? "at least " : ""}${compactUsd(o.comfortableUsd)}`);
  if (o.premiumPct !== null) parts.push(`${Math.abs(o.premiumPct).toFixed(2)}% ${o.premiumPct < 0 ? "below" : "above"} the share price`);
  if (o.session === "closed") parts.push("measured with the US market closed");
  if (o.betterVenue)
    parts.push(
      `${untrusted(o.betterVenue.venue, 40)} ${o.betterVenue.gainPct === null ? "quotes this buy" : `would pay ${o.betterVenue.gainPct.toFixed(2)}% more`}, but ${isPriceOnly(o.betterVenue.venue) ? "it is a price only: nothing can be bought there from here" : "is turned off here"}`,
    );
  if (o.wait) parts.push(waitText(o.wait));
  else if (o.queued) parts.push(`waiting for a measurement${o.position === null ? "" : ` (${o.position} in the queue)`}`);
  return parts.length ? [`    ${parts.join("; ")}`] : [];
}

export function placementText(p: PlacementT): string {
  return [
    `${p.kind.toUpperCase()} ${p.underlying ? untrusted(p.underlying, 16) : ""}${p.name ? ` (${untrusted(p.name, 40)})` : ""}, one buy ${usd(p.buyUsd)}. Read-only.`,
    `Rules: verified issuer address; not halted; issued on its chain${p.rules.allowBridged ? " (bridged copies allowed)" : ""}; liquidity proven by an executable quote at the buy size, with pools against stablecoins and majors of at least ${usd(p.rules.minLiquidityUsd)} or a market maker quoting it; impact and venue fees at most ${p.rules.maxOneWayCostPct}%; network fee within the strategy's limit; money can reach the chain.`,
    `Recommendation: ${untrusted(p.reason, 300)}`,
    ...(p.session ? [`US stock market now: ${p.session}.`] : []),
    ...p.options.map((o) => {
      const head = `- ${o.recommended ? "RECOMMENDED " : ""}${untrusted(o.symbol, 24)}${o.issuer ? ` by ${untrusted(o.issuer, 24)}` : ""} on ${o.chain} ${o.address}: ${o.eligible === true ? (o.ownerPicked ? "passes every rule, but the engine never chooses this issuer: only the owner may pick it" : "passes every rule") : o.eligible === null ? "data missing" : "fails a rule"}; cost per buy ${pctText(o.costPct.total)} (impact ${pctText(o.costPct.impact)}, network ${pctText(o.costPct.network)}, moving money ${pctText(o.costPct.funding)})`;
      const failed = o.checks.filter((c) => c.ok !== true).map((c) => `    ${c.ok === false ? "fails" : "unknown"} ${c.code}: ${untrusted(c.text, 160)}`);
      return [head, ...comparisonText(o), ...failed].join("\n");
    }),
    ...p.notes.map((n) => `Note: ${untrusted(n, 300)}`),
  ].join("\n");
}

const HOLDS_WORDS: Record<NonNullable<AssetCatalogRowT["holds"]>, string> = {
  physical: "holds it physically",
  futures: "holds futures: drifts from the spot price",
  miners: "shares of miners, not the metal",
  shares: "holds shares",
  bonds: "holds bonds",
  derivatives: "holds derivatives",
};

/** One line per asset: what it is, then the option the rules rank first and its cost, or why there is none. */
export function catalogText(c: AssetCatalogT, offset: number): string {
  const lines = c.rows.map((r) => {
    const o = r.candidate;
    const about = [
      `follows ${untrusted(r.underlyingName, 60)}`,
      ...(r.holds ? [HOLDS_WORDS[r.holds]] : []),
      ...(r.leverage === 1 ? [] : [`${r.leverage}x daily: decays over time`]),
      `1 token = ${r.unit.perToken ?? "an unknown number of"} ${r.unit.of.replace("_", " ")}`,
    ];
    const where = o ? `${untrusted(o.symbol, 24)}${o.issuer ? ` by ${untrusted(o.issuer, 24)}` : ""} on ${o.chain} ${o.address}` : "no token here";
    const verdict = r.best
      ? `best ${where}, cost per buy ${pctText(r.best.costPct)}`
      : `no option passes yet, first ${where}: ${r.why ? `${r.why.code}, ${untrusted(r.why.text, 160)}` : "unknown"}`;
    const extra = [
      ...(o?.minBuy ? [`orders from ${usd(o.minBuy.usd)}`] : []),
      ...(r.wait ? [waitText(r.wait)] : r.queued ? ["being measured"] : []),
      `${r.options} option${r.options === 1 ? "" : "s"}`,
    ];
    return `- ${untrusted(r.ticker, 24)} (${untrusted(r.name, 60)}): ${about.join("; ")}. ${verdict}; ${extra.join("; ")}`;
  });
  return [
    `${(c.kind ?? "every kind").toUpperCase()}${c.theme ? `, ${c.theme}` : ""}: ${c.rows.length ? `${offset + 1} to ${offset + c.rows.length} of ${c.total}` : `nothing here (${c.total} in all)`}, for a buy of ${usd(c.buyUsd)}. Read-only.`,
    ...(c.themes.length ? [`Themes: ${c.themes.map((t) => `${t.theme} ${t.count}`).join(", ")}.`] : []),
    ...(c.session ? [`US stock market now: ${c.session}.`] : []),
    ...lines,
  ].join("\n");
}

const compactUsd = (n: number | null) =>
  n === null ? "n/a" : n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}M` : n >= 1_000 ? `$${Math.round(n / 1_000)}k` : `$${n % 1 === 0 ? n : n.toFixed(2)}`;

const GRADE_WORDS: Record<LiquidityGrade, string> = {
  deep: "DEEP",
  ok: "OK",
  thin: "THIN (within the cost limit, above comfortable)",
  none: "NONE (doesn't fill at this size, or costs over the limit)",
  closed: "CLOSED (market closed)",
  unknown: "UNKNOWN (not measured, or the measurement is old)",
};

function ageText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 90 ? `${minutes} min` : minutes < 2_880 ? `${Math.round(minutes / 60)} h` : `${Math.round(minutes / 1_440)} days`;
}

const WAIT_WORDS: Record<MeasureWait["why"], string> = {
  budget: "today's measuring budget is used up",
  cooldown: "its venue failed several times",
  retry: "its venue didn't answer",
  buys: "real buys go first",
  queue_full: "the queue is full",
};
/** Why a token isn't measured now, and when it is tried next. */
const waitText = (w: MeasureWait): string => `not measured now: ${WAIT_WORDS[w.why]}${w.until ? `, next try ${w.until}` : ""}`;

/** One line per token: the grade first, then what a buy costs, how far it stays comfortable, how far it was tested, context, age. */
export function liquidityText(a: LiquidityAnswerT, nowMs: number = Date.now()): string {
  const lines = a.profiles.map((p) => {
    const parts = [`${p.chain} ${p.token}: ${GRADE_WORDS[p.grade]}`];
    if (p.buyCostPct !== null) parts.push(`a buy of ${compactUsd(p.buyUsd)} costs ${pctText(p.buyCostPct)} one way`);
    if (p.steps.length > 0)
      parts.push(p.comfortableUsd === null ? "not comfortable even at the smallest size" : `comfortable up to ${compactUsd(p.comfortableUsd)}`);
    if (p.testedUpToUsd !== null) parts.push(`tested up to ${compactUsd(p.testedUpToUsd)}`);
    if (p.marketMaker) parts.push("a market maker fills it (firm quotes with last look, often only in market hours)");
    parts.push(`context, not graded: pools ${compactUsd(p.poolsUsd)}, 24h volume ${compactUsd(p.volume24hUsd)}`);
    parts.push(p.checkedAt === null ? "never measured" : `measured ${ageText(nowMs - Date.parse(p.checkedAt))} ago${p.stale ? " (too old to grade)" : ""}`);
    if (p.wait) parts.push(waitText(p.wait));
    else if (p.queued) parts.push("queued for a measurement");
    return `- ${parts.join("; ")}`;
  });
  for (const u of a.unknown ?? []) lines.push(`- ${u.chain} ${u.address}: not in the catalog (find it with search_tokens, or have it imported first)`);
  if (a.pending > 0)
    lines.push(`${a.pending} measurement${a.pending === 1 ? "" : "s"} waiting in the queue (one at a time, behind real buys): ask again in a minute or two.`);
  return lines.join("\n");
}
import { ADDS, CHANGES, READ_ONLY, SAFE_WRITE, ToolError, defineTool, idField, type Tool, type ToolContext } from "./toolkit.ts";

/**
 * What an agent needs to choose assets and wind strategies down: capabilities of this installation, tradability measured
 * from quotes both ways (never from TVL), representations of one share across issuers, and closing a strategy without
 * deleting its history. Long work runs as a background operation read with get_operation_status.
 */

const pct = (n: number | null) => (n === null ? "n/a" : `${n.toFixed(2)}%`);

/** One line per basket stock that has a share from another issuer not listed yet. */
export function alternativesText(a: BasketAlternatives): string[] {
  return a.items
    .filter((i) => i.suggestions.length > 0)
    .map((i) => {
      const options = i.suggestions
        .slice(0, 3)
        .map(
          (s) =>
            `${untrusted(s.symbol, 24)} (${untrusted(s.provider, 16)}, ${s.token}${s.halted ? ", HALTED" : ""}, liquidity ${s.liquidityUsd === null ? "unknown" : usd(s.liquidityUsd)}, ${s.tradability ? TRADING_WORDS[s.tradability.tradingStatus] : "not assessed"}${s.note ? `; ${s.note}` : ""})`,
        )
        .join("; ");
      return `- ${untrusted(i.symbol ?? i.ticker, 24)} (${untrusted(i.provider, 16)})${i.room === 0 ? " [no room: 5 alternatives listed]" : ""}: ${options}`;
    });
}

/** What another venue offers for the same buy; a price-only venue says that no setting makes it a route. */
function offerText(a: VenueQuote): string {
  const how = isPriceOnly(a.source)
    ? `a price only${a.verified === false ? ", not verified by the venue" : ""}; nothing can be bought there from here`
    : "quotes only, not executable here";
  return `${a.source} (${how}) offers ${a.amountOut} base units out`;
}

export function tradabilityText(t: TradabilityT): string {
  const name = t.symbol ? untrusted(t.symbol, 24) : t.token;
  const lines = [
    `${name} (${t.chain} ${t.token}): ${t.status}; largest tradable size ${t.maxTradableUsd === null ? "none" : usd(t.maxTradableUsd)}; quoted ${t.checkedAt}.`,
  ];
  for (const s of t.sizes) {
    const quoted = s.alternatives.filter((a) => a.amountOut !== null);
    // The first venue that could become a route, and the first that can't.
    const offers = [quoted.find((a) => !isPriceOnly(a.source)), quoted.find((a) => isPriceOnly(a.source))].filter((a) => a !== undefined);
    lines.push(
      `- ${usd(s.usd)}: ${s.status}${s.reason ? ` (${untrusted(s.reason, 200)})` : ""}` +
        (s.buy
          ? `; buy impact ${s.buy.priceImpactBps === null ? "n/a" : pct(s.buy.priceImpactBps / 100)} via ${untrusted(s.buy.router ?? s.buy.source, 60)}`
          : "") +
        (s.roundTripCostPct !== null ? `; round trip costs ${pct(s.roundTripCostPct)}` : "") +
        (s.referenceDeviationPct !== null ? `; ${pct(s.referenceDeviationPct)} vs the share price` : "") +
        offers.map((a) => `; ${offerText(a)}`).join(""),
    );
    // From the chain's other stablecoins: straight, or through the hub (a conversion first), weighed against the buy above.
    const from = new Map<string, NonNullable<typeof s.paths>>();
    for (const p of s.paths ?? []) from.set(p.fromSymbol, [...(from.get(p.fromSymbol) ?? []), p]);
    for (const [symbol, paths] of from) {
      const parts = paths.map(
        (p) =>
          `${p.route === "via_hub" ? "through the hub" : "straight"} ${p.costPct === null ? `fails (${untrusted(p.error ?? "no quote", 120)})` : `${pct(p.costPct)} less than the buy above`}${p.best ? " (taken)" : ""}`,
      );
      lines.push(`  from ${untrusted(symbol, 12)}: ${parts.join("; ")}`);
    }
  }
  return lines.join("\n");
}

function operationText(op: OperationT): string {
  if (op.status === "running")
    return `Operation ${op.id} (${op.kind}) is running: ${op.progress.done}/${op.progress.total} done. Call get_operation_status with this id again.`;
  if (op.status !== "done") return `Operation ${op.id} (${op.kind}) ${op.status}: ${untrusted(op.error ?? "", 200)}`;
  if (op.kind === "tradability") {
    const parsed = z.array(Tradability).safeParse(op.result);
    if (parsed.success) return parsed.data.map(tradabilityText).join("\n\n");
  }
  return `Operation ${op.id} (${op.kind}) done.`;
}

/** Starts an operation and waits a little for it: small checks answer at once, long ones return the id to poll. */
async function startAndWait(ctx: ToolContext, path: string, body: unknown): Promise<{ text: string; data: Record<string, unknown> }> {
  let op = await ctx.api.post(path, body, Operation, { timeoutMs: 30_000 });
  const deadline = Date.now() + 20_000;
  while (op.status === "running" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    op = await ctx.api.get(`/api/operations/${encodeURIComponent(op.id)}`, Operation);
  }
  return { text: operationText(op), data: { operation: op } };
}

const sizesField = z
  .array(z.number().positive().max(1_000_000))
  .min(1)
  .max(11)
  .optional()
  .describe("USD sizes to quote, e.g. [0.01, 1, 10, 100, 1000]. Default [1, 10, 100].");

/** Read-only: open to any API key scope (quotes are read, nothing is traded). */
export function assetReadTools(): Tool[] {
  return [
    defineTool({
      name: "get_capabilities",
      title: "What this installation can do",
      description:
        "Chains enabled here, the venues on each (executable, or quotes only: Jupiter's /swap/v2/order reaches RFQ market makers and Ondo tokens but is not executed by this engine), reference price sources and whether they are configured, how many tokenized-stock tokens each issuer has in the catalog, and engine features. Read-only.",
      inputSchema: {},
      annotations: READ_ONLY,
      async run(_args, { api }) {
        const c = await api.get("/api/capabilities", Capabilities);
        const lines = [
          ...c.chains
            .filter((ch) => ch.enabled)
            .map((ch) => `${ch.chain}: ${ch.venues.map((v) => `${v.id}${v.executable ? "" : " (quotes only)"}`).join(", ")}`),
          `Reference prices: ${c.referencePrices
            .map(
              (r) =>
                `${r.id} ${r.configured ? "configured" : "NOT configured"}${r.extendedHours ? ", pre/after-hours" : ""}${r.overnight ? ", overnight while its quote moves" : ""}`,
            )
            .join("; ")}`,
          `Issuers in the catalog: ${c.issuers.map((i) => `${i.provider} on ${i.chain}: ${i.tokens} (${i.withLiquidity} with liquidity data)`).join("; ") || "none"}`,
        ];
        return { text: lines.join("\n"), data: { capabilities: c } };
      },
    }),
    defineTool({
      name: "get_market_status",
      title: "The US market now and the reference prices that cover it",
      description:
        "The US equity market right now: pre (04:00-09:30 New York), regular (09:30-16:00), post (16:00-20:00), overnight (20:00-04:00 into a trading day) or closed (weekends, holidays), when that changes, and which reference price sources price the share in each part of the day (regular, extended, overnight) and whether they are healthy. Tells why a stock buy runs or waits under a pricing policy (get_strategy_readiness gives a strategy's own next possible stock buy). Read-only.",
      inputSchema: {},
      annotations: READ_ONLY,
      async run(_args, { api }) {
        const m = await api.get("/api/market", MarketStatus);
        const lines = [
          `US market: ${m.phase} (at ${m.at}); changes at ${m.nextChangeAt}`,
          `Sources pricing the share: regular ${m.coverage.regular}, pre-market/after-hours ${m.coverage.extended}, overnight ${m.coverage.overnight}`,
          ...m.sources.map(
            (s) =>
              `- ${s.id}: ${s.configured ? s.state : "not configured"}${s.extendedHours ? ", pre/after-hours" : ""}${s.overnight ? ", overnight while its quote moves" : ""}`,
          ),
        ];
        return { text: lines.join("\n"), data: { market: m } };
      },
    }),
    defineTool({
      name: "get_tradability",
      title: "Can these tokens be bought and sold back, at which sizes",
      description:
        "Quotes each token both ways at each size (stablecoin -> token, then exactly that amount back): status per size (TRADABLE, TRADABLE_WITH_LIMITS, EXCESSIVE_PRICE_IMPACT, NO_BUY_ROUTE, NO_SELL_ROUTE, MARKET_CLOSED, REFERENCE_PRICE_UNAVAILABLE, PROVIDER_UNAVAILABLE, HALTED, UNKNOWN), price impact, round-trip cost, deviation from the share price for tokenized stocks, and better quotes from venues this engine does not execute through. Nothing is traded. UNKNOWN and PROVIDER_UNAVAILABLE never mean 'no liquidity'. At most 60 token sizes per call and one assessment at a time (quotes share the rate limit with real buys); many take a while: the answer then carries an operation id for get_operation_status.",
      inputSchema: {
        chain: ChainKey.describe("The tokens' chain."),
        tokens: z.array(z.string().min(1)).min(1).max(MAX_BASKET_ITEMS).describe("Token addresses."),
        sizesUsd: sizesField,
      },
      annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
      async run({ chain, tokens, sizesUsd }, ctx) {
        return startAndWait(ctx, "/api/tradability", { chain, tokens, ...(sizesUsd ? { sizesUsd } : {}) });
      },
    }),
    defineTool({
      name: "get_liquidity",
      title: "How liquid these tokens are, in one look",
      description: `Liquidity profile of up to ${MAX_BASKET_ITEMS} catalog tokens from the engine's own executable quotes (buy, then sell straight back) at $10, $100, $1,000 and $10,000 and at the token's own buy size: a grade at that size (deep, ok, thin, none, closed, unknown), what the buy costs one way, up to which size it stays comfortable (about 0.5% one way), and up to which size it was tested. Pools and 24h volume are shown as context and never graded. A token not measured lately is queued for a measurement (one at a time, behind real buys; tokenized stocks only in the US session), so a first look may say unknown and queued: ask again in a minute or two. check false only reads. Nothing is traded or signed.`,
      inputSchema: {
        tokens: z
          .array(
            z.object({
              chain: ChainKey.describe("The token's chain."),
              address: z.string().min(20).max(100).describe("Token address (catalog tokens only)."),
              buyUsd: z.number().positive().max(1_000_000).optional().describe("One buy of this token, USD (its weight times a typical batch). Default $100."),
            }),
          )
          .min(1)
          .max(MAX_BASKET_ITEMS),
        check: z.boolean().optional().describe("Queue a measurement for tokens not measured lately. Default true."),
      },
      annotations: { ...READ_ONLY, idempotentHint: false },
      async run({ tokens, check }, { api }) {
        const liquidity = await api.post("/api/liquidity", { tokens, ...(check !== undefined && { check }) }, LiquidityAnswer, { timeoutMs: 30_000 });
        return { text: liquidityText(liquidity), data: { liquidity } };
      },
    }),
    defineTool({
      name: "analyze_basket",
      title: "Tradability of a basket at an amount",
      description:
        "Quotes every token of a basket at its share of an amount (what one batch of that size would buy of it), both ways, as get_tradability does. Use it before funding a strategy with a small amount: it shows which tokens a batch can't buy at that size and why. For each tokenized stock it also lists the same share from other issuers on the chain (xStocks, Ondo, bStocks) that the item could take as fallbacks (BasketItem.alternatives): a fallback is bought only while the item's own token can't be. Nothing is traded.",
      inputSchema: { basketId: idField("Basket"), amountUsd: z.number().positive().max(1_000_000).describe("The batch size in USD.") },
      annotations: { ...READ_ONLY, idempotentHint: false, openWorldHint: true },
      async run({ basketId, amountUsd }, ctx) {
        const result = await startAndWait(ctx, `/api/baskets/${encodeURIComponent(basketId)}/tradability`, { amountUsd });
        const alternatives = await ctx.api.get(`/api/baskets/${encodeURIComponent(basketId)}/alternatives`, BasketAlternatives).catch(() => null);
        const lines = alternatives ? alternativesText(alternatives) : [];
        if (!lines.length) return result;
        return { ...result, text: `${result.text}\n\nFallbacks from other issuers (add with update_basket, items[].alternatives):\n${lines.join("\n")}` };
      },
    }),
    defineTool({
      name: "get_operation_status",
      title: "State and result of a background operation",
      description: "Progress of a background operation (get_tradability, analyze_basket) and, once done, its result. Operations are kept for a day.",
      inputSchema: { operationId: idField("Operation") },
      annotations: READ_ONLY,
      async run({ operationId }, { api }) {
        const op = await api.get(`/api/operations/${encodeURIComponent(operationId)}`, Operation);
        return { text: operationText(op), data: { operation: op } };
      },
    }),
    defineTool({
      name: "compare_asset_representations",
      title: "Every token of one share, by issuer and chain",
      description:
        "Shares only: a coin with the same letters (SUI, NEAR) is never listed here. Groups the catalog's tokenized-stock tokens of one underlying share (by ticker, with the ISIN where the issuer gives it): issuer, chain, multiplier, halted flag, liquidity and each one's last tradability assessment. They are different instruments (issuer, rights, liquidity), never treated as one: assess each with get_tradability before choosing.",
      inputSchema: { query: z.string().min(1).max(64).describe("Ticker or name, e.g. NVDA or Nvidia.") },
      annotations: READ_ONLY,
      async run({ query }, { api }) {
        const groups = await api.get(`/api/assets/representations?query=${encodeURIComponent(query)}`, z.array(AssetRepresentationGroup));
        if (!groups.length) return { text: `No tokenized share matches ${untrusted(query, 64)}.`, data: { groups } };
        const text = groups
          .map((g) =>
            [
              `${untrusted(g.underlying, 16)}${g.name ? ` (${untrusted(g.name, 40)})` : ""}${g.isin ? ` (ISIN ${untrusted(g.isin, 16)})` : ""}:`,
              ...g.representations.map(
                (r) =>
                  `- ${untrusted(r.symbol, 24)} by ${untrusted(r.provider, 24)} on ${r.chain} ${r.address}${r.halted ? ", HALTED" : ""}, liquidity ${r.liquidityUsd === null ? "unknown" : usd(r.liquidityUsd)}, ${r.tradability ? `last assessed ${r.tradability.status} (${TRADING_WORDS[r.tradability.tradingStatus]}; up to ${r.tradability.maxTradableUsd === null ? "nothing" : usd(r.tradability.maxTradableUsd)}${r.tradability.tradingStatus === "available_from" && r.tradability.fromUsd !== null ? `, from ${usd(r.tradability.fromUsd)}` : ""}) at ${r.tradability.checkedAt}` : "not assessed yet"}`,
              ),
            ].join("\n"),
          )
          .join("\n\n");
        return { text, data: { groups } };
      },
    }),
    defineTool({
      name: "recommend_asset_placement",
      title: "Where to buy an asset: issuer and chain",
      description:
        "For an asset the owner wants (a stock or ETF ticker such as NVDA or SPY, gold as XAU or gold, a crypto symbol, or one token by chain and address): every issuer's token of it on every chain, each checked against the placement rules (the issuer's own address, not halted, issued on that chain rather than bridged, liquidity deep enough for the buy or a market maker's quote at the size, impact and venue fees, the network fee within the strategy's limit, money able to reach the chain) and ranked by the expected cost of one buy (impact + network fee + moving the money there). Only an option that passes every rule is recommended. Uses the last assessments: options marked unknown need get_tradability first. Read-only.",
      inputSchema: {
        query: z.string().min(1).max(40).optional().describe("Ticker, gold/XAU, or crypto symbol. Or give chain and token."),
        kind: AssetKind.optional().describe(
          "With query: crypto, stock, etf or commodity. Give it whenever you know it: SUI, NEAR and others are both a coin and a share, and without a kind such a query is refused with the candidates (code ambiguous). Never pick one for the owner: ask.",
        ),
        chain: ChainKey.optional().describe("With token."),
        token: z.string().min(20).max(100).optional().describe("With chain: one token's address."),
        buyUsd: z.number().positive().max(1_000_000).describe("One buy of this asset, USD (its weight times a typical batch)."),
        depositChain: MainnetChain.optional().describe("Where the strategy's money lands."),
        depositCoin: z.enum(["USDT", "USDC"]).optional().describe("With depositChain."),
        strategyId: z.string().max(64).optional().describe("The strategy that buys it: its fee limit, vault and sends to a recipient are then counted."),
        maxFeePct: z.number().min(0.1).max(50).optional().describe("The strategy's fee limit, %. Default: the strategy's, else 2."),
      },
      annotations: READ_ONLY,
      async run({ query, kind, chain, token, buyUsd, depositChain, depositCoin, strategyId, maxFeePct }, { api }) {
        const body = {
          ...(query !== undefined && { query }),
          ...(kind !== undefined && { kind }),
          ...(chain !== undefined && { chain }),
          ...(token !== undefined && { token }),
          buyUsd,
          ...(depositChain !== undefined && { deposit: { chain: depositChain, coin: depositCoin ?? "USDT" } }),
          ...(strategyId !== undefined && { strategyId }),
          ...(maxFeePct !== undefined && { maxFeePct }),
        };
        const placement = await api.post("/api/assets/placement", body, Placement, { timeoutMs: 30_000 });
        return { text: placementText(placement), data: { placement } };
      },
    }),
    defineTool({
      name: "browse_assets",
      title: "Browse assets by kind and theme",
      description:
        "What can be bought here, by kind (crypto, stock, etf, commodity) and theme (funds: bonds, broad, tech, regions, ...; commodities: gold, silver, copper, oil_gas, uranium, ...). Each asset says what it follows, what stands behind it (the metal itself, futures that drift from the spot price, or shares of miners, which are not the metal), its unit, and the issuer and chain the placement rules rank first for one buy of buyUsd, or why none passes. Leveraged and inverse funds are listed only with theme leveraged. An asset not measured yet says so: a list measures nothing. Read-only; recommend_asset_placement compares one asset's options and has them measured.",
      inputSchema: {
        kind: AssetKind.describe("crypto, stock, etf or commodity. Bonds are the bonds theme of etf."),
        theme: AssetTheme.optional().describe("Left out: every theme but leveraged. The answer lists the kind's themes."),
        buyUsd: z.number().positive().max(1_000_000).optional().describe("One buy, USD. Default 5."),
        limit: z.number().int().min(1).max(50).optional().describe("Assets per page. Default 20."),
        offset: z.number().int().min(0).max(10_000).optional(),
      },
      annotations: READ_ONLY,
      async run(input, { api }) {
        const query = new URLSearchParams(Object.entries(input).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])));
        const catalog = await api.get(`/api/assets/catalog?${query}`, AssetCatalog);
        return { text: catalogText(catalog, input.offset ?? 0), data: { catalog } };
      },
    }),
    defineTool({
      name: "preview_strategy_close",
      title: "What closing a strategy would do",
      description:
        "Before close_strategy: its pot (what would be released or transferred), buys not signed yet (cancelled on close), buys already sent (they settle on chain first), open strategies on the same wallet the pot can move to, and blockers. Closing sells nothing and sends nothing anywhere. Read-only.",
      inputSchema: { strategyId: idField("Strategy") },
      annotations: READ_ONLY,
      async run({ strategyId }, { api }) {
        const p = await api.get(`/api/strategies/${encodeURIComponent(strategyId)}/close-preview`, StrategyClosePreview);
        const lines = [
          `${untrusted(p.name, 60)}: ${p.lifecycle}; ${p.closable ? "can be closed" : "can't be closed"}.`,
          `Pot: ${p.pot.length ? p.pot.map((x) => `${x.amount} base units of ${x.symbol ? untrusted(x.symbol, 16) : x.asset}${x.simulated ? " (paper)" : ""}`).join(", ") : "empty"}.`,
          `Cancelled on close: ${p.cancellable.length} unsigned buy(s). Still settling: ${p.unsettled.length}. One-time runs superseded: ${p.openRuns}.`,
          `Transfer targets: ${p.transferTargets.length ? p.transferTargets.map((t) => `${untrusted(t.name, 60)} [id ${t.strategyId}]`).join(", ") : "none (the pot can only be released)"}.`,
          ...p.blockers.map((b) => `- ${b.code}: ${untrusted(b.message, 200)}. Next: ${b.nextAction}`),
          p.note,
        ];
        return { text: lines.join("\n"), data: { preview: p } };
      },
    }),
  ];
}

/** Withdrawals sent together, as one operation (read-only: withdrawing is the owner's, in the panel). */
export function withdrawalTools(): Tool[] {
  return [
    defineTool({
      name: "get_transfer_status",
      title: "State of a withdrawal of several assets",
      description:
        "Withdrawals sent together (from the panel, or one send_assets) share a group id: how many went through, which are in flight, waiting (for the network, for gas) or failed, and per asset its phase, whether anything was signed (fundsStatus NOT_SENT: nothing could have left the wallet; UNVERIFIED: a signed transaction's fate isn't settled), the error as a code (RPC_RATE_LIMITED, RPC_FORBIDDEN, ...) and its transaction. Only the owner can retry a failed one, in the panel. Read-only.",
      inputSchema: { groupId: z.string().min(8).max(100).describe("The group id (Execution.groupId of any of them).") },
      annotations: READ_ONLY,
      async run({ groupId }, { api }) {
        const g = await api.get(`/api/withdrawals/${encodeURIComponent(groupId)}`, WithdrawalGroup);
        const lines = [
          `${g.transferred} of ${g.total} transferred; ${g.inFlight} in flight, ${g.waiting} waiting, ${g.failed} failed.`,
          ...g.items.map(
            (e) =>
              `- ${e.assetIn} ${e.amountIn} (base units): ${e.phase ?? e.status}${e.fundsStatus ? `, funds ${e.fundsStatus}` : ""}${e.txHash ? `, tx ${e.txHash}` : ""}${e.errorCode ? `, ${e.errorCode}` : ""}${e.error ? `: ${untrusted(e.error, 160)}` : ""} [id ${e.id}]`,
          ),
        ];
        return { text: lines.join("\n"), data: { group: g } };
      },
    }),
  ];
}

const requestLine = (t: TransferRequest) =>
  `- ${t.id}: ${t.status}, ${t.chain} ${t.fromWalletId} -> ${t.toWalletId} (${t.toAddress}): ${t.assets.map((a) => `${a.amount} of ${a.asset}`).join(", ")} (base units)` +
  `${t.note ? `; note: ${untrusted(t.note, 200)}` : ""}; asked by ${t.requestedBy} at ${t.createdAt}${t.status === "pending" ? `, expires ${t.expiresAt}` : ""}` +
  `${t.groupId ? `; follow with get_transfer_status ${t.groupId}` : ""}`;

/**
 * Transfers between the owner's own wallets: an agent may ask (admin scope), only the owner approves, in the panel. Nothing moves on
 * a request; an outside address is never possible here.
 */
export function transferRequestTools(): Tool[] {
  return [
    defineTool({
      name: "list_transfer_requests",
      title: "Transfer requests waiting for the owner",
      description:
        "Transfers between the owner's own wallets that an agent asked for: pending (waiting for the owner's approval in the panel, they lapse after 30 minutes), approved (with the group id to follow in get_transfer_status), rejected or expired. Read-only.",
      inputSchema: { status: z.enum(["pending", "approved", "rejected", "expired"]).optional() },
      annotations: READ_ONLY,
      async run({ status }, { api }) {
        const list = await api.get("/api/transfer-requests", z.array(TransferRequest), status ? { query: { status } } : undefined);
        return { text: list.length ? list.map(requestLine).join("\n") : "No transfer requests.", data: { requests: list } };
      },
    }),
    defineTool({
      name: "request_wallet_transfer",
      title: "Ask the owner to move free funds between their wallets",
      description:
        "Asks for a transfer of free balances (list_wallet_residuals: never what a strategy's pot or an open operation holds) from one of the owner's wallets to another of their wallets on the same chain. Nothing moves: the request waits for the owner, who approves or rejects it in the panel (Wallets); it lapses after 30 minutes. Bound to the two wallets, each asset and amount; the destination is always the owner's own wallet, never an address you give. Needs the admin scope; at most 20 wait at once.",
      inputSchema: {
        fromWalletId: idField("Source wallet"),
        toWalletId: idField("Destination wallet (the owner's own, same chain)"),
        assets: z
          .array(z.object({ asset: z.string().min(1).describe('"native" or the token address'), amount: z.string().regex(/^\d+$/).describe("Base units") }))
          .min(1)
          .max(20),
        note: z.string().max(300).optional().describe("Why, shown to the owner."),
      },
      annotations: ADDS,
      async run(args, { api }) {
        const t = await api.post("/api/transfer-requests", args, TransferRequest);
        return {
          text: `Transfer request ${t.id} waits for the owner's approval in the panel (Wallets) until ${t.expiresAt}. Nothing has moved. Check it with list_transfer_requests.`,
          data: { request: t },
        };
      },
    }),
  ];
}

/** Where the owner's money is and goes: the primary wallet per chain, and what a wallet holds that no strategy owns. Read-only. */
export function walletTools(): Tool[] {
  return [
    defineTool({
      name: "get_primary_wallet",
      title: "The owner's primary wallet per chain",
      description:
        "The wallet (or address-book address) the owner chose per chain as primary: where a closed strategy's money is returned to. Chains without one show a suggestion the owner has to confirm in the panel; an agent can't set it. Read-only.",
      inputSchema: {},
      annotations: READ_ONLY,
      async run(_args, { api }) {
        const p = await api.get("/api/primary-wallets", PrimaryWallets);
        const lines = [
          ...p.primary.map((w) => `- ${w.chain}: ${w.label ? `${untrusted(w.label, 60)} ` : ""}${w.address} (${w.kind}, set ${w.setAt})`),
          ...p.suggestions.map((s) => `- ${s.chain}: none set; suggested ${untrusted(s.label, 60)} ${s.address} (${s.reason}), for the owner to confirm`),
        ];
        return { text: lines.join("\n") || "No chain has a primary wallet, and none can be suggested.", data: p };
      },
    }),
    defineTool({
      name: "list_wallet_residuals",
      title: "What a wallet holds that no strategy owns",
      description:
        "Per asset of a wallet: its balance on chain, what the open pots of its strategies claim (per strategy), what buys and withdrawals not settled yet carry, and what is free (no strategy owns it: unassigned deposits, left-overs of closed strategies, gas). Use it before suggesting a withdrawal on a shared wallet. A negative free amount means the books claim more than the chain holds: run get_reconciliation. Read-only.",
      inputSchema: { walletId: idField("Wallet") },
      annotations: READ_ONLY,
      async run({ walletId }, { api }) {
        const r = await api.get(`/api/wallets/${encodeURIComponent(walletId)}/residuals`, WalletResiduals, { timeoutMs: 60_000 });
        const lines = r.assets.map(
          (a) =>
            `- ${untrusted(a.symbol, 16)}: balance ${a.balance}, claimed by pots ${a.claimedByPots}, in flight ${a.inFlight}, free ${a.free} (base units, ${a.decimals} decimals)${a.strategies.length ? `; ${a.strategies.map((s) => `${untrusted(s.name, 40)} (${s.lifecycle}) ${s.amount}`).join(", ")}` : ""}`,
        );
        return { text: [`Checked ${r.checkedAt}.`, ...lines].join("\n"), data: { residuals: r } };
      },
    }),
  ];
}

/** What the catalog really offers: the coverage benchmark's reports, and starting one. */
export function coverageTools(): Tool[] {
  const summary = (r: z.infer<typeof BenchmarkReport>) =>
    [
      `${r.chain}, ${r.finishedAt}: ${r.sampled} of ${r.catalog.reduce((n, c) => n + c.tokens, 0)} catalog tokens quoted (seed ${r.options.seed}).`,
      `Catalog: ${r.catalog.map((c) => `${untrusted(c.provider, 24)} ${c.tokens} (price ${c.withPrice}, market data ${c.withLiquidityData}, icon ${c.withIcon})`).join("; ")}.`,
      ...r.bySize.map(
        (b) =>
          `- ${usd(b.usd)}: ${b.usable} usable; ${Object.entries(b.counts)
            .map(([k, v]) => `${k} ${v}`)
            .join(", ")}${b.medianRoundTripPct !== null ? `; median round trip ${b.medianRoundTripPct.toFixed(1)}%` : ""}`,
      ),
      `Better quotes from venues this engine doesn't execute: ${r.betterElsewhere}. Usable: ${r.usable.map((u) => `${u.symbol ? untrusted(u.symbol, 16) : u.token} (up to ${u.maxTradableUsd === null ? "?" : usd(u.maxTradableUsd)})`).join(", ") || "none"}.`,
    ].join("\n");
  return [
    defineTool({
      name: "get_coverage",
      title: "What can really be bought, per chain",
      description:
        "The latest coverage benchmark of each enabled chain: the whole catalog counted per issuer (with a price, market data, an icon), and a seeded sample quoted both ways at each size, with how many are usable (TRADABLE or TRADABLE_WITH_LIMITS) and which ones. Answers 'which tokenized stocks can I buy for 10 USDT' from measurements, not by quoting a thousand tokens. A sample, not the whole catalog: say so. Read-only.",
      inputSchema: { chain: ChainKey.optional().describe("One chain; default every enabled chain with a report.") },
      annotations: READ_ONLY,
      async run({ chain }, { api }) {
        const caps = await api.get("/api/capabilities", Capabilities);
        const chains = chain ? [chain] : caps.chains.filter((c) => c.enabled).map((c) => c.chain);
        const latest: z.infer<typeof BenchmarkReport>[] = [];
        for (const c of chains) {
          const reports = await api.get(`/api/benchmarks/${encodeURIComponent(c)}`, z.array(BenchmarkReport));
          if (reports[0]) latest.push(reports[0]);
        }
        const missing = chains.filter((c) => !latest.some((r) => r.chain === c));
        const text = [
          ...latest.map(summary),
          ...(missing.length ? [`No benchmark yet for: ${missing.join(", ")} (start_coverage_benchmark, admin scope).`] : []),
        ].join("\n\n");
        return { text, data: { reports: latest } };
      },
    }),
    defineTool({
      name: "start_coverage_benchmark",
      title: "Measure a chain's coverage (background)",
      description:
        "Counts a chain's whole catalog per issuer and quotes a seeded random sample both ways at each size (default 60 tokens at $1, $10, $100): nothing is traded. Runs in the background at the lowest priority, yielding to real buys; one at a time. The same seed repeats on the same tokens, to compare before and after a change. Returns an operation id for get_operation_status; get_coverage reads the result. Needs the admin scope.",
      inputSchema: {
        chain: ChainKey,
        sample: z.number().int().min(1).max(300).optional().describe("Tokens to quote (default 60)."),
        sizesUsd: z.array(z.number().positive().max(1_000_000)).min(1).max(6).optional(),
        seed: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      async run({ chain, sample, sizesUsd, seed }, { api }) {
        const op = await api.post(
          "/api/benchmarks",
          { chain, ...(sample ? { sample } : {}), ...(sizesUsd ? { sizesUsd } : {}), ...(seed !== undefined ? { seed } : {}) },
          Operation,
        );
        return {
          text: `Benchmark started: operation ${op.id} (${op.progress.total} tokens). Follow it with get_operation_status; read it with get_coverage.`,
          data: { operation: op },
        };
      },
    }),
  ];
}

/** Admin scope: close and archive. */
export function assetAdminTools(): Tool[] {
  return [
    defineTool({
      name: "close_strategy",
      title: "Close a strategy (irreversible)",
      description: `Closes a strategy for good: switched off, unsigned buys cancelled (their money back in its pot first), open one-time runs superseded, and its pot released (stays in the wallet, set aside for no strategy) or transferred to another open strategy on the same wallet. Buys already sent settle; what they return follows the same choice; then it is archived. Nothing is sold, nothing is sent to any address, its history stays. Call preview_strategy_close first and get the human's explicit approval, then pass confirm "${CLOSE_CONFIRMATION}". Needs the admin scope.`,
      inputSchema: {
        strategyId: idField("Strategy"),
        transferToStrategyId: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe("Move the pot to this open strategy on the same wallet. Leave out to release it to the wallet."),
        confirm: z.string().describe(`Exactly "${CLOSE_CONFIRMATION}", after the human approved.`),
      },
      annotations: CHANGES,
      async run({ strategyId, transferToStrategyId, confirm }, { api }) {
        if (confirm !== CLOSE_CONFIRMATION) throw new ToolError(`Closing can't be undone: pass confirm "${CLOSE_CONFIRMATION}" once the human approved.`);
        const pot = transferToStrategyId ? { action: "transfer", strategyId: transferToStrategyId } : { action: "release" };
        const r = await api.post(`/api/strategies/${encodeURIComponent(strategyId)}/close`, { pot, confirm }, StrategyCloseResult);
        return {
          text: `Strategy ${untrusted(r.strategy.name, 60)} closed: ${r.cancelled} unsigned buy(s) cancelled, ${r.moved} pot credit(s) ${transferToStrategyId ? "transferred" : "released"}, ${r.supersededRuns} run(s) superseded. Now ${r.strategy.lifecycle}${r.strategy.lifecycle === "archived" ? "" : ": it is archived once its last buys settle"}.`,
          data: { result: r },
        };
      },
    }),
    defineTool({
      name: "archive_strategy",
      title: "Archive a strategy that holds nothing",
      description:
        "Archives a strategy that is off, has an empty pot and nothing in flight (otherwise use close_strategy). Its history stays readable. Needs the admin scope.",
      inputSchema: { strategyId: idField("Strategy") },
      annotations: SAFE_WRITE,
      async run({ strategyId }, { api }) {
        const s = await api.post(`/api/strategies/${encodeURIComponent(strategyId)}/archive`, {}, Strategy);
        return { text: `Strategy ${untrusted(s.name, 60)} archived.`, data: { strategy: s } };
      },
    }),
  ];
}
