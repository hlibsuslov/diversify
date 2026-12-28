import { NATIVE } from "@diversify/shared";
import type { ChainDriver, FeeLevel } from "../chains/types.ts";
import type { SeenFee } from "../db/store.ts";
import { plannedSwapFee } from "./seen-fees.ts";

/**
 * The network fee of one buy, as the scheduler plans it and the executor checks it: one rule for both, so a leg the planner
 * creates is a leg the executor lets through unless the fee rose since.
 */

/** A swap through a vault costs about 2.1 times the gas of a direct router swap (policy checks, TWAP reads). */
const VAULT_FEE_NUM = 21n;
const VAULT_FEE_DEN = 10n;

/**
 * Network fee of one send of `asset` (null: a token, not yet known) to a recipient, native base units: the chain's own figure for a
 * transfer where it has one, which is a fraction of a swap's (on Solana a third or less), else a swap's (never less than it may be).
 */
export async function deliveryFee(driver: ChainDriver, level: FeeLevel, asset: string | null): Promise<bigint> {
  return driver.estimateDeliveryFee ? driver.estimateDeliveryFee(asset, level) : driver.estimateSwapFee(level);
}

/**
 * Network fee of one buy paid with `assetIn`, native base units: the swap, plus the approval a token sends first on chains
 * that need one, plus `transfers` sends of the output (`assetOut`; each priced as a transfer, see deliveryFee), about 2.1 times
 * through a vault. A buy whose approval another one sends (legNeeds), or whose allowance is there, is counted `approved`. The
 * planner and the executor both use it, so a leg planned is a leg let through unless fees rose since.
 */
export async function buyFee(
  driver: ChainDriver,
  level: FeeLevel,
  assetIn: string,
  opts: {
    vault: boolean;
    transfers?: number;
    assetOut?: string | null /** Swaps the buy signs (a conversion and its buy: 2). */;
    swaps?: number /** Its approval already landed: not paid again. */;
    approved?: boolean;
    /** Gas this swap was seen to use: more than a typical swap's raises the fee, less never lowers it. */
    gas?: bigint;
    /** What the strategy's swaps were built to pay lately (seen-fees.ts): counted in place of the estimate where that says so. */
    seen?: readonly SeenFee[];
    /** The fee of the buy's own swap, known exactly (the built transaction's): it takes the place of one planned swap. */
    swapFee?: bigint;
    /** Approvals the built transactions hold (a cleared allowance among them): counted in place of the driver's own guess. */
    approvals?: number;
  },
): Promise<bigint> {
  const swaps = BigInt(opts.swaps ?? 1);
  // A swap whose fee is known asks nobody: an estimate that can't be read then holds nothing back.
  const planned = opts.swapFee !== undefined && swaps === 1n ? 0n : plannedSwapFee(await driver.estimateSwapFee(level), opts.seen ?? [], level);
  const typical = opts.swapFee !== undefined ? opts.swapFee + planned * (swaps - 1n) : planned * swaps;
  const weighs = opts.swapFee === undefined && opts.gas !== undefined && driver.typicalSwapGas && opts.gas > driver.typicalSwapGas;
  const swap = weighs ? (typical * opts.gas!) / driver.typicalSwapGas! : typical;
  const approval = assetIn !== NATIVE && !opts.approved && driver.estimateApprovalFee ? await driver.estimateApprovalFee(level, opts.approvals) : 0n;
  const transfers = BigInt(opts.transfers ?? 0);
  const delivery = transfers > 0n ? transfers * (await deliveryFee(driver, level, opts.assetOut ?? null)) : 0n;
  const fee = swap + approval + delivery;
  return opts.vault ? (fee * VAULT_FEE_NUM) / VAULT_FEE_DEN : fee;
}

/** The most a fee may be of its buy, %: one figure, or one that depends on the fee itself (worthFeePct). */
export type FeeLimit = number | ((feeUsd: number) => number);

/** The smallest buy whose fee stays within `maxFeePct` of it, USD. */
export const minBuyUsd = (feeUsd: number, maxFeePct: FeeLimit): number => feeUsd / ((typeof maxFeePct === "number" ? maxFeePct : maxFeePct(feeUsd)) / 100);

/** A dollar amount for a message: cents from $0.10 up, two significant digits below (a fee of $0.024 is not "$0.02"). */
export const usdText = (usd: number): string => `$${usd >= 0.1 ? usd.toFixed(2) : usd.toPrecision(2)}`;

export interface AssetFee {
  asset: string;
  /** What the pot holds of it, USD. */
  usd: number;
  /** Network fee of one buy paid with it, USD. */
  feeUsd: number;
  /** Of it, the swap itself and the approval before it. Absent: every buy is planned with the whole fee. */
  swapUsd?: number;
  approvalUsd?: number;
  /** Of it, the send of the output that a buy paid straight to the recipient does not make. */
  deliveryUsd?: number;
  /** One approval. `approvalUsd` is what a swap may need on a route nobody knows yet (two of them while the Uniswap API venue is on). */
  oneApprovalUsd?: number;
}

export interface FeeFloor {
  /** The assets this batch spends; the others stay in the pot until they can pay for a buy of their own. */
  spend: string[];
  /** The smallest leg of the batch, USD: every asset's part of it pays at most `maxFeePct` in fees. */
  minLegUsd: number;
}

/**
 * Which input assets a batch spends, and its smallest leg. A leg buys one token with a part of every asset the batch spends,
 * one swap each, and each swap has to stay within the fee limit on its own: the smallest leg is set by the asset that can
 * pay for the fewest legs. An asset that can't pay for as many legs as the batch wants (up to what the best-funded asset
 * can) stays in the pot, so a little of a second coin never holds back the rest. Null: no asset can pay for one leg.
 */
export function feeFloor(assets: AssetFee[], maxFeePct: number, legsWanted: number): FeeFloor | null {
  const rated = assets
    .map((a) => {
      const min = minBuyUsd(a.feeUsd, maxFeePct);
      // How many legs this asset alone can pay for within the limit.
      return { ...a, min, legs: min > 0 ? a.usd / min : Number.POSITIVE_INFINITY };
    })
    .filter((a) => a.usd > 0)
    .sort((x, y) => y.legs - x.legs);
  const best = rated[0];
  if (!best || best.legs < 1) return null;
  const wanted = Math.max(1, Math.min(Math.floor(best.legs), legsWanted));
  const spend = rated.filter((a) => a.legs >= wanted);
  return { spend: spend.map((a) => a.asset), minLegUsd: legFloor(spend, maxFeePct) };
}

/** The smallest leg of a batch spending `assets`, USD: the batch over the fewest legs one of its assets can pay for. */
export function legFloor(assets: AssetFee[], maxFeePct: FeeLimit): number {
  const batchUsd = assets.reduce((s, a) => s + a.usd, 0);
  let fewest = Number.POSITIVE_INFINITY;
  for (const a of assets) {
    const min = minBuyUsd(a.feeUsd, maxFeePct);
    if (min > 0) fewest = Math.min(fewest, a.usd / min);
  }
  return Number.isFinite(fewest) ? batchUsd / fewest : 0;
}

/**
 * How much a plan lets the network fee rise before the buy is made: Ethereum's base fee moves by up to 12.5% a block (EIP-1559), and a
 * buy that no longer fits its limit goes back to the pot for nothing. The executor still holds every buy to the limit itself.
 */
export const PLAN_FEE_ROOM = 1.25;

/**
 * How dear a plan may take a route for (600k gas on EVM chains; a choice, not a measurement). The gas is a provider's word: one absurd
 * figure would hold a pot back until it is forgotten. The executor checks the figure as it is.
 */
const MAX_FEE_RATIO = 4;
/** What a swap of `gas` costs over a typical one, for planning: 1 to MAX_FEE_RATIO. */
export const plannedFeeRatio = (gas: number, typical: bigint): number => Math.min(MAX_FEE_RATIO, Math.max(1, gas / Number(typical)));

/** The fee of a buy whose swap costs `feeRatio` times a typical one, USD. */
export const feeOnRoute = (f: AssetFee, feeRatio = 1): number => f.feeUsd + (f.swapUsd ?? f.feeUsd) * (Math.max(1, feeRatio) - 1);

/** What the last quote for a token showed (Store.lastSwapRoutes), as far as a plan uses it. */
export interface PlannedRoute {
  /** Who spends the input token (a router): the buys through one router share an approval. Null: not known, or not shared. */
  router: string | null;
  /** The swap's fee over a typical swap's: 1 or more. */
  feeRatio: number;
  /** Its last buy was paid to the recipient by the swap itself: planned without the send. The executor checks the buy it builds. */
  direct?: boolean;
  /** Approvals a first swap through its router sends (ChainDriver.approvalsThrough). Absent: what a swap may need on any route. */
  approvals?: number;
}

/** The approval of a buy on its route, USD: never more than what any route may need. */
const approvalOn = (f: AssetFee, route?: Pick<PlannedRoute, "approvals">): number =>
  route?.approvals === undefined || f.oneApprovalUsd === undefined ? (f.approvalUsd ?? 0) : Math.min(f.approvalUsd ?? 0, f.oneApprovalUsd * route.approvals);

/** The fee of a buy on the route its token was last seen on, USD: feeOnRoute less the send and the approval that route does without. */
export const routeFee = (f: AssetFee, route?: Omit<PlannedRoute, "router">): number =>
  feeOnRoute(f, route?.feeRatio) - (route?.direct ? (f.deliveryUsd ?? 0) : 0) - ((f.approvalUsd ?? 0) - approvalOn(f, route));

/** The smallest leg of one token, USD. */
export interface LegNeed extends PlannedRoute {
  /** The leg pays its own approval. */
  alone: number;
  /** The same with room for the fee to rise: for the leg whose approval the others of its router use. */
  opening: number;
  /** Another leg of the batch sends the approval; with room for the fee to rise, and never more than `alone`. */
  after: number;
}

/**
 * The smallest leg of each token whose last route is known. An allowance belongs to the wallet, the token paid with and the router, and
 * the executor approves what all open buys need at once (Executor.allowanceTarget): one leg pays the approval, the others only their swap.
 */
export function legNeeds(assets: AssetFee[], maxFeePct: FeeLimit, minTradeUsd: number, routes: ReadonlyMap<string, PlannedRoute>): Map<string, LegNeed> {
  const need = (feeOf: (f: AssetFee) => number) =>
    Math.max(
      minTradeUsd,
      legFloor(
        assets.map((f) => ({ ...f, feeUsd: feeOf(f) })),
        maxFeePct,
      ),
    );
  const out = new Map<string, LegNeed>();
  for (const [token, route] of routes) {
    const full = (f: AssetFee) => routeFee(f, route);
    const alone = need(full);
    out.set(token, {
      ...route,
      alone,
      opening: need((f) => full(f) * PLAN_FEE_ROOM),
      after: Math.min(
        alone,
        need((f) => (full(f) - approvalOn(f, route)) * PLAN_FEE_ROOM),
      ),
    });
  }
  return out;
}

type Needs = ReadonlyMap<string, LegNeed> | undefined;
const sum = (assets: readonly AssetFee[], of: (f: AssetFee) => number) => assets.reduce((n, f) => n + of(f), 0);

/** Network fee of buying a token with one asset, its own approval included, USD. */
const legFee = (token: string, f: AssetFee, needs: Needs): number => routeFee(f, needs?.get(token));

/** The same of several (what a batch leaves out of its legs). */
export const partsFeeUsd = (parts: readonly { l: { token: string }; f: AssetFee }[], needs: Needs): number =>
  parts.reduce((n, { l, f }) => n + legFee(l.token, f, needs), 0);

/** Approvals a batch buying `legs` sends per input token: one for each router, and one for each token whose router isn't known. */
export function approvalsOf(legs: readonly { token: string }[], needs: Needs): number {
  return new Set(legs.map((l) => needs?.get(l.token)?.router ?? l)).size;
}

/** Network fee of buying `legs` with every asset of `spend`, USD. */
export function legsFeeUsd(legs: readonly { token: string }[], spend: readonly AssetFee[], needs: Needs): number {
  // The first leg of a router pays its approval; the others are spared the one their own route would have sent.
  const opened = new Set<unknown>();
  let total = 0;
  for (const l of legs) {
    const route = needs?.get(l.token);
    const key = route?.router ?? l;
    total += sum(spend, (f) => legFee(l.token, f, needs) - (opened.has(key) ? approvalOn(f, route) : 0));
    opened.add(key);
  }
  return total;
}

/**
 * The most legs of `batch` whose fees, paid with every asset of `spend`, fit `budgetUsd` (more than zero a leg). `buying`: the legs it has
 * now; the dear routes among them are counted first, so the legs it ends up with fit whichever they are.
 */
export function legsWithin(
  budgetUsd: number,
  spend: readonly AssetFee[],
  batch: { items: readonly { token: string }[]; needs?: Needs },
  buying: readonly { token: string }[] = batch.items,
): number {
  const extra = buying
    .map((l) => sum(spend, (f) => legFee(l.token, f, batch.needs) - f.feeUsd))
    .filter((usd) => usd > 0)
    .sort((a, b) => b - a);
  let n = typicalLegs(budgetUsd, spend, batch);
  const left = (legs: number) => budgetUsd - extra.slice(0, legs).reduce((a, b) => a + b, 0);
  while (n > 0 && extra.length > 0 && typicalLegs(left(n), spend, batch) < n) n--;
  return n;
}

/** The same where every swap costs what a typical one does. */
function typicalLegs(budgetUsd: number, spend: readonly AssetFee[], batch: { items: readonly { token: string }[]; needs?: Needs }): number {
  const eachUsd = sum(spend, (f) => f.feeUsd);
  const alone = Math.floor(budgetUsd / eachUsd + 1e-9);
  const approvals = batch.needs ? approvalsOf(batch.items, batch.needs) : Number.POSITIVE_INFINITY;
  if (alone <= approvals) return alone;
  const approvalUsd = sum(spend, (f) => f.approvalUsd ?? 0);
  return Math.floor((budgetUsd - approvals * approvalUsd) / (eachUsd - approvalUsd) + 1e-9);
}
