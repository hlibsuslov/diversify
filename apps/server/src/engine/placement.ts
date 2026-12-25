import {
  CHAINS,
  COMMODITY_ALIASES,
  COMMODITY_TOKENS,
  DEFAULT_PLACEMENT_RULES,
  NATIVE,
  TokenQuery,
  trustTier,
  TrustTier,
  OWNER_PICKED_STOCK_PROVIDERS,
  TRUSTED_STOCK_PROVIDERS,
  assetKindOf,
  comparePlacements,
  commodityToken,
  fundingPctOf,
  isBridgedCopy,
  isLookalike,
  isUsMarketOpen,
  type LaneRoute,
  listingHold,
  normalizeAsset,
  placementQuote,
  placementReason,
  rankPlacements,
  shareTicker,
  stockCompany,
  type AssetKind,
  type ChainKey,
  type Placement,
  type PlacementCandidate,
  type PlacementContext,
  type PlacementMatch,
  type PlacementOption,
  type PlacementRequest,
  type RankedPlacement,
  type Token,
} from "@diversify/shared";
import type { FeeLevel } from "../chains/types.ts";
import { plannedTransfers } from "./delivery.ts";
import { buyFee } from "./fees.ts";
import { laneRoutesNow } from "./lane-route-gas.ts";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Store } from "../db/store.ts";
import { MEASURED_PER_PLACEMENT, type LiquidityWatch } from "./liquidity-watch.ts";
import type { PriceService } from "./prices.ts";
import { type RepresentationGroup, representationsOf } from "./representations.ts";
import { lastTradability, orderMinimum } from "./tradability.ts";

/**
 * Gathers the inputs of an asset placement (packages/shared/src/placement.ts): every token of the asked asset in the catalog, by
 * issuer and chain, with the last executable quote, the pools, each chain's network fee now and what bringing the money there
 * costs. Read-only: quotes are the last assessments (get_tradability makes new ones), nothing is sent.
 */

export class PlacementError extends Error {
  readonly code: string;
  readonly nextAction: string;
  /** Code "ambiguous": what the symbol may mean. */
  readonly candidates: PlacementMatch[] | undefined;
  constructor(code: string, message: string, nextAction: string, candidates?: PlacementMatch[]) {
    super(message);
    this.name = "PlacementError";
    this.code = code;
    this.nextAction = nextAction;
    this.candidates = candidates;
  }
}

export interface PlacementDeps {
  store: Store;
  chains: Pick<ChainRegistry, "get" | "enabled">;
  prices: Pick<PriceService, "valueUsd">;
  /** Options with no quote, or an old one, are queued for a measurement (check on view). */
  liquidity?: Pick<LiquidityWatch, "enqueueSpare" | "position" | "waitOf">;
  now?: () => Date;
}

/** A token of an asset, with what is known about its address and who issued it. */
export interface PlacementToken {
  token: Token;
  native: boolean | null;
  verified: boolean;
  issuer: string | null;
}

export interface ResolvedAsset {
  kind: AssetKind;
  underlying: string | null;
  name: string | null;
  tokens: PlacementToken[];
}

function stockIssuerVerified(t: Token): boolean {
  return t.stock !== null && (TRUSTED_STOCK_PROVIDERS as readonly string[]).includes(t.stock.provider);
}

export function placementToken(t: Token): PlacementToken {
  const pinned = commodityToken(t.chain, t.address);
  if (pinned) return { token: t, native: pinned.native, verified: true, issuer: pinned.issuer };
  if (t.stock)
    return { token: t, native: true, verified: (stockIssuerVerified(t) || t.verified) && !isLookalike(t.chain, t.address), issuer: t.stock.provider };
  // Crypto: issuance is not known from any verified source yet; a known bridge copy (by name or address) still reads as one.
  // Verified means the address is vouched for (rule 1: issuer list, pinned, CoinGecko-matched); a curated list alone is not enough.
  return { token: t, native: isBridgedCopy(t) ? false : null, verified: trustTier(t) === TrustTier.vouched, issuer: null };
}

/** A commodity: the issuers' pinned tokens on every chain, and whatever else the catalog ties to them (bridged copies: not native). */
function resolveCommodity(store: Store, commodity: string): ResolvedAsset {
  const tokens: ResolvedAsset["tokens"] = [];
  const seen = new Set<string>();
  const add = (r: ResolvedAsset["tokens"][number]) => {
    const key = `${r.token.chain}:${normalizeAsset(r.token.chain, r.token.address)}`;
    if (seen.has(key)) return;
    seen.add(key);
    tokens.push(r);
  };
  const held = COMMODITY_TOKENS.filter((x) => x.underlying === commodity).flatMap((c) => {
    const t = store.getToken(c.chain, c.address);
    return t ? [{ c, t }] : [];
  });
  // Pinned first: an address the issuer published keeps its pinned values over what a catalog match says about it.
  for (const { t } of held) add(placementToken(t));
  for (const { c, t } of held) {
    for (const other of store.sameAssetElsewhere(t)) {
      const o = store.getToken(other.chain, other.address);
      if (o) add({ token: o, native: false, verified: o.verified && !isLookalike(o.chain, o.address), issuer: c.issuer });
    }
  }
  if (tokens.length === 0)
    throw new PlacementError(
      "not_in_catalog",
      `No ${commodity} token is in the catalog`,
      "Import the issuer's token first (import_token), e.g. XAUt on Ethereum.",
    );
  return { kind: "commodity", underlying: commodity, name: COMMODITY_TOKENS.find((c) => c.underlying === commodity)?.name ?? null, tokens };
}

/** What an asset is and every token of it in the catalog. Throws a PlacementError: `ambiguous`, `not_found` or `not_in_catalog`. */
export function resolveAsset(store: Store, req: Pick<PlacementRequest, "query" | "kind" | "chain" | "token">): ResolvedAsset {
  const pinned = req.chain && req.token ? commodityToken(req.chain, req.token) : null;
  if (pinned) return resolveCommodity(store, pinned.underlying);

  // One token named by address: its asset's other tokens with it.
  if (req.chain && req.token) {
    const t = store.getToken(req.chain, normalizeAsset(req.chain, req.token));
    if (!t)
      throw new PlacementError("not_in_catalog", `That token is not in the catalog of ${CHAINS[req.chain].name}`, "Find it with search_tokens, or import it.");
    if (t.stock) {
      const ticker = shareTicker(t);
      return { kind: assetKindOf(t), underlying: ticker, name: stockCompany(ticker), tokens: store.sameShare(t).map(placementToken) };
    }
    const others = store.sameAssetElsewhere(t).flatMap((o) => store.getToken(o.chain, o.address) ?? []);
    return { kind: "crypto", underlying: t.symbol, name: t.name, tokens: [t, ...others].map(placementToken) };
  }

  return resolveSymbol(store, (req.query ?? "").trim(), req.kind);
}

/**
 * An asset by its symbol or name. The kind decides between a coin and a share with the same letters (SUI is a coin and Sun Communities);
 * without one, a symbol that is both is answered with what it may mean, never with one of them. Stocks and funds share one set of
 * tickers, so either kind finds both.
 */
function resolveSymbol(store: Store, q: string, kind: AssetKind | undefined): ResolvedAsset {
  const asked = q.toUpperCase();
  const wants = (...kinds: AssetKind[]) => kind === undefined || kinds.includes(kind);
  const commodity = wants("commodity") ? COMMODITY_ALIASES[asked] : undefined;
  const groups = wants("stock", "etf") ? representationsOf(store, q) : [];
  const tickers = groups.filter((g) => g.underlying === asked);
  const ticker = tickers[0];
  // Crypto by symbol: only a verified, ranked token, then its deployments by CoinGecko id. Never every token with that symbol.
  // Deepest first among the exact symbols, as before searches were ranked by market cap: the token the placement starts from.
  const coins = wants("crypto")
    ? store
        .queryTokens(TokenQuery.parse({ q, assetClass: "crypto", verified: true, limit: 20, sort: "liquidity" }))
        .items.filter((t) => t.symbol.toUpperCase() === asked && assetKindOf(t) === "crypto" && !isLookalike(t.chain, t.address))
    : [];
  const known = coins.find((t) => t.rank !== null);
  const hit = known ?? coins[0];
  // A metal's symbol (XAUT, PAXG) is also what its other deployments are called: those are no other asset.
  const meanings: PlacementMatch[] = [
    ...(commodity ? [{ kind: "commodity" as const, symbol: commodity, name: null }] : []),
    ...tickers.map((g) => {
      const first = g.representations[0]!;
      return { kind: shareKind(store, g), symbol: g.underlying, name: g.name, chain: first.chain as ChainKey, token: first.address };
    }),
    ...(hit && !commodity ? [{ kind: "crypto" as const, symbol: hit.symbol, name: hit.name, chain: hit.chain, token: hit.address }] : []),
  ];
  if (new Set(meanings.map((m) => (m.kind === "etf" ? "stock" : m.kind))).size > 1)
    throw new PlacementError(
      "ambiguous",
      `${asked} is the symbol of several assets: ${meanings.map((m) => `${m.name ?? m.symbol} (${m.kind})`).join(", ")}`,
      "Ask again with kind (crypto, stock, etf or commodity), or name one token by chain and token.",
      meanings,
    );
  if (commodity) return resolveCommodity(store, commodity);

  // A ranked coin comes before a company whose name only contains the query: UNI is Uniswap, not Universal Display. An unranked one
  // doesn't: "Apple" is the company, whatever coin took its name.
  const group = ticker ?? (known ? undefined : groups[0]);
  if (group) {
    const tokens = group.representations.flatMap((r) => store.getToken(r.chain as ChainKey, r.address) ?? []).map(placementToken);
    return { kind: shareKind(store, group), underlying: group.underlying, name: group.name, tokens };
  }

  if (!hit)
    throw new PlacementError("not_found", `Nothing in the catalog matches ${q}`, "Search the catalog (search_tokens), or name the token by chain and address.");
  const others = store.sameAssetElsewhere(hit).flatMap((o) => store.getToken(o.chain, o.address) ?? []);
  return { kind: "crypto", underlying: hit.symbol, name: hit.name, tokens: [hit, ...others].map(placementToken) };
}

function shareKind(store: Store, g: RepresentationGroup): AssetKind {
  const first = g.representations[0];
  const token = first && store.getToken(first.chain as ChainKey, first.address);
  return token ? assetKindOf(token) : "stock";
}

/** Stands for the stablecoin a buy pays with: only that it is a token (which is approved first) counts. */
const STABLECOIN = "stablecoin";

type Reads = Pick<PlacementDeps, "store" | "chains" | "liquidity">;

/** What a strategy's buy pays for besides the swap and its approval, and its limit; without a strategy, a plain wallet's buy. */
export interface BuyTerms {
  level: FeeLevel;
  transfers: number;
  /** The chain whose wallet is a vault: its swaps cost more. */
  vaultOn: ChainKey | null;
  maxFeePct: number;
}

export function buyTerms(store: Store, strategyId: string | undefined): BuyTerms {
  const s = strategyId === undefined ? null : store.getStrategy(strategyId);
  if (!s) return { level: "standard", transfers: 0, vaultOn: null, maxFeePct: 2 };
  const vault = store.getWallet(s.walletId)?.keySource === "contract";
  return { level: s.feeLevel as FeeLevel, transfers: plannedTransfers(s.destination), vaultOn: vault ? s.chain : null, maxFeePct: s.maxFeePct };
}

/** What one buy costs in network fees on each chain that is on, USD, by the executor's own rule (buyFee); null: not readable now. */
export async function networkFees(
  deps: Pick<PlacementDeps, "chains" | "prices">,
  chains: readonly ChainKey[],
  terms: BuyTerms,
): Promise<PlacementContext["networkFeeUsd"]> {
  const networkFeeUsd: Partial<Record<ChainKey, number | null>> = {};
  for (const chain of chains) {
    if (!deps.chains.enabled(chain)) continue;
    const fee = await buyFee(deps.chains.get(chain), terms.level, STABLECOIN, { vault: terms.vaultOn === chain, transfers: terms.transfers }).catch(() => null);
    networkFeeUsd[chain] = fee === null ? null : await deps.prices.valueUsd(chain, NATIVE, fee).catch(() => null);
  }
  return networkFeeUsd;
}

/**
 * What bringing one buy's money to each chain costs, % of it; 0 everywhere when where it lands isn't said. A real buy is judged here,
 * so only routes this engine can run count: a cheaper one that is plan-only brings no money.
 */
export function fundingPcts(
  routes: LaneRoute[],
  chains: readonly ChainKey[],
  deposit: PlacementRequest["deposit"],
  buyUsd: number,
  maxFeePct: number,
): PlacementContext["fundingPct"] {
  const runnable = routes.filter((r) => r.executable);
  return Object.fromEntries(chains.map((chain) => [chain, deposit ? fundingPctOf(runnable, deposit, chain, buyUsd, maxFeePct) : 0]));
}

/** One asset's tokens as the placement rules rank them, by what is stored about each. Reads only. */
export function rankTokens(deps: Reads, tokens: readonly PlacementToken[], ctx: PlacementContext): RankedPlacement[] {
  const candidates: PlacementCandidate[] = tokens.map(({ token: t, native, verified, issuer }) => ({
    chain: t.chain,
    address: normalizeAsset(t.chain, t.address),
    symbol: t.symbol,
    issuer,
    kind: assetKindOf(t),
    verified,
    native,
    halted: t.stock?.halted ?? false,
    ownerPicked: t.stock !== null && OWNER_PICKED_STOCK_PROVIDERS.includes(t.stock.provider),
    listingHold: listingHold(t),
    chainEnabled: deps.chains.enabled(t.chain),
    liquidityUsd: t.market?.liquidityUsd ?? null,
    poolsUsd: t.market?.poolsUsd ?? null,
    minBuy: orderMinimum(deps.store, t),
    quote: placementQuote(lastTradability(deps.store, t.chain, t.address), ctx.buyUsd, ctx.rules.maxOneWayCostPct),
  }));
  return rankPlacements(candidates, ctx);
}

/** The ranking with each option's state, reason and place in the measuring queue. */
export function explainRanked(deps: Reads, tokens: readonly PlacementToken[], ranked: RankedPlacement[], ctx: PlacementContext): PlacementOption[] {
  const byKey = new Map(tokens.map((r) => [`${r.token.chain}:${normalizeAsset(r.token.chain, r.token.address)}`, r]));
  return comparePlacements(ranked, ctx, ({ chain, address }) => {
    const r = byKey.get(`${chain}:${address}`);
    const position = deps.liquidity?.position(chain, address) ?? null;
    return {
      tradability: lastTradability(deps.store, chain, address),
      native: r?.native ?? null,
      stock: r?.token.stock ?? null,
      poolsUsd: r?.token.market?.poolsUsd ?? null,
      minBuy: orderMinimum(deps.store, r?.token),
      queued: position !== null,
      position,
      wait: deps.liquidity?.waitOf(chain, address) ?? null,
    };
  });
}

export async function previewPlacement(deps: PlacementDeps, req: PlacementRequest): Promise<Placement> {
  const now = (deps.now?.() ?? new Date()).toISOString();
  const settings = deps.store.getSettings();
  const rules = { ...DEFAULT_PLACEMENT_RULES, ...req.rules };
  const terms = buyTerms(deps.store, req.strategyId);
  const maxFeePct = req.maxFeePct ?? terms.maxFeePct;
  const resolved = resolveAsset(deps.store, req);
  const notes: string[] = [];

  const chains = [...new Set(resolved.tokens.map((t) => t.token.chain))];
  const networkFeeUsd = await networkFees(deps, chains, terms);

  const routes = await laneRoutesNow(deps.chains, req.deposit ? [req.deposit.chain, ...chains] : []);
  const fundingPct = fundingPcts(routes, chains, req.deposit, req.buyUsd, settings.crossChain.maxBridgeFeePct);
  if (!req.deposit) notes.push("Where the money lands wasn't given: moving it between chains is not counted.");
  else if (!routes.some((r) => r.from.chain !== r.to.chain && r.executable))
    notes.push("Moving money between chains is priced, not run by this engine yet: buying on another chain needs a deposit there.");

  const ctx: PlacementContext = { buyUsd: req.buyUsd, maxFeePct, now, rules, networkFeeUsd, fundingPct };
  const ranked = rankTokens(deps, resolved.tokens, ctx);
  // Check on view: the best options that break no rule and are due by their class, two at a time (ADR 0007). One measured lately
  // gives its turn to the next, and so does one cooling down, so an option is never left unmeasured behind two that are known.
  let measuring = 0;
  if (deps.liquidity)
    for (const o of ranked.filter((x) => x.eligible !== false)) {
      if (measuring >= MEASURED_PER_PLACEMENT) break;
      deps.liquidity.enqueueSpare({ chain: o.chain, address: o.address, buyUsd: req.buyUsd }, { maxCostPct: rules.maxOneWayCostPct });
      if (deps.liquidity.position(o.chain, o.address) !== null) measuring++;
    }
  const options = explainRanked(deps, resolved.tokens, ranked, ctx);
  if (options.some((o) => o.checks.some((c) => c.code === "assessed" && c.ok === null)))
    notes.push(`Assess the options marked unknown (get_tradability at $${req.buyUsd}): quotes, not pools, decide.`);
  const soon = options.filter((o) => o.queued && o.wait === null).length;
  if (soon > 0) notes.push(`${soon} option${soon === 1 ? " is" : "s are"} being measured now: ask again in a minute or two.`);
  return {
    kind: resolved.kind,
    underlying: resolved.underlying,
    name: resolved.name,
    buyUsd: req.buyUsd,
    rules,
    options,
    reason: placementReason(options),
    notes,
    session: resolved.kind === "stock" || resolved.kind === "etf" ? (isUsMarketOpen(new Date(now)) ? "open" : "closed") : null,
  };
}
