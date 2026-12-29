import {
  type Basket,
  isMultiChain,
  normalizeAsset,
  CATCH_UP_PRESETS,
  CHAIN_STABLES,
  DEFAULT_PRICING_POLICY,
  defaultTriggerAssets,
  legacyHoursOf,
  NATIVE,
  needsPremiumLimit,
  StrategyInput,
  type Allocation,
  type CatchUpPreset,
  type ChainKey,
  type DeliveryPolicy,
  type DexId,
  type ExecutionMode,
  type FeeLevel,
  type FeePolicy,
  type PricingPolicy,
  type Schedule,
  type Strategy,
  MAX_BASKET_ITEMS,
} from "@diversify/shared";
import { bpsToPct, pctToBps, normalizeDecimal } from "@/lib/format";
import { tNow } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";
import { calendarDraft, calendarErrors, calendarOf, emptyCalendar, type CalendarDraft } from "./calendar-draft";
import { familyLabel, type DeliveryFamily } from "./lane-model";
import { DEFAULT_FEE, DEFAULT_TIMING, feePatch, timingPatch } from "./speed-presets";

/** Form-friendly shape: numbers stay strings until submit so people can type freely. */
export interface StrategyDraft extends CalendarDraft {
  name: string;
  enabled: boolean;
  /** "new": the server gives the strategy an address on Create (a free one of the pool, or a new one). "existing": use `walletId`. */
  addressMode: "new" | "existing";
  /** Chain of that address (addressMode "new"). */
  newChain: ChainKey;
  walletId: string;
  /** "specific": the tokens listed below pay. "any": any token pays, except the native coin unless `triggerNative` says so. */
  triggerMode: "any" | "specific";
  /** The chain's coin also pays. Off by default: on a strategy's wallet it pays the network fees. */
  triggerNative: boolean;
  triggerTokens: string[];
  percent: string;
  /** "Move it for me" of a new strategy on several chains; a saved one has its own switch, saved apart from the form. */
  laneTransfers: boolean;
  allocMode: "basket" | "rotation";
  basketId: string;
  rotationPeriod: "day" | "week" | "month";
  rotationBasketIds: string[];
  /** YYYY-MM-DD, interpreted as 00:00 UTC. */
  rotationAnchor: string;
  /** Share of each batch that goes to the tokens under target, bps (CatchUpBps). */
  catchUpBps: number;
  /** Blank: auto. A whole number from 1 to MAX_BASKET_ITEMS, or "all". */
  maxAssetsPerBuy: string;
  /** How eagerly it spends: a new strategy starts adaptive, a saved one keeps what it has. */
  executionMode: ExecutionMode;
  scheduleMode: Schedule["mode"];
  every: "hour" | "day" | "week";
  atUtc: string;
  weekday: string;
  thresholdUsd: string;
  minBatchUsd: string;
  maxFeePct: string;
  /** Each buy within maxFeePct, or the batch as a whole (see FeePolicy). */
  feePolicy: FeePolicy;
  /** Blank: three times maxFeePct (portfolio); hybrid needs it. */
  maxLegFeePct: string;
  feeLevel: FeeLevel;
  /** When and against which price tokenized stocks are bought (shared/pricing-policy.ts). */
  pricingPolicy: PricingPolicy;
  /**
   * The older last-close fallback of a strategy saved with it: outside the session the premium is checked against the last close.
   * Offered only to a strategy that already has it, and only with TWENTY_FOUR_SEVEN_VERIFIED; no other policy has it.
   */
  stockClosedMarket: "wait" | "last_close";
  /** A saved strategy that has the last-close fallback keeps its choice on screen, so it can be switched off and on again. */
  legacyLastClose: boolean;
  /** The share of a token that can't be bought: kept in the pot for it, or spent on the others. */
  unavailableFunds: "keep" | "redistribute";
  /** Percent; blank = no limit. */
  stockPremium: string;
  /** ANY_TIME_DEX only. Percent: the most the DEX price may be above the share's last close while no share price exists; blank = off. */
  stockLastClosePremium: string;
  minDepositUsd: string;
  minTradeUsd: string;
  maxTradeUsd: string;
  dailyCapUsd: string;
  minLiquidityUsd: string;
  slippagePct: string;
  maxImpactPct: string;
  /** How long a buy the market refused is tried again, minutes. */
  retryMinutes: string;
  /** How long a batch may wait for a cheaper network fee on Ethereum, hours; 0: it never waits. The switch sets 12. */
  gasWaitHours: number;
  dex: "auto" | DexId;
  /** Chains that also take deposits, besides those the baskets buy on (ADR 0031). */
  depositChains: ChainKey[];
  /** Free wallets the owner named for them, one per chain at most; a chain without one gets the engine's pick. */
  depositWalletIds: string[];
  destMode: "hold" | "forward";
  forwardTo: string;
  /** The addresses of the chain families other than the strategy's own, for a basket across chains (`forwardTo` is the own family's). */
  forwardEvm: string;
  forwardSolana: string;
  /** How a forward destination gets the tokens: paid by the swap itself (and what to do when a route can't), or the original buy-then-send. */
  delivery: DeliveryPolicy;
  /** A saved strategy that still buys first and sends on: it is told about the cheaper way once, where it is edited. */
  legacyForward: boolean;
  /** What the close dialog proposes for the pot. The form has no control for it: a duplicate carries the original's. */
  onClose: StrategyInput["onClose"];
}

export type DraftErrors = Partial<Record<keyof StrategyDraft, string>>;

export const CATCH_UP_ORDER: readonly CatchUpPreset[] = ["off", "gently", "fast"];

/** The preset a catch-up speed matches, or null for a speed set another way (the API takes any value from 0 to 10000). */
export const catchUpPreset = (bps: number): CatchUpPreset | null => CATCH_UP_ORDER.find((p) => CATCH_UP_PRESETS[p] === bps) ?? null;

export const todayUtc = () => new Date().toISOString().slice(0, 10);

type Triggers = Pick<StrategyDraft, "triggerMode" | "triggerNative" | "triggerTokens">;

/** The draft fields that stand for a saved `triggerAssets` list. */
function triggersOf(assets: readonly string[]): Triggers {
  return {
    triggerMode: assets.includes("*") ? "any" : "specific",
    triggerNative: assets.includes(NATIVE),
    triggerTokens: assets.filter((a) => a !== "*" && a !== NATIVE),
  };
}

/** What a new strategy pays with on a chain: its stablecoins (any token where the chain has none). Nothing before a chain is known. */
export const defaultTriggers = (chain: ChainKey | undefined): Triggers =>
  chain ? triggersOf(defaultTriggerAssets(chain)) : { triggerMode: "specific", triggerNative: false, triggerTokens: [] };

const START_CHAIN: ChainKey = "ethereum";

export const emptyDraft = (walletId = ""): StrategyDraft => ({
  name: "",
  // New strategies start paused, as the panel and the API say; the owner switches collecting on.
  enabled: false,
  addressMode: "new",
  newChain: START_CHAIN,
  walletId,
  ...defaultTriggers(START_CHAIN),
  percent: "25",
  laneTransfers: false,
  allocMode: "basket",
  basketId: "",
  rotationPeriod: "week",
  rotationBasketIds: [],
  rotationAnchor: todayUtc(),
  // A new strategy starts fresh: its buys follow the weights until the owner picks a catch-up speed.
  catchUpBps: CATCH_UP_PRESETS.off,
  // Blank is "auto": as many tokens as the fee limit allows, never a buy below the smallest one it allows.
  maxAssetsPerBuy: "",
  executionMode: "adaptive",
  ...emptyCalendar(),
  scheduleMode: "interval",
  every: "day",
  atUtc: "12:00",
  weekday: "1",
  thresholdUsd: "20",
  minBatchUsd: "",
  maxFeePct: "2",
  feePolicy: "individual",
  maxLegFeePct: "",
  feeLevel: "economy",
  pricingPolicy: DEFAULT_PRICING_POLICY,
  stockPremium: "2",
  stockLastClosePremium: "",
  stockClosedMarket: "wait",
  legacyLastClose: false,
  unavailableFunds: "keep",
  minDepositUsd: "",
  minTradeUsd: "",
  maxTradeUsd: "",
  dailyCapUsd: "",
  minLiquidityUsd: "",
  slippagePct: "1",
  maxImpactPct: "3",
  retryMinutes: "30",
  gasWaitHours: 0,
  dex: "auto",
  depositChains: [],
  depositWalletIds: [],
  destMode: "hold",
  forwardTo: "",
  forwardEvm: "",
  forwardSolana: "",
  // New strategies pay the address straight from the swap where a route can prove it, and buy-then-send where it
  // can't (contract vaults, Token-2022 stocks with transfer hooks…), so no basket gets stuck waiting.
  delivery: "direct_or_forward",
  legacyForward: false,
  onClose: "ask",
  // The default speed decides schedule, fee level, minimum batch, fee cap and slippage.
  ...timingPatch(DEFAULT_TIMING),
  ...feePatch(DEFAULT_FEE),
});

/**
 * The form a brand-new strategy opens with: purchases go to an address the owner picks (none is picked for them, so Save waits
 * for one); "keep in the wallet" stays a choice. Its stock pricing policy is the owner's default from Settings (the shared
 * constant while those load). `emptyDraft` stays the neutral base saved strategies are read onto.
 */
export const newStrategyDraft = (walletId = "", pricingPolicy: PricingPolicy = DEFAULT_PRICING_POLICY): StrategyDraft => ({
  ...emptyDraft(walletId),
  destMode: "forward",
  pricingPolicy,
});

const str = (n: number | null) => (n === null ? "" : String(n));

export function draftFromStrategy(s: Strategy): StrategyDraft {
  const d = emptyDraft(s.walletId);
  const alloc = s.allocation;
  const sched = s.schedule;
  return {
    ...d,
    name: s.name,
    enabled: s.enabled,
    addressMode: "existing",
    ...triggersOf(s.triggerAssets),
    percent: String(bpsToPct(s.percentBps)),
    allocMode: alloc.mode,
    basketId: alloc.mode === "basket" ? alloc.basketId : "",
    rotationPeriod: alloc.mode === "rotation" ? alloc.period : d.rotationPeriod,
    rotationBasketIds: alloc.mode === "rotation" ? alloc.basketIds : [],
    rotationAnchor: alloc.mode === "rotation" ? alloc.anchor.slice(0, 10) : d.rotationAnchor,
    catchUpBps: s.catchUpBps,
    maxAssetsPerBuy: s.maxAssetsPerBuy === "auto" ? "" : String(s.maxAssetsPerBuy),
    executionMode: s.executionMode,
    ...calendarDraft(sched),
    scheduleMode: sched.mode,
    every: sched.mode === "interval" ? sched.every : d.every,
    atUtc: sched.mode === "interval" ? sched.atUtc : d.atUtc,
    weekday: sched.mode === "interval" ? String(sched.weekday) : d.weekday,
    thresholdUsd: sched.mode === "threshold" ? String(sched.minBatchUsd) : d.thresholdUsd,
    minBatchUsd: str(s.minBatchUsd),
    maxFeePct: String(s.maxFeePct),
    feePolicy: s.feePolicy,
    maxLegFeePct: s.maxLegFeePct === null ? "" : String(s.maxLegFeePct),
    feeLevel: s.feeLevel,
    pricingPolicy: s.pricingPolicy,
    stockPremium: str(s.stockRules.maxPremiumPct),
    stockLastClosePremium: str(s.stockRules.maxLastClosePremiumPct ?? null),
    stockClosedMarket: s.stockRules.closedMarket ?? "wait",
    legacyLastClose: s.stockRules.closedMarket === "last_close",
    unavailableFunds: s.unavailableFunds ?? "keep",
    minDepositUsd: str(s.minDepositUsd),
    minTradeUsd: str(s.minTradeUsd),
    maxTradeUsd: str(s.maxTradeUsd),
    dailyCapUsd: str(s.dailyCapUsd),
    minLiquidityUsd: str(s.minLiquidityUsd),
    slippagePct: String(bpsToPct(s.slippageBps)),
    maxImpactPct: String(bpsToPct(s.maxPriceImpactBps)),
    retryMinutes: String(s.retryMinutes),
    gasWaitHours: s.gasWaitHours ?? 0,
    dex: s.dex,
    depositChains: s.depositChains ?? [],
    destMode: s.destination.mode,
    forwardTo: s.destination.mode === "forward" ? s.destination.address : "",
    forwardEvm: (s.destination.mode === "forward" && s.destination.family?.evm) || "",
    forwardSolana: (s.destination.mode === "forward" && s.destination.family?.solana) || "",
    // A saved strategy keeps the way it has always worked until the owner changes it here.
    delivery: s.destination.mode === "forward" ? s.destination.delivery : d.delivery,
    legacyForward: s.destination.mode === "forward" && s.destination.delivery === "forward",
  };
}

const parseNum = (v: string): number | null => (v.trim() === "" ? null : Number(normalizeDecimal(v)));

/** The typed minimum deposit, null while empty or no number. */
export const minDepositValue = (draft: StrategyDraft): number | null => (draft.minDepositUsd.trim() === "" ? null : Number(draft.minDepositUsd) || null);
export const percentValue = (draft: StrategyDraft): number => (draft.percent.trim() === "" ? Number.NaN : Number(draft.percent));

export function triggerAssets(d: StrategyDraft): string[] {
  const native = d.triggerNative ? [NATIVE] : [];
  return d.triggerMode === "any" ? ["*", ...native] : [...native, ...d.triggerTokens];
}

/** The engine keeps existing lanes and looks at every basket in a rotation, even before its turn. */
export function usesDepositLanes(draft: StrategyDraft, baskets: readonly Basket[], saved?: Strategy): boolean {
  if (saved?.lanes.length || draft.depositChains.length > 0) return true;
  const ids = draft.allocMode === "basket" ? [draft.basketId] : draft.rotationBasketIds;
  return baskets.some((basket) => ids.includes(basket.id) && isMultiChain(basket));
}

function allocationOf(d: StrategyDraft): Allocation {
  return d.allocMode === "basket"
    ? { mode: "basket", basketId: d.basketId }
    : { mode: "rotation", period: d.rotationPeriod, basketIds: d.rotationBasketIds, anchor: `${d.rotationAnchor}T00:00:00.000Z` };
}

function scheduleErrors(d: StrategyDraft): DraftErrors {
  if (d.scheduleMode === "calendar") return calendarErrors(d);
  if (d.scheduleMode === "interval" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.atUtc)) return { atUtc: tNow("strategies.errors.time") };
  if (d.scheduleMode === "threshold" && !(Number(d.thresholdUsd) > 0)) return { thresholdUsd: tNow("strategies.errors.threshold") };
  return {};
}

/** The schedule the form asks for, as it is typed (buildInput refuses one that isn't whole). */
export function scheduleOf(d: StrategyDraft): Schedule {
  if (d.scheduleMode === "per_deposit") return { mode: "per_deposit" };
  if (d.scheduleMode === "threshold") return { mode: "threshold", minBatchUsd: Number(d.thresholdUsd) };
  if (d.scheduleMode === "calendar") return calendarOf(d);
  return { mode: "interval", every: d.every, atUtc: d.atUtc, weekday: Number(d.weekday) };
}

/** The draft field that holds a family's address: the strategy's own family is `forwardTo`, each other family has one of its own. */
export const familyField = (f: Pick<DeliveryFamily, "family" | "own">): "forwardTo" | "forwardEvm" | "forwardSolana" =>
  f.own ? "forwardTo" : f.family === "evm" ? "forwardEvm" : "forwardSolana";

interface DepositContext {
  chain: ChainKey | undefined;
  baskets: readonly Basket[];
  saved: Strategy | undefined;
}

/** Keep an existing lane strategy editable if the owner changed unrelated settings. */
function checkLaneTokens(d: StrategyDraft, context?: DepositContext): boolean {
  if (d.depositChains.length > 0) return true;
  if (!context || !usesDepositLanes(d, context.baskets, context.saved)) return false;
  const saved = context.saved;
  if (!saved?.lanes.length) return true;
  const prior = triggersOf(saved.triggerAssets);
  return d.triggerMode !== prior.triggerMode || d.triggerNative !== prior.triggerNative || d.triggerTokens.join() !== prior.triggerTokens.join();
}

/** What is wrong with the coins it is paid in, or null. */
function triggersError(d: StrategyDraft, context?: DepositContext): string | null {
  if (d.triggerMode === "specific" && !d.triggerNative && d.triggerTokens.length === 0) return tNow("strategies.errors.triggers");
  if (!checkLaneTokens(d, context)) return null;
  // An existing wallet's chain lives outside its draft. The editor supplies it once the wallet loads.
  const chains = context?.chain ? [context.chain] : (Object.keys(CHAIN_STABLES) as ChainKey[]);
  const matches = (chain: ChainKey) => triggerAssets(d).every((a) => a === "*" || CHAIN_STABLES[chain].some((s) => s.address === normalizeAsset(chain, a)));
  if (!chains.some(matches)) return tNow("strategies.errors.depositTriggers");
  return null;
}

/** Stand-in for the wallet the server will pick while the draft is validated; the caller leaves it out of the request. */
export const NEW_ADDRESS_WALLET = "new-address";

/**
 * Validates the draft and builds the payload; errors are keyed by draft field. `families`: the chain families the strategy's baskets
 * buy on; a forwarding strategy needs an address for each and sends the other families' in `destination.family`.
 * With a new address the share is 100% (everything sent there belongs to the strategy) and `walletId` is NEW_ADDRESS_WALLET.
 */
export function buildInput(
  d: StrategyDraft,
  families: readonly DeliveryFamily[] = [],
  context?: DepositContext,
): { input: StrategyInput | null; errors: DraftErrors } {
  const errors: DraftErrors = {};
  const ownAddress = d.addressMode === "new";
  const usdFields = ["minBatchUsd", "minDepositUsd", "minTradeUsd", "maxTradeUsd", "dailyCapUsd", "minLiquidityUsd"] as const;
  const usd: Record<(typeof usdFields)[number], number | null> = {
    minBatchUsd: null,
    minDepositUsd: null,
    minTradeUsd: null,
    maxTradeUsd: null,
    dailyCapUsd: null,
    minLiquidityUsd: null,
  };
  for (const key of usdFields) {
    const n = parseNum(d[key]);
    if (n !== null && (!Number.isFinite(n) || n < 0)) errors[key] = tNow("strategies.errors.usdRange");
    else usd[key] = n;
  }
  if (usd.minTradeUsd !== null && usd.maxTradeUsd !== null && usd.minTradeUsd > usd.maxTradeUsd) errors.maxTradeUsd = tNow("strategies.errors.maxTrade");

  const percent = ownAddress ? 100 : percentValue(d);
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) errors.percent = tNow("strategies.errors.percent");
  const slippage = Number(d.slippagePct);
  if (!Number.isFinite(slippage) || slippage < 0.01 || slippage > 50) errors.slippagePct = tNow("strategies.errors.slippage");
  const impact = Number(d.maxImpactPct);
  if (!Number.isFinite(impact) || impact < 0.01 || impact > 100) errors.maxImpactPct = tNow("strategies.errors.impact");
  const retryMinutes = Number(d.retryMinutes);
  if (!Number.isInteger(retryMinutes) || retryMinutes < 5 || retryMinutes > 360) errors.retryMinutes = tNow("strategies.errors.retryMinutes");
  const maxFee = Number(d.maxFeePct);
  if (!Number.isFinite(maxFee) || maxFee < 0.1 || maxFee > 50) errors.maxFeePct = tNow("strategies.errors.maxFee");
  const legFee = d.maxLegFeePct.trim() === "" ? null : Number(normalizeDecimal(d.maxLegFeePct));
  if (d.feePolicy === "hybrid" && legFee === null) errors.maxLegFeePct = tNow("strategies.errors.legFeeNeeded");
  else if (legFee !== null && (!Number.isFinite(legFee) || legFee < Math.max(0.1, maxFee) || legFee > 50))
    errors.maxLegFeePct = tNow("strategies.errors.legFee");
  const premium = parseNum(d.stockPremium);
  if (premium !== null && (!Number.isFinite(premium) || premium < 0.1 || premium > 50)) errors.stockPremium = tNow("strategies.errors.premium");
  // Every policy but the strict one rests on a share price to check a buy against: no limit, no policy.
  else if (premium === null && needsPremiumLimit(d.pricingPolicy)) errors.stockPremium = tNow("strategies.errors.premiumNeeded");
  // Only ANY_TIME_DEX has this guard; a value left in the form under another policy is not sent, so it is not checked either.
  const lastClose = d.pricingPolicy === "ANY_TIME_DEX" ? parseNum(d.stockLastClosePremium) : null;
  if (lastClose !== null && (!Number.isFinite(lastClose) || lastClose < 0.1 || lastClose > 50))
    errors.stockLastClosePremium = tNow("strategies.errors.lastClose");
  const maxAssetsText = d.maxAssetsPerBuy.trim().toLowerCase();
  const maxAssets = maxAssetsText === "" ? "auto" : maxAssetsText === "all" ? "all" : Number(maxAssetsText);
  if (maxAssets !== "auto" && maxAssets !== "all" && (!Number.isInteger(maxAssets) || maxAssets < 1 || maxAssets > MAX_BASKET_ITEMS))
    errors.maxAssetsPerBuy = tNow("strategies.errors.maxAssets", { max: MAX_BASKET_ITEMS });

  if (!d.name.trim()) errors.name = tNow("strategies.errors.name");
  if (!ownAddress && !d.walletId) errors.walletId = tNow("strategies.errors.wallet");
  const triggers = triggersError(d, context);
  if (triggers) errors.triggerMode = triggers;
  if (d.allocMode === "basket" && !d.basketId) errors.basketId = tNow("strategies.errors.basket");
  if (d.allocMode === "rotation") {
    if (d.rotationBasketIds.length < 2) errors.rotationBasketIds = tNow("strategies.errors.rotationMin");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.rotationAnchor)) errors.rotationAnchor = tNow("strategies.errors.anchor");
  }
  Object.assign(errors, scheduleErrors(d));
  // An address given in advance is sent once there is one; the others are needed.
  const others = families.filter((f) => !f.own && !(f.later && !d[familyField(f)].trim()));
  if (d.destMode === "forward") {
    if (!d.forwardTo.trim()) errors.forwardTo = tNow("strategies.errors.forward");
    for (const f of others) if (!d[familyField(f)].trim()) errors[familyField(f)] = tNow("strategies.errors.forwardFamily", { chains: familyLabel(f) });
  }
  if (Object.keys(errors).length > 0) return { input: null, errors };

  const parsed = StrategyInput.safeParse({
    name: d.name.trim(),
    enabled: d.enabled,
    walletId: ownAddress ? NEW_ADDRESS_WALLET : d.walletId,
    triggerAssets: triggerAssets(d),
    percentBps: pctToBps(percent),
    allocation: allocationOf(d),
    catchUpBps: d.catchUpBps,
    maxAssetsPerBuy: maxAssets,
    executionMode: d.executionMode,
    schedule: scheduleOf(d),
    minBatchUsd: usd.minBatchUsd,
    maxFeePct: maxFee,
    feePolicy: d.feePolicy,
    maxLegFeePct: d.feePolicy === "individual" || d.maxLegFeePct.trim() === "" ? null : Number(normalizeDecimal(d.maxLegFeePct)),
    feeLevel: d.feeLevel,
    // The older fields are sent to match the policy, so a client that only reads them sees the same rule.
    pricingPolicy: d.pricingPolicy,
    stockRules: {
      tradingHours: legacyHoursOf(d.pricingPolicy),
      maxPremiumPct: premium,
      closedMarket: d.pricingPolicy === "TWENTY_FOUR_SEVEN_VERIFIED" ? d.stockClosedMarket : "wait",
      maxLastClosePremiumPct: lastClose,
    },
    unavailableFunds: d.unavailableFunds,
    minDepositUsd: usd.minDepositUsd,
    minTradeUsd: usd.minTradeUsd,
    maxTradeUsd: usd.maxTradeUsd,
    dailyCapUsd: usd.dailyCapUsd,
    slippageBps: pctToBps(slippage),
    maxPriceImpactBps: pctToBps(impact),
    retryMinutes,
    gasWaitHours: d.gasWaitHours,
    minLiquidityUsd: usd.minLiquidityUsd,
    dex: d.dex,
    depositChains: d.depositChains,
    onClose: d.onClose,
    destination:
      d.destMode === "hold"
        ? { mode: "hold" }
        : {
            mode: "forward",
            address: d.forwardTo.trim(),
            delivery: d.delivery,
            ...(others.length ? { family: Object.fromEntries(others.map((f) => [f.family, d[familyField(f)].trim()])) } : {}),
          },
  });
  if (parsed.success) return { input: parsed.data, errors };
  // Defensive: surface anything the shared schema rejects that the checks above did not catch.
  errors.name = errors.name ?? serverText(parsed.error.issues[0]?.message) ?? tNow("strategies.errors.checkForm");
  return { input: null, errors };
}
