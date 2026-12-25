import {
  assetKindOf,
  type BasketCheck,
  type BasketCheckItem,
  type BasketCheckRequest,
  type BasketCheckRow,
  basketHold,
  BasketInput,
  type BasketItem,
  CASH,
  CHAINS,
  type ChainKey,
  DEFAULT_PLACEMENT_RULES,
  type LiquidityGrade,
  liquidityProfile,
  MAX_CHECKED_READS,
  NATIVE,
  normalizeAsset,
  type PlacementOption,
  placementReason,
  type PriceStatus,
  type Token,
  toFloat,
  weightLimitsRefusal,
  weightsAsGiven,
  weightsWithin,
} from "@diversify/shared";
import type { App } from "../app.ts";
import { laneRoutesHeld } from "../engine/lane-route-gas.ts";
import { errorMessage } from "../chains/registry.ts";
import {
  buyTerms,
  explainRanked,
  fundingPcts,
  networkFees,
  PlacementError,
  placementToken,
  rankTokens,
  type ResolvedAsset,
  resolveAsset,
} from "../engine/placement.ts";
import { lastTradability } from "../engine/tradability.ts";
import { type ReadToken, tokensOf, unverifiedIn, validateBasket } from "./basket-rules.ts";
import { HttpError } from "./request.ts";
import { placementRefusal } from "./routes-assets.ts";

/**
 * A basket checked before it is saved (packages/shared/src/basket-check.ts). Reads the catalog, the stored measurements and, for tokens the
 * catalog doesn't know and for what a buy's network fee is now, the chains. Nothing is stored, queued or logged: any key may ask.
 */

type Refusal = NonNullable<BasketCheck["refusal"]>;
type MarketCap = NonNullable<BasketCheckRow["marketCap"]>;

/** A market cap older than this is not known any more: a share's price is dated by its last session, and the longest closure is four days. */
const CAP_MAX_AGE_MS = 7 * 86_400_000;

/** An item of the request and what the catalog, or its chain, says it is. */
interface Found {
  item: BasketCheckItem;
  /** The token named by its address; null for an asset (the ranking picks its token), for "cash", and for one that can't be read. */
  named: Token | null;
  asset: ResolvedAsset | null;
  /** Why there is no asset. */
  reason: string | null;
  /** An asset the catalog doesn't have: no basket can be made. A token that can't be read is refused by validateBasket. */
  refusal: Refusal | null;
}

const isCash = (f: Found) => f.item.token === CASH;
const chainOf = (req: BasketCheckRequest, item: BasketCheckItem): ChainKey => item.chain ?? req.chain;
const keyOf = (chain: ChainKey, token: string) => `${chain}:${token}`;

/** Every token named by its address is looked at once, together, before anything else; only so many are read on their chains. */
async function lookAhead(app: App, req: BasketCheckRequest): Promise<ReadToken> {
  const named = new Map<string, { chain: ChainKey; token: string }>();
  for (const item of req.items) {
    const chain = chainOf(req, item);
    if (!app.chains.enabled(chain)) continue;
    for (const asked of [item.token, ...(item.alternatives ?? [])]) {
      if (asked === undefined || asked === CASH || asked === NATIVE || !app.chains.get(chain).isValidAddress(asked)) continue;
      const token = normalizeAsset(chain, asked);
      named.set(keyOf(chain, token), { chain, token });
    }
  }
  // Counted before the first read: a refused check asks the chains nothing.
  if ([...named.values()].filter((t) => !app.store.getToken(t.chain, t.token)).length > MAX_CHECKED_READS)
    throw new HttpError(
      400,
      "too_many_unknown",
      `More than ${MAX_CHECKED_READS} tokens of this basket are not in the catalog`,
      "Check fewer at a time, or have them imported first (import_token, admin scope).",
    );
  const looked = new Map([...named].map(([key, t]) => [key, app.catalog.look(t.chain, t.token)]));
  await Promise.allSettled(looked.values());
  return (chain, token) => looked.get(keyOf(chain, token)) ?? app.catalog.look(chain, token);
}

async function findItem(app: App, req: BasketCheckRequest, item: BasketCheckItem, read: ReadToken): Promise<Found> {
  const found: Found = { item, named: null, asset: null, reason: null, refusal: null };
  if (item.token === CASH) return found;
  if (item.asset !== undefined) {
    try {
      return { ...found, asset: resolveAsset(app.store, { query: item.asset, kind: item.kind }) };
    } catch (err) {
      if (!(err instanceof PlacementError)) throw err;
      // Never one of several meanings: the caller says which, as with a placement.
      if (err.code === "ambiguous") throw placementRefusal(err);
      return { ...found, reason: err.message, refusal: { code: err.code, message: err.message, nextAction: err.nextAction } };
    }
  }
  const chain = chainOf(req, item);
  if (!app.chains.enabled(chain)) return { ...found, reason: `${CHAINS[chain].name} is disabled on this server` };
  if (item.token === NATIVE || !app.chains.get(chain).isValidAddress(item.token!)) return { ...found, reason: "Not a token address of its chain" };
  try {
    const named = await read(chain, normalizeAsset(chain, item.token!));
    return { ...found, named, asset: assetOf(app, named) };
  } catch (err) {
    return { ...found, reason: `It can't be read: ${errorMessage(err)}` };
  }
}

/** The asset of one token, with the token itself among its tokens whether the catalog has it or not. */
function assetOf(app: App, t: Token): ResolvedAsset {
  const alone: ResolvedAsset = { kind: assetKindOf(t), underlying: t.symbol, name: t.name, tokens: [placementToken(t)] };
  if (!app.store.getToken(t.chain, t.address)) return alone;
  const asset = resolveAsset(app.store, { chain: t.chain, token: t.address });
  return asset.tokens.some((x) => x.token.chain === t.chain && x.token.address === t.address)
    ? asset
    : { ...asset, tokens: [...alone.tokens, ...asset.tokens] };
}

const MISSING_CAP = {
  off: "Company market caps are off here: the operator set no contact for SEC EDGAR",
  pending: "SEC EDGAR has not been asked for this company yet",
  unreported: "SEC EDGAR has no current share count of this company",
} as const;

/** The asset's own market cap from a source, never one token's: what one issuer put on one chain says nothing about a company or a coin. */
function marketCapOf({ asset, named }: Found, now: number): MarketCap | null {
  if (!asset) return null;
  const unknown = (reason: string): MarketCap => ({ usd: null, reason, source: null, asOf: null });
  if (asset.kind === "commodity") return unknown("A metal has no market cap");
  if (asset.kind === "etf") return unknown("A fund's market cap is not compared with a company's");
  const quotes = [...(named ? [named] : []), ...asset.tokens.map((t) => t.token)].flatMap((t) => (t.quote?.scope === "asset" ? [t.quote] : []));
  const dated = quotes.filter((q) => q.marketCapUsd !== null && q.marketCapUsd > 0).sort((a, b) => Date.parse(b.asOf) - Date.parse(a.asOf));
  const newest = dated[0];
  if (newest) {
    const source = newest.marketCapSource ?? newest.source;
    if (now - Date.parse(newest.asOf) > CAP_MAX_AGE_MS) return { ...unknown("The last one read is over a week old"), source, asOf: newest.asOf };
    return { usd: newest.marketCapUsd, reason: null, source, asOf: newest.asOf };
  }
  const missing = quotes.find((q) => q.marketCapMissing)?.marketCapMissing;
  return unknown(missing ? MISSING_CAP[missing] : "No source has given one");
}

/** Each item's weight, or null with the reason that none can be worked out. */
function weigh(req: BasketCheckRequest, found: Found[], caps: (MarketCap | null)[]): { weights: (number | null)[]; refusal: Refusal | null } {
  const { mode, cashBps, capBps = null, floorBps = null } = req.weights;
  if (weightsAsGiven(req.weights)) return { weights: found.map((f) => f.item.weightBps ?? null), refusal: null };
  const none = found.map(() => null);
  const refused = (code: string, message: string, nextAction: string) => ({ weights: none, refusal: { code, message, nextAction } });
  if (mode === "market_cap") {
    const unknown = found.flatMap((f, i) => (caps[i]?.usd == null ? [`${nameOf(f)} (${caps[i]?.reason ?? f.reason ?? "not known"})`] : []));
    if (unknown.length > 0)
      return refused("market_cap_unknown", `No market cap to weigh by: ${unknown.join("; ")}`, "Use the mode equal or manual, or leave these items out.");
  }
  const limits = { cashBps, capBps, floorBps };
  const impossible = weightLimitsRefusal(found.length, limits);
  if (impossible) return refused("weights_impossible", impossible, "Change cashBps, capBps, floorBps or the number of tokens.");
  const values = found.map((f, i) => (mode === "market_cap" ? caps[i]!.usd! : mode === "manual" ? f.item.weightBps! : 1));
  return { weights: weightsWithin(values, limits) ?? none, refusal: null };
}

const nameOf = (f: Found): string => f.named?.symbol ?? f.item.asset ?? f.item.token ?? "";

type Placed = { options: PlacementOption[]; token: Token | null };

/** The placement rules on every item at its own share of the batch, by what is stored; an asset gets the token they rank first. */
async function placeItems(app: App, req: BasketCheckRequest, found: Found[], weights: (number | null)[], now: string): Promise<(Placed | null)[]> {
  const deps = { store: app.store, chains: app.chains, prices: { valueUsd: storedValue(app) } };
  const chains = [...new Set(found.flatMap((f) => f.asset?.tokens.map((t) => t.token.chain) ?? []))];
  const terms = buyTerms(app.store, undefined);
  const networkFeeUsd = await networkFees(deps, chains, terms);
  // A check asks nobody: the network fees are those the model holds already.
  const routes = laneRoutesHeld(app.chains);
  const maxBridgeFeePct = app.store.getSettings().crossChain.maxBridgeFeePct;
  return found.map((f, i) => {
    const weight = weights[i];
    if (!f.asset || weight == null) return null;
    const buyUsd = shareOf(req.amountUsd, weight);
    const fundingPct = fundingPcts(routes, chains, req.deposit, buyUsd, maxBridgeFeePct);
    const ctx = { buyUsd, maxFeePct: terms.maxFeePct, now, rules: DEFAULT_PLACEMENT_RULES, networkFeeUsd, fundingPct };
    const options = explainRanked(deps, f.asset.tokens, rankTokens(deps, f.asset.tokens, ctx), ctx);
    const best = options.find((o) => o.recommended);
    const first = f.asset.tokens.find((t) => best && t.token.chain === best.chain && normalizeAsset(best.chain, t.token.address) === best.address);
    return { options, token: f.named ?? first?.token ?? null };
  });
}

/** What the chain's own coin is worth by what is stored: a check asks no market source and refreshes no price. */
const storedValue = (app: App) => async (chain: ChainKey, asset: string, amount: bigint) => {
  const price = app.prices.storedPrice(chain, asset);
  return price && !price.old ? toFloat(amount, CHAINS[chain].nativeDecimals) * price.usd : null;
};

const shareOf = (amountUsd: number, bps: number): number => Math.round(amountUsd * bps) / 10_000;

function placementOf(token: Token | null, placed: Placed | null): BasketCheckRow["placement"] {
  if (!placed) return { state: null, reason: "Without a weight there is no buy to judge", best: null };
  const best = placed.options.find((o) => o.recommended);
  const own = token && placed.options.find((o) => o.chain === token.chain && o.address === normalizeAsset(token.chain, token.address));
  const nearest = placed.options[0];
  const none = nearest?.why ? `${placementReason(placed.options)}. Nearest: ${nearest.symbol} on ${CHAINS[nearest.chain].name}: ${nearest.why.text}` : null;
  const costsMore = best ? `It passes every rule; ${best.symbol} on ${CHAINS[best.chain].name} costs less` : "It passes every rule";
  return {
    state: own?.state ?? null,
    reason: !own || own.recommended ? (none ?? placementReason(placed.options)) : (own.why?.text ?? costsMore),
    best: best ? { chain: best.chain, token: best.address, symbol: best.symbol, issuer: best.issuer, costPct: best.costPct.total } : null,
  };
}

const GRADE_REASON: Partial<Record<LiquidityGrade, string>> = {
  none: "It can't be bought at this size within the cost limit",
  closed: "It was measured while its market was closed",
  unknown: "This size was not measured",
};

function liquidityOf(app: App, t: Token, buyUsd: number | null, now: string): BasketCheckRow["liquidity"] {
  if (buyUsd === null) return { grade: "unknown", reason: "Without a weight there is no buy to judge", comfortableUsd: null, checkedAt: null };
  const p = liquidityProfile(t.chain, t.address, lastTradability(app.store, t.chain, t.address), {
    now,
    buyUsd,
    maxOneWayCostPct: DEFAULT_PLACEMENT_RULES.maxOneWayCostPct,
    maxAgeHours: DEFAULT_PLACEMENT_RULES.maxQuoteAgeHours,
    stock: t.assetClass === "stock",
  });
  const old = p.stale ? "The last measurement is over a day old" : null;
  const reason = p.checkedAt === null ? "It was never measured" : (old ?? GRADE_REASON[p.grade] ?? null);
  return { grade: p.grade, reason, comfortableUsd: p.comfortableUsd, checkedAt: p.checkedAt };
}

const PRICE_REASON: Partial<Record<PriceStatus, string>> = {
  conflict: "Its pools and the independent sources contradict each other",
  unproven: "Only pools against coins nobody knows price it",
};

function priceOf(t: Token): BasketCheckRow["price"] {
  const status = t.market?.priceCheck?.status ?? null;
  return { status, reason: status === null ? "Its DEX price was not checked yet" : (PRICE_REASON[status] ?? null), usd: t.market?.priceUsd ?? null };
}

const UNKNOWN_TOKEN = { symbol: null, name: null, liquidity: null, price: null, halted: null, hold: null, verified: null } as const;

function rowOf(app: App, req: BasketCheckRequest, f: Found, weight: number | null, cap: MarketCap | null, placed: Placed | null, now: string): BasketCheckRow {
  const buyUsd = weight === null ? null : shareOf(req.amountUsd, weight);
  const token = placed?.token ?? f.named;
  const placement = f.asset ? placementOf(token, placed) : null;
  const base = {
    asked: f.item.asset ?? f.item.token ?? "",
    chain: token?.chain ?? (f.item.token === undefined ? null : chainOf(req, f.item)),
    kind: f.asset?.kind ?? null,
    underlying: f.asset?.underlying ?? null,
    weightBps: weight,
    buyUsd,
    placement,
    marketCap: cap,
  };
  if (!token) return { ...UNKNOWN_TOKEN, ...base, token: isCash(f) ? CASH : null, reason: f.reason ?? placement?.reason ?? null };
  return {
    ...base,
    token: token.address,
    reason: null,
    symbol: token.symbol,
    name: token.name,
    liquidity: liquidityOf(app, token, buyUsd, now),
    price: priceOf(token),
    halted: token.stock?.halted ?? null,
    hold: basketHold(token),
    verified: placementToken(token).verified,
  };
}

/** The items as they would be sent to POST /api/baskets; an asset without a token is left out. */
function itemsOf(req: BasketCheckRequest, found: Found[], rows: BasketCheckRow[]): BasketItem[] {
  const items = found.flatMap(({ item }, i): BasketItem[] => {
    const { chain, token } = rows[i]!;
    const weightBps = rows[i]!.weightBps ?? 1;
    // Named by its address, it goes as it was asked: whatever is wrong with it is for the rules of saving to say.
    if (item.token !== undefined) {
      const { asset: _, kind: __, ...asked } = item;
      return [{ ...asked, token: item.token, weightBps }];
    }
    return token === null || chain === null ? [] : [{ token, weightBps, ...(chain === req.chain ? {} : { chain }) }];
  });
  return req.weights.cashBps > 0 ? [...items, { token: CASH, weightBps: req.weights.cashBps }] : items;
}

/**
 * What saving would do with these items: the same schema, then the same rules. `whole`: false when an item or its weight is missing, so
 * that only the rules on the tokens that are there can be asked.
 */
async function trySave(app: App, items: BasketItem[], req: BasketCheckRequest, whole: boolean, read: ReadToken): Promise<BasketInput | Refusal> {
  const input = { name: "check", description: "", sector: "", chain: req.chain, items };
  const parsed = BasketInput.safeParse(input);
  if (whole && !parsed.success) return { code: "bad_request", message: parsed.error.issues.map((i) => i.message).join("; "), nextAction: null };
  try {
    return await validateBasket(app, input, null, read);
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    return { code: err.code, message: err.message, nextAction: err.nextAction };
  }
}

/** An asset none of whose tokens passes every rule: the engine names none, so there is nothing to save. */
function unplaced(found: Found[], rows: BasketCheckRow[]): Refusal | null {
  const i = found.findIndex((f, k) => f.item.asset !== undefined && rows[k]!.token === null);
  if (i === -1) return null;
  return {
    code: "no_placement",
    message: `No token of ${nameOf(found[i]!)} can be named: ${rows[i]!.reason}`,
    nextAction: "Have its tokens measured (get_liquidity) and check again, or ask the owner, who may name one by chain and address.",
  };
}

function notesOf(req: BasketCheckRequest, rows: BasketCheckRow[]): string[] {
  const notes = ["Checked as a new basket. An edit of one that strategies buy is checked against them too when it is saved."];
  const chains = new Set(rows.flatMap((r) => (r.token === null || r.token === CASH ? [] : [r.chain])));
  if (!req.deposit && (chains.size > 1 || rows.some((r) => r.chain !== null && r.chain !== req.chain)))
    notes.push("Where the money lands wasn't given: moving it between chains is not counted.");
  if (rows.some((r) => r.placement?.state === "unmeasured" || r.liquidity?.grade === "unknown"))
    notes.push("A check measures nothing: get_liquidity has what is unknown here measured.");
  return notes;
}

export async function checkBasket(app: App, req: BasketCheckRequest): Promise<BasketCheck> {
  const now = new Date();
  const read = await lookAhead(app, req);
  const found = await Promise.all(req.items.map((item) => findItem(app, req, item, read)));
  const caps = found.map((f) => marketCapOf(f, now.getTime()));
  const { weights, refusal: noWeights } = weigh(req, found, caps);
  const placed = await placeItems(app, req, found, weights, now.toISOString());
  const rows = found.map((f, i) => rowOf(app, req, f, weights[i] ?? null, caps[i] ?? null, placed[i] ?? null, now.toISOString()));

  const unknown = found.find((f) => f.refusal)?.refusal ?? null;
  const incomplete = noWeights ?? unplaced(found, rows);
  // Whole, it is judged as saving judges it. With an item or its weight missing, a fault of the tokens that are there is named first.
  const result = await trySave(app, itemsOf(req, found, rows), req, unknown === null && incomplete === null, read);
  const refusal = unknown ?? ("code" in result ? result : incomplete);
  const basket = refusal === null && !("code" in result) ? { chain: result.chain, items: result.items } : null;
  const tokens = new Map(
    await Promise.all(tokensOf(basket ?? { chain: req.chain, items: [] }).map(async (t) => [keyOf(t.chain, t.token), await read(t.chain, t.token)] as const)),
  );
  return {
    checkedAt: now.toISOString(),
    saves: basket !== null,
    refusal,
    basket,
    items: rows,
    unverified: basket ? unverifiedIn(basket, (chain, token) => tokens.get(keyOf(chain, token)) ?? null) : [],
    notes: notesOf(req, rows),
  };
}
