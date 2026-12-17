import {
  CHAINS,
  COMMODITY_ALIASES,
  COMMODITY_TOKENS,
  DEFAULT_PLACEMENT_RULES,
  NATIVE,
  TokenQuery,
  TRUSTED_STOCK_PROVIDERS,
  assetKindOf,
  commodityToken,
  fundingPctOf,
  laneRoutes,
  normalizeAsset,
  placementReason,
  rankPlacements,
  type AssetKind,
  type ChainKey,
  type Placement,
  type PlacementCandidate,
  type PlacementRequest,
  type Token,
  type Tradability,
} from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Store } from "../db/store.ts";
import type { PriceService } from "./prices.ts";
import { representationsOf } from "./representations.ts";
import { lastTradability } from "./tradability.ts";

/**
 * Gathers the inputs of an asset placement (packages/shared/src/placement.ts): every token of the asked asset in the catalog, by
 * issuer and chain, with the last executable quote, the pools, each chain's network fee now and what bringing the money there
 * costs. Read-only: quotes are the last assessments (get_tradability makes new ones), nothing is sent.
 */

export class PlacementError extends Error {
  readonly code: string;
  readonly nextAction: string;
  constructor(code: string, message: string, nextAction: string) {
    super(message);
    this.name = "PlacementError";
    this.code = code;
    this.nextAction = nextAction;
  }
}

export interface PlacementDeps {
  store: Store;
  chains: Pick<ChainRegistry, "get" | "enabled">;
  prices: Pick<PriceService, "valueUsd">;
  now?: () => Date;
}

/** The executable quote at the smallest assessed size that covers one buy (else the largest), as the rules read it. */
function quoteOf(t: Tradability | null, buyUsd: number): PlacementCandidate["quote"] {
  if (!t || t.sizes.length === 0) return null;
  const sizes = [...t.sizes].sort((a, b) => a.usd - b.usd);
  const s = sizes.find((x) => x.usd >= buyUsd) ?? sizes[sizes.length - 1];
  if (!s) return null;
  const oneWay = s.roundTripCostPct !== null ? Math.max(0, s.roundTripCostPct / 2) : s.buy?.priceImpactBps != null ? s.buy.priceImpactBps / 100 : null;
  return { sizeUsd: s.usd, status: s.status, oneWayCostPct: oneWay, venue: s.buy?.source ?? null, checkedAt: t.checkedAt };
}

interface Resolved {
  kind: AssetKind;
  underlying: string | null;
  name: string | null;
  tokens: { token: Token; native: boolean | null; verified: boolean; issuer: string | null }[];
}

function stockIssuerVerified(t: Token): boolean {
  return t.stock !== null && (TRUSTED_STOCK_PROVIDERS as readonly string[]).includes(t.stock.provider);
}

function resolve(store: Store, req: PlacementRequest): Resolved {
  const fromToken = (t: Token) => {
    const pinned = commodityToken(t.chain, t.address);
    if (pinned) return { token: t, native: true, verified: true, issuer: pinned.issuer };
    if (t.stock) return { token: t, native: true, verified: stockIssuerVerified(t) || t.verified, issuer: t.stock.provider };
    return { token: t, native: null, verified: t.verified, issuer: null };
  };

  // A commodity: the issuers' pinned tokens, and whatever else the catalog ties to them (bridged copies: not native).
  const commodity = req.query
    ? COMMODITY_ALIASES[req.query.trim().toUpperCase()]
    : req.chain && req.token
      ? commodityToken(req.chain, req.token)?.underlying
      : undefined;
  if (commodity) {
    const tokens: Resolved["tokens"] = [];
    for (const c of COMMODITY_TOKENS.filter((x) => x.underlying === commodity)) {
      const t = store.getToken(c.chain, c.address);
      if (!t) continue;
      tokens.push(fromToken(t));
      for (const other of store.sameAssetElsewhere(t)) {
        const o = store.getToken(other.chain, other.address);
        if (o) tokens.push({ token: o, native: false, verified: o.verified, issuer: c.issuer });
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

  // One token named by address: its asset's other tokens with it.
  if (req.chain && req.token) {
    const t = store.getToken(req.chain, normalizeAsset(req.chain, req.token));
    if (!t)
      throw new PlacementError("not_in_catalog", `That token is not in the catalog of ${CHAINS[req.chain].name}`, "Find it with search_tokens, or import it.");
    if (t.stock) return resolve(store, { ...req, chain: undefined, token: undefined, query: t.stock.ticker });
    const others = store.sameAssetElsewhere(t).flatMap((o) => store.getToken(o.chain, o.address) ?? []);
    return { kind: "crypto", underlying: t.symbol, name: t.name, tokens: [t, ...others].map(fromToken) };
  }

  const q = (req.query ?? "").trim();
  const group = representationsOf(store, q).find((g) => g.underlying === q.toUpperCase()) ?? representationsOf(store, q)[0];
  if (group) {
    const tokens = group.representations.flatMap((r) => store.getToken(r.chain as ChainKey, r.address) ?? []).map(fromToken);
    const first = tokens[0]?.token;
    return { kind: first ? assetKindOf(first) : "stock", underlying: group.underlying, name: group.name, tokens };
  }

  // Crypto by symbol: only a verified, ranked token, then its deployments by CoinGecko id. Never every token with that symbol.
  const page = store.queryTokens(TokenQuery.parse({ q, assetClass: "crypto", verified: true, limit: 20, relevance: true }));
  const hit =
    page.items.find((t) => t.symbol.toUpperCase() === q.toUpperCase() && t.rank !== null) ?? page.items.find((t) => t.symbol.toUpperCase() === q.toUpperCase());
  if (!hit)
    throw new PlacementError("not_found", `Nothing in the catalog matches ${q}`, "Search the catalog (search_tokens), or name the token by chain and address.");
  const others = store.sameAssetElsewhere(hit).flatMap((o) => store.getToken(o.chain, o.address) ?? []);
  return { kind: "crypto", underlying: hit.symbol, name: hit.name, tokens: [hit, ...others].map(fromToken) };
}

export async function previewPlacement(deps: PlacementDeps, req: PlacementRequest): Promise<Placement> {
  const now = (deps.now?.() ?? new Date()).toISOString();
  const settings = deps.store.getSettings();
  const rules = { ...DEFAULT_PLACEMENT_RULES, ...req.rules };
  const maxFeePct = req.maxFeePct ?? 2;
  const resolved = resolve(deps.store, req);
  const notes: string[] = [];

  const chains = [...new Set(resolved.tokens.map((t) => t.token.chain))];
  const networkFeeUsd: Partial<Record<ChainKey, number | null>> = {};
  for (const chain of chains) {
    if (!deps.chains.enabled(chain)) continue;
    const driver = deps.chains.get(chain);
    const swap = await driver.estimateSwapFee("standard").catch(() => null);
    const approval = driver.estimateApprovalFee ? await driver.estimateApprovalFee("standard").catch(() => null) : 0n;
    if (swap === null || approval === null) {
      networkFeeUsd[chain] = null;
      continue;
    }
    networkFeeUsd[chain] = await deps.prices.valueUsd(chain, NATIVE, swap + approval).catch(() => null);
  }

  const routes = laneRoutes((c) => deps.chains.enabled(c));
  const fundingPct: Partial<Record<ChainKey, number | null>> = {};
  for (const chain of chains) {
    if (!req.deposit) fundingPct[chain] = 0;
    else fundingPct[chain] = fundingPctOf(routes, req.deposit, chain, req.buyUsd, settings.crossChain.maxBridgeFeePct);
  }
  if (!req.deposit) notes.push("Where the money lands wasn't given: moving it between chains is not counted.");

  const candidates: PlacementCandidate[] = resolved.tokens.map(({ token: t, native, verified, issuer }) => ({
    chain: t.chain,
    address: normalizeAsset(t.chain, t.address),
    symbol: t.symbol,
    issuer,
    kind: assetKindOf(t),
    verified,
    native,
    halted: t.stock?.halted ?? false,
    chainEnabled: deps.chains.enabled(t.chain),
    liquidityUsd: t.market?.liquidityUsd ?? null,
    quote: quoteOf(lastTradability(deps.store, t.chain, t.address), req.buyUsd),
  }));
  const options = rankPlacements(candidates, { buyUsd: req.buyUsd, maxFeePct, now, rules, networkFeeUsd, fundingPct });
  if (options.some((o) => o.checks.some((c) => c.code === "assessed" && c.ok === null)))
    notes.push(`Assess the options marked unknown (get_tradability at $${req.buyUsd}): quotes, not pools, decide.`);
  return {
    kind: resolved.kind,
    underlying: resolved.underlying,
    name: resolved.name,
    buyUsd: req.buyUsd,
    rules,
    options,
    reason: placementReason(options),
    notes,
  };
}
