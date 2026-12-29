import { type Allocation, type BasketItem, CASH, type HoldingStatus, type MaxAssetsPerBuy, ON_TARGET_BPS } from "@diversify/shared";
import type { LegNeed } from "./fees.ts";

/**
 * Pure planning math for batches: which basket is active and how a pot is
 * split across basket tokens. No I/O here so every rule is unit-tested.
 */

const PERIOD_MS = { day: 86_400_000, week: 7 * 86_400_000 } as const;

/** Rotation slot for `now`: floor(periods since anchor) mod n. Months are calendar months (UTC). */
export function activeBasket(allocation: Allocation, now: Date): { basketId: string; nextSwitchAt: Date | null } {
  if (allocation.mode === "basket") return { basketId: allocation.basketId, nextSwitchAt: null };
  const anchor = new Date(allocation.anchor);
  const n = allocation.basketIds.length;
  let slot: number;
  let nextSwitchAt: Date;
  if (allocation.period === "month") {
    const months = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (now.getUTCMonth() - anchor.getUTCMonth());
    const elapsed = now.getUTCDate() < anchor.getUTCDate() ? months - 1 : months;
    slot = elapsed;
    // A month without the anchor's day switches on the 1st of the next one, as `slot` does.
    const [year, month] = [anchor.getUTCFullYear(), anchor.getUTCMonth() + elapsed + 1];
    nextSwitchAt = new Date(Math.min(Date.UTC(year, month, anchor.getUTCDate()), Date.UTC(year, month + 1, 1)));
  } else {
    const len = PERIOD_MS[allocation.period];
    const elapsed = Math.floor((now.getTime() - anchor.getTime()) / len);
    slot = elapsed;
    nextSwitchAt = new Date(anchor.getTime() + (elapsed + 1) * len);
  }
  const index = ((slot % n) + n) % n; // before the anchor counts backwards, still a valid slot
  return { basketId: allocation.basketIds[index]!, nextSwitchAt };
}

export interface Leg {
  token: string;
  /** Share of the batch in bps (sums to 10000 across legs). */
  shareBps: number;
  targetWeightBps: number;
  /** Current weight of this token in the strategy's holdings, bps; null without holdings value. */
  currentWeightBps: number | null;
  /**
   * Hold mode only: the leg is smaller than the smallest buy worth its fee (or the batch's fee budget has no room for it), so it
   * buys nothing now. Its share is still the token's: the money stays in the pot, kept for it.
   */
  small?: true;
}

export interface SplitInput {
  items: { token: string; weightBps: number }[];
  /** Catch-up speed, bps of the batch that goes to the tokens under target (CatchUpBps in @diversify/shared). */
  catchUpBps: number;
  /**
   * USD value of what counts as held (H), per token: what this strategy bought, including tokens no longer in the basket
   * (see holdingsInScope). Missing = 0. Null: no holdings data, the batch is split by weights.
   */
  holdingsUsd: Map<string, number> | null;
  batchUsd: number | null;
  /** Most tokens in one batch (`maxAssetsPerBuy`); "auto": as many as the smallest leg allows; "all": every token of the basket. */
  maxAssets: MaxAssetsPerBuy;
  /**
   * The smallest leg, USD: the larger of the strategy's minimum trade and its fee floor. No leg is planned below it, at most
   * floor(batchUsd / minLegUsd) legs are, and a batch smaller than it plans none. Null or 0: no minimum.
   */
  minLegUsd: number | null;
  /** Tokens with a smallest leg of their own, where buys share an approval or a route costs more gas (fees.ts legNeeds); it replaces `minLegUsd`. */
  needs?: ReadonlyMap<string, LegNeed>;
  /** At most this many legs, whatever the rest allows (a batch that also refills gas pays for that swap too). */
  maxLegs?: number;
  /**
   * A leg below the smallest leg is not dropped (its share going to the others): it stays in the batch, flagged `small`, so every
   * token keeps the share its weight gives it. At most `maxLegs` legs are bought; the largest first, the others flagged too.
   */
  hold?: boolean;
  /**
   * Catch-up off only: USD each token is owed by earlier batches that left it out, below zero for one that got more than its share
   * (see owedAfter). It comes on top of the token's share of this batch, so the tokens left out go first.
   */
  owedUsd?: Map<string, number> | null;
  /**
   * Tokens that can't be bought right now (no route, no reference price, …): they keep their weight, so what they are owed or
   * how far they are below target is still worked out, but no leg buys them and their share goes to the others in this batch.
   */
  exclude?: ReadonlySet<string>;
  /**
   * Tokens that get no leg in this batch only because what is due to them is too small to be bought or kept now (ADR 0016): the others
   * get more, and owedAfter writes down both sides.
   */
  later?: ReadonlySet<string>;
  /**
   * "auto" only (ADR 0024, 0034): the smallest leg worth making (execution-mode.ts worthFeePct), and the same per token.
   * The legs are counted against it. A batch that can't make one such leg buys one token, at the usual minimum.
   */
  worth?: { minLegUsd: number; needs?: ReadonlyMap<string, LegNeed> } | undefined;
}

/** Sum of what counts as held: the basket's tokens in basket order, then anything held outside the basket. */
function heldTotal(items: SplitInput["items"], holdings: Map<string, number>): number {
  const listed = new Set(items.map((i) => i.token));
  // Basket tokens first and in their order, so that without holdings outside the basket the sum is the one drift always made.
  let total = items.reduce((s, i) => s + (holdings.get(i.token) ?? 0), 0);
  for (const [token, usd] of holdings) if (!listed.has(token)) total += usd;
  return total;
}

const catchUpOf = (input: SplitInput) => Math.min(10_000, Math.max(0, input.catchUpBps)) / 10_000;
const assetCap = (maxAssets: SplitInput["maxAssets"]) => Math.max(1, typeof maxAssets === "number" ? maxAssets : Number.POSITIVE_INFINITY);

/**
 * Catch-up off: the tokens a batch may buy (the `maxAssets` highest weights) and their shares of `batchUsd` by weight. `without`: shares
 * among the tokens left once these are out.
 */
function weightShares(input: SplitInput, batchUsd: number, without?: ReadonlySet<string>): Map<string, number> {
  const top = input.items
    .filter((i) => i.weightBps > 0 && !without?.has(i.token))
    .sort((a, b) => b.weightBps - a.weightBps)
    .slice(0, assetCap(input.maxAssets));
  const sum = top.reduce((s, i) => s + i.weightBps, 0);
  return new Map(top.map((i) => [i.token, (i.weightBps / sum) * batchUsd]));
}

interface Scored {
  token: string;
  score: number;
}

/**
 * The smallest leg of each token as they are asked about, largest leg first. `shared`: the first leg of a router sends the approval and
 * the later ones need only their swap; else every leg pays its own.
 */
function minimumOf(min: number, needs: SplitInput["needs"], shared: boolean, opening: "alone" | "opening") {
  const opened = new Set<string>();
  return {
    of: (token: string): number => {
      const n = needs?.get(token);
      if (!n) return min;
      if (!shared || n.router === null) return n.alone;
      return opened.has(n.router) ? n.after : n[opening];
    },
    bought: (token: string): void => {
      const router = needs?.get(token)?.router;
      if (router) opened.add(router);
    },
  };
}

/**
 * Drops the smallest leg under its minimum until every leg left clears its own, as its share is stored: whole bps, rounded down. The legs
 * then add up to the batch, so there are at most floor(batch / minimum) of them. `raw` is sorted, largest first.
 */
function dropSmall(raw: Scored[], batch: number, min: number, needs: SplitInput["needs"]): Scored[] {
  const clear = (shared: boolean): Scored[] => {
    let left = raw.filter((r) => (needs?.get(r.token)?.alone ?? min) <= batch);
    while (left.length > 1) {
      const sum = left.reduce((s, r) => s + r.score, 0);
      const minimum = minimumOf(min, needs, shared, "opening");
      const short = left.map((r) => {
        const needed = minimum.of(r.token);
        minimum.bought(r.token);
        return (Math.floor((r.score / sum) * 10_000) / 10_000) * batch < needed;
      });
      const last = short.lastIndexOf(true);
      if (last < 0) break;
      left = left.toSpliced(last, 1);
    }
    return left;
  };
  const alone = clear(false);
  if (!needs?.size) return alone;
  // Room for the fee to rise never costs the batch a leg: then each one pays its own approval, as if none were shared.
  const shared = clear(true);
  return shared.length >= alone.length ? shared : alone;
}

/**
 * The legs a batch buys: those that clear the usual minimum, and with `worth` only those worth making (ADR 0024). A batch that would buy
 * and can't make one leg worth making buys its first leg alone, so nothing waits that bought before.
 */
function legsWorth(raw: Scored[], batch: number, min: number, input: SplitInput): Scored[] {
  const usual = dropSmall(raw, batch, min, input.needs);
  // With a catch-up speed there is no ledger of what a token is owed: a light token left out would be left out again, for ever.
  if (!input.worth || input.catchUpBps > 0 || usual.length <= 1) return usual;
  const worth = dropSmall(raw, batch, Math.max(min, input.worth.minLegUsd), input.worth.needs ?? input.needs);
  return worth.length > 0 ? worth : usual.slice(0, 1);
}

/**
 * Splits a batch of `batchUsd` across basket items: (1 − k) by target weight and k to the tokens under target, where
 * k = catchUpBps / 10000. Buy-only: the target value of a token after the buy is w·(H+B) and its deficit is
 * max(0, w·(H+B) − h), with H everything that counts as held, tokens out of the basket included (they have no target
 * and are never bought). The catch-up part goes to the deficits proportionally; their sum is at least B, so it is always
 * absorbed. k = 0 is a split by weights, k = 1 sends everything to the deficits (what `rebalance: "drift"` was).
 * Without holdings data or a batch value the split is by weights.
 * Then keeps the `maxAssets` largest legs. With k = 0 and `owedUsd`, a token's score is its share by weight plus what it is
 * owed. At most `maxLegs` legs; with a minimum leg at most floor(batchUsd / minLegUsd), the smallest dropped until every
 * leg clears the minimum, renormalising; a batch below the minimum gets no leg at all.
 * With `hold` the legs below the minimum (and those past `maxLegs`) are kept as they are, flagged `small`, and the others
 * are not renormalised: each token's share is the one its weight gives it, bought or kept.
 */
export function splitBatch(input: SplitInput): Leg[] {
  const { items } = input;
  const holdings = input.holdingsUsd;
  const totalHeld = holdings ? heldTotal(items, holdings) : 0;
  const current = (token: string) => (holdings && totalHeld > 0 ? Math.round(((holdings.get(token) ?? 0) / totalHeld) * 10_000) : null);
  const batch = input.batchUsd;
  const min = batch !== null && input.minLegUsd !== null && input.minLegUsd > 0 ? input.minLegUsd : null;
  if (min !== null && batch! < min) return [];

  const k = catchUpOf(input);
  let raw = items.map((i) => ({ token: i.token, score: i.weightBps }));
  if (k > 0 && holdings && batch !== null && batch > 0) {
    const after = totalHeld + batch;
    const deficits = items.map((i) => Math.max(0, (i.weightBps / 10_000) * after - (holdings.get(i.token) ?? 0)));
    const owed = deficits.reduce((s, d) => s + d, 0);
    // Scaled by the total deficit: score / sum = (1 − k)·w + k·deficit/owed, and k = 1 scores exactly the deficits.
    if (owed > 0) raw = items.map((i, n) => ({ token: i.token, score: (1 - k) * (i.weightBps / 10_000) * owed + k * deficits[n]! }));
  }

  raw = raw
    .filter((r) => r.score > 0 && !input.exclude?.has(r.token) && !input.later?.has(r.token))
    .sort((a, b) => b.score - a.score)
    .slice(0, assetCap(input.maxAssets));
  if (k === 0 && input.owedUsd?.size && batch !== null && batch > 0) {
    // Owed money is USD, so the shares by weight are too. The sort is stable: equal scores keep the basket's order.
    const fair = weightShares(input, batch);
    const due = raw
      .map((r) => ({ token: r.token, score: (fair.get(r.token) ?? 0) + (input.owedUsd!.get(r.token) ?? 0) }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score);
    // Every token that can be bought is ahead (the ones behind can't be bought now): the split is by weights, the money doesn't wait.
    if (due.length > 0) raw = due;
  }
  const hold = input.hold === true;
  if (input.maxLegs !== undefined && !hold) raw = raw.slice(0, Math.max(1, input.maxLegs));
  if (min !== null && !hold) raw = legsWorth(raw, batch!, min, input);
  const sum = raw.reduce((s, r) => s + r.score, 0);
  const legs: Leg[] = raw.map((r) => ({
    token: r.token,
    shareBps: Math.floor((r.score / sum) * 10_000),
    targetWeightBps: items.find((i) => i.token === r.token)!.weightBps,
    currentWeightBps: current(r.token),
  }));
  // Rounding remainder goes to the largest leg so shares sum to exactly 10000.
  const remainder = 10_000 - legs.reduce((s, l) => s + l.shareBps, 0);
  if (legs[0]) legs[0].shareBps += remainder;
  if (hold) flagSmall(legs, batch, min, input);
  return legs;
}

/** Hold mode: which legs buy nothing now (Leg.small). */
function flagSmall(legs: Leg[], batch: number | null, min: number | null, input: SplitInput): void {
  // The largest legs buy, as far as the batch's fee budget goes; a leg below the minimum, or past the budget, keeps its share.
  // The stablecoin share costs no swap for a stablecoin pot and is never held back for its size.
  const budget = input.maxLegs === undefined ? Number.POSITIVE_INFINITY : Math.max(1, input.maxLegs);
  const minimum = min === null ? null : minimumOf(min, input.needs, true, "alone");
  let buying = 0;
  for (const leg of legs) {
    if (leg.token === CASH) continue;
    // `min` is only set with a batch value (see splitBatch), so the batch is known here.
    const fits = minimum === null || (leg.shareBps / 10_000) * (batch ?? 0) >= minimum.of(leg.token);
    if (!fits || buying >= budget) {
      leg.small = true;
      continue;
    }
    buying++;
    minimum?.bought(leg.token);
  }
}

/**
 * Hold mode with a shared fee budget: the legs left out keep their money, which pays for nothing now. So the largest legs whose fees
 * together stay within `feePct` of what they spend are bought (larger legs have more room, so it is the longest such run from the
 * largest) and the rest is kept.
 */
export function keepToBudget(input: SplitInput, legs: Leg[], legFeeUsd: number, feePct: number): { input: SplitInput; legs: Leg[] } {
  const buyable = legs.filter((l) => !l.small).sort((a, b) => b.shareBps - a.shareBps);
  let n = 0;
  let spent = 0;
  for (const l of buyable) {
    const legUsd = (l.shareBps / 10_000) * (input.batchUsd ?? 0);
    if ((n + 1) * legFeeUsd > (feePct / 100) * (spent + legUsd) + 1e-12) break;
    n++;
    spent += legUsd;
  }
  if (n === 0) return { input, legs: legs.map((l) => ({ ...l, small: true as const })) };
  if (n === buyable.length) return { input, legs };
  const fitted = { ...input, maxLegs: n };
  return { input: fitted, legs: splitBatch(fitted) };
}

/**
 * What an item of a logical basket holds: its own token and its alternatives counted together, under the item's token. The
 * alternatives are the owner's choice of other representations of the same thing, so the weight of the item counts them all.
 */
export function foldAlternatives(holdings: Map<string, number>, items: readonly Pick<BasketItem, "token" | "alternatives">[]): Map<string, number> {
  if (!items.some((i) => i.alternatives?.length)) return holdings;
  const out = new Map(holdings);
  for (const item of items) {
    for (const alt of item.alternatives ?? []) {
      const usd = out.get(alt);
      if (usd === undefined) continue;
      out.delete(alt);
      out.set(item.token, (out.get(item.token) ?? 0) + usd);
    }
  }
  return out;
}

/**
 * What counts as held (H) when a batch buys the active basket. One basket: everything the strategy bought, so a token
 * taken out of the basket still counts and the weights are measured against the whole portfolio. A rotation: only the
 * active basket's tokens. Each basket catches up on its own, and moving to the next basket is not a change of it.
 */
export function holdingsInScope(holdings: Map<string, number>, allocation: Allocation, activeTokens: Iterable<string>): Map<string, number> {
  if (allocation.mode === "basket") return holdings;
  const active = new Set(activeTokens);
  return new Map([...holdings].filter(([token]) => active.has(token)));
}

/** Whether every token (held or listed) is within ON_TARGET_BPS of its target; a token out of the basket has a target of 0. */
function onTarget(items: SplitInput["items"], held: Map<string, number>): boolean {
  const total = heldTotal(items, held);
  if (!(total > 0)) return false;
  const targets = new Map(items.map((i) => [i.token, i.weightBps]));
  for (const token of new Set([...targets.keys(), ...held.keys()])) {
    const now = ((held.get(token) ?? 0) / total) * 10_000;
    if (Math.abs(now - (targets.get(token) ?? 0)) > ON_TARGET_BPS) return false;
  }
  return true;
}

/**
 * Batches of `batchUsd` until every token is on target, if prices stayed where they are and each batch were bought as
 * split. 0 = on target now; null = not within `limit` batches, or no batch value to go by. An estimate for the panel:
 * nothing in the engine waits for it.
 */
export function batchesToTarget(input: SplitInput, limit = 1_000): number | null {
  const batch = input.batchUsd;
  if (batch === null || !(batch > 0)) return null;
  const held = new Map(input.holdingsUsd ?? []);
  let owedUsd = input.owedUsd;
  for (let n = 0; n <= limit; n++) {
    if (onTarget(input.items, held)) return n;
    const next = { ...input, holdingsUsd: held, owedUsd };
    const legs = splitBatch(next);
    if (!legs.length) return null; // a batch below the smallest leg buys nothing, now or later
    for (const leg of legs) held.set(leg.token, (held.get(leg.token) ?? 0) + (leg.shareBps / 10_000) * batch);
    // The ledger gives the tokens this batch left out their turn, as after a real one.
    if (owedUsd) owedUsd = owedAfter(next, legs, owedUsd);
  }
  return null;
}

/**
 * Catch-up off: what each token is owed after a batch of `batchUsd` split into `legs`, starting from `owed`. A token the
 * batch could buy (one of the `maxAssets` highest weights) is owed its share by weight and what it was owed before, less
 * what the batch gives it; nothing else is owed anything. With "auto" it is below 0 for a token that got more because others were too
 * small to buy: it gets that much less later, so the weights come back (ADR 0016). The money of a token that can't be bought at all (`exclude`) goes to
 * the others for good, so what they got of it is not held against them. A batch that buys every token at its weight leaves nothing owed.
 */
export function owedAfter(input: SplitInput, legs: Leg[], owed: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  const batch = input.batchUsd;
  if (catchUpOf(input) > 0 || batch === null || !(batch > 0)) return out;
  const bought = new Map(legs.map((l) => [l.token, (l.shareBps / 10_000) * batch]));
  const among = input.exclude?.size ? weightShares(input, batch, input.exclude) : null;
  for (const [token, fair] of weightShares(input, batch)) {
    const before = (owed.get(token) ?? 0) - (bought.get(token) ?? 0);
    let left = before + fair;
    // A number of tokens the owner set works as it always did: only what a token is behind is remembered.
    if (left < 0) left = input.maxAssets === "auto" ? Math.min(0, before + (among?.get(token) ?? fair)) : 0;
    // Shares are whole bps: up to 2 bps of the batch (and under a cent) is rounding, not money a token waits for. With "auto" all of it is
    // kept: a small weight's share of a small batch is under a cent too, and forgotten each time it would never be bought.
    if (Math.abs(left) > (input.maxAssets === "auto" ? 1e-6 : Math.max(0.01, batch * 2e-4))) out.set(token, left);
  }
  return out;
}

export interface SplitRow {
  token: string;
  targetWeightBps: number;
  currentWeightBps: number | null;
  valueUsd: number;
  nextShareBps: number;
  inBasket: boolean;
  status: HoldingStatus | null;
}

/** The next batch's split shown per token: the basket's tokens in basket order, then what is held outside the basket. */
export function nextSplit(input: SplitInput, legs = splitBatch(input)): { rows: SplitRow[]; heldUsd: number; batchesToTarget: number | null } {
  const holdings = input.holdingsUsd ?? new Map<string, number>();
  const heldUsd = heldTotal(input.items, holdings);
  const shares = new Map(legs.map((l) => [l.token, l.small ? 0 : l.shareBps]));
  const listed = new Set(input.items.map((i) => i.token));
  const row = (token: string, targetWeightBps: number, inBasket: boolean): SplitRow => {
    const valueUsd = holdings.get(token) ?? 0;
    const currentWeightBps = heldUsd > 0 ? Math.round((valueUsd / heldUsd) * 10_000) : null;
    let status: HoldingStatus | null = null;
    if (!inBasket) status = "removed";
    else if (currentWeightBps !== null)
      status = Math.abs(currentWeightBps - targetWeightBps) <= ON_TARGET_BPS ? "on_target" : currentWeightBps < targetWeightBps ? "under" : "over";
    return { token, targetWeightBps, currentWeightBps, valueUsd, nextShareBps: shares.get(token) ?? 0, inBasket, status };
  };
  const rows = [
    ...input.items.map((i) => row(i.token, i.weightBps, true)),
    ...[...holdings].filter(([token, usd]) => !listed.has(token) && usd > 0).map(([token]) => row(token, 0, false)),
  ];
  return { rows, heldUsd, batchesToTarget: batchesToTarget(input) };
}

/** Splits an integer amount by leg shares; the last leg takes the remainder so nothing is lost. */
export function splitAmount(amount: bigint, legs: { shareBps: number }[]): bigint[] {
  const parts = legs.map((l) => (amount * BigInt(l.shareBps)) / 10_000n);
  const used = parts.reduce((s, p) => s + p, 0n);
  if (parts.length) parts[parts.length - 1]! += amount - used;
  return parts;
}
