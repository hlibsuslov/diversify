import {
  CASH,
  BatchPreview,
  CHAINS,
  type ChainKey,
  itemChain,
  NATIVE,
  normalizeAsset,
  SplitPreview,
  SplitPreviewRequest,
  type StrategyPlanState,
  type BatchLanePreview,
} from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import { DirectUnsupportedError, type FeeLevel } from "../chains/types.ts";
import type { StrategyRow, WalletRow } from "../db/store.ts";
import { HttpError, type ZodApi } from "./request.ts";
import { checkBuys } from "./buy-preview.ts";
import { batchCosts } from "../engine/costs.ts";
import { foldAlternatives, holdingsInScope, nextSplit } from "../engine/allocator.ts";
import type { BatchPlan } from "../engine/scheduler.ts";
import { addressBook } from "../engine/address-book.ts";
import { isRemoteLane, laneViews, strategyChains } from "../engine/lanes.ts";
import { planState } from "./routes-replan.ts";
import { accountSetupTransactions, chooseDelivery, sameAddress } from "../engine/delivery.ts";
import { buildDirectRoute } from "../engine/direct-route.ts";
import { strategyOr404, basketIdsOf } from "./strategy-rules.ts";
import { laneStates } from "./strategy-view.ts";

const IdParam = z.object({ id: z.string() });

type BatchPreviewDelivery = NonNullable<z.infer<typeof BatchPreview>["delivery"]>;

/** A plan's buys on the lane `s` (its chain, wallet and destination) as the executor would meet them: quoted and checked, with their costs and delivery. */
async function checkedPlan(app: App, s: StrategyRow, plan: BatchPlan) {
  const w = app.store.getWallet(s.walletId)!;
  const planned = plannedDelivery(s, w);
  // The executor's own checks on each quote (buy-checks.ts), and what the batch costs in the chain's coin.
  const checked = await checkBuys(app, s, w, plan);
  const legs: z.infer<typeof BatchPreview>["legs"] = [];
  for (const b of checked) {
    legs.push({
      assetIn: b.assetIn,
      assetOut: b.token,
      symbolOut: app.store.getToken(s.chain, b.token)?.symbol ?? null,
      amountIn: b.amount.toString(),
      usdValue: b.usdValue,
      targetWeightBps: b.leg.targetWeightBps,
      currentWeightBps: b.leg.currentWeightBps,
      quote: b.quote,
      error: b.kept
        ? plan.small?.includes(b.leg.token) || plan.minimums?.has(b.leg.token)
          ? b.check.reason
          : "Kept in the pot for this token: it can't be bought right now"
        : b.error,
      check: b.check,
      ...(b.quote && planned.mode === "direct"
        ? { directBlocked: await directBlocked(app, s, w, planned.to, { assetIn: b.assetIn, assetOut: b.token, amountIn: b.amount }) }
        : {}),
    });
  }
  const costs = await batchCosts(
    app,
    s,
    checked.filter((b) => !b.kept && b.check.code !== "session_wait").map((b) => ({ assetIn: b.assetIn, token: b.token })),
  ).catch(() => null);
  return { legs, costs, delivery: await previewDelivery(app, s, w, legs.length, plan.feeEstimateUsd) };
}

/**
 * The strategy's other lanes, each planned as the scheduler plans it: on its own wallet and chain, from what that wallet can
 * spend (money owed to another lane is not spendable where it landed), quoted and checked on that chain, delivered to its
 * family's address. A lane that can't plan says why and what it waits for. Empty for a strategy on one chain.
 */
async function remoteLanePreviews(app: App, s: StrategyRow, state: StrategyPlanState): Promise<BatchLanePreview[]> {
  const remote = laneViews(app.store, s).filter(isRemoteLane);
  if (remote.length === 0) return [];
  const waits = await laneStates(
    app,
    s,
    remote.map((v) => v.chain),
  );
  const out: BatchLanePreview[] = [];
  for (const v of remote) {
    const lane = state.lanes?.find((l) => l.chain === v.chain);
    const plan = await app.scheduler.preview(v);
    const head = {
      chain: v.chain,
      walletId: v.walletId,
      wait: waits.find((l) => l.chain === v.chain)?.potWait ?? null,
      blockingReasons: lane?.blockingReasons ?? [],
      nextCheckAt: lane?.nextCheckAt ?? null,
      owed: waits.find((l) => l.chain === v.chain)?.owed ?? [],
    };
    if (typeof plan === "string") {
      out.push({
        ...head,
        totalUsd: lane?.totalUsd ?? 0,
        feeEstimateUsd: null,
        legs: [],
        costs: null,
        status: !lane || lane.totalUsd === 0 || lane.funds.length === 0 ? "empty" : "waiting",
        waitingReason: lane?.waitingReason ?? plan,
      });
      continue;
    }
    out.push({
      ...head,
      totalUsd: plan.totalUsd,
      feeEstimateUsd: plan.feeEstimateUsd,
      ...(await checkedPlan(app, v, plan)),
      status: lane?.canExecuteNow ? "ready" : "waiting",
      waitingReason: lane?.waitingReason ?? null,
    });
  }
  return out;
}

/**
 * The batch a split preview is worked out for, USD per asset it pays with: the real pot (at least the smallest batch the schedule spends), or
 * with an empty pot the average of the latest batches, else that smallest batch. Null when none of them is known.
 */
async function nextBatch(app: App, s: StrategyRow): Promise<Map<string, number> | null> {
  const pot = new Map<string, number>();
  // The strategy's own chain's lane: its credits not owed elsewhere.
  const credits = app.store.lanesOf(s).length ? app.store.spendableCredits(s.id, s.walletId) : app.store.openCredits(s.id);
  for (const c of credits) {
    if (c.depositId && app.store.getDeposit(c.depositId)?.simulated) continue;
    const usd = await app.prices.valueUsd(s.chain, c.asset, BigInt(c.amount)).catch(() => null);
    if (usd === null) return null;
    pot.set(c.asset, (pot.get(c.asset) ?? 0) + usd);
  }
  const smallest = Math.max(s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : 0, s.minBatchUsd ?? 0);
  const potUsd = [...pot.values()].reduce((a, b) => a + b, 0);
  if (potUsd > 0) return new Map([...pot].map(([asset, usd]) => [asset, usd * Math.max(1, smallest / potUsd)]));
  const usd = app.store.averageBatchUsd(s.id, 10) ?? smallest;
  return usd > 0 ? new Map([[s.triggerAssets.find((a) => a !== "*") ?? NATIVE, usd]]) : null;
}

/**
 * Where the batch's output goes and what that costs in transactions. Reads only: the plan is what the engine tries first
 * (it can still fall back, by the owner's policy, when a route can't deliver directly).
 */
function plannedDelivery(s: StrategyRow, w: WalletRow) {
  const to = s.destination.mode === "forward" ? s.destination.address : null;
  const policy = s.destination.mode === "forward" ? s.destination.delivery : null;
  const { mode } = chooseDelivery(
    { kind: "auto_buy", toAddress: to, chain: s.chain, params: policy ? { delivery: policy } : {} },
    w,
    w.keySource === "contract",
  );
  return { to, policy, mode };
}

/**
 * Why a leg of a direct plan can't be paid to the recipient straight away, or null. The same route the engine would take (a V3
 * route that can't pay is tried again through V2), asked of the driver without signing anything. Solana is left out: its swap is
 * built and simulated by Jupiter, which a preview should not trigger for every leg.
 */
async function directBlocked(
  app: App,
  s: StrategyRow,
  w: WalletRow,
  to: string | null,
  leg: { assetIn: string; assetOut: string; amountIn: bigint },
): Promise<string | null> {
  if (!to || CHAINS[s.chain].kind === "solana") return null;
  const driver = app.chains.get(s.chain);
  const request = { ...leg, slippageBps: s.slippageBps, wallet: w.address };
  try {
    const quote = await driver.quote({ ...request, dexes: s.dex === "auto" ? undefined : [s.dex] });
    await buildDirectRoute(driver, quote, {
      wallet: w.address,
      recipient: to,
      quoteRequest: request,
      pinned: s.dex !== "auto",
      accept: (alt) => alt.priceImpactBps === null || alt.priceImpactBps <= s.maxPriceImpactBps,
    });
    return null;
  } catch (err) {
    return err instanceof DirectUnsupportedError ? err.reason : null;
  }
}

async function previewDelivery(app: App, s: StrategyRow, w: WalletRow, legCount: number, swapFeeUsd: number | null): Promise<BatchPreviewDelivery> {
  const { to, policy, mode } = plannedDelivery(s, w);
  const label = to ? (addressBook(app.store).find((e) => e.chain === s.chain && sameAddress(s.chain, e.address, to))?.label ?? null) : null;
  // One more transfer costs at most about what a swap does; it is only paid on the forward path.
  const perTransfer = await app.chains
    .get(s.chain)
    .estimateSwapFee(s.feeLevel as FeeLevel)
    .catch(() => null);
  const perTransferUsd = perTransfer === null ? null : await app.prices.valueUsd(s.chain, NATIVE, perTransfer).catch(() => null);
  return {
    chain: s.chain,
    source: w.address,
    recipient: to,
    recipientLabel: label,
    policy,
    plan: mode,
    swapFeeUsd,
    forwardFeeUsd: to && perTransferUsd !== null ? perTransferUsd * legCount : null,
    transactions: legCount * (mode === "forward" ? 2 : 1),
    setupTransactions: accountSetupTransactions(s.chain, mode, legCount),
  };
}

/** The next buys before they happen: the batch with its quotes and costs, and the split alone. Nothing here buys. */
export function registerBatchPreviewRoutes(r: ZodApi, app: App): void {
  r.post("/api/strategies/:id/preview", { schema: { params: IdParam, response: { 200: BatchPreview } } }, async (req) => {
    const s = strategyOr404(app, req.params.id);
    const plan = await app.scheduler.preview(s);
    // Waiting is a normal state, not an error: the preview says why and when it is checked again (and shows the plan where
    // there is one). Only a strategy with no basket to plan from has nothing to show.
    const state = await planState(app, s);
    const status = {
      waitingReason: state.waitingReason,
      blockingReasons: state.blockingReasons,
      nextCheckAt: state.nextCheckAt,
      configurationVersion: state.configurationVersion,
    };
    if (typeof plan === "string") {
      const basketId = app.scheduler.state(s).activeBasketId;
      if (!basketId || !app.store.getBasket(basketId)) throw new HttpError(409, "nothing_to_preview", plan, "Give the strategy a basket.");
      const lanes = await remoteLanePreviews(app, s, state);
      return {
        basketId,
        totalUsd: state.totalUsd,
        feeEstimateUsd: null,
        legs: [],
        costs: null,
        ...status,
        status: state.totalUsd === 0 || state.funds.length === 0 ? ("empty" as const) : ("waiting" as const),
        waitingReason: state.waitingReason ?? plan,
        ...(lanes.length ? { lanes } : {}),
      };
    }
    const lanes = await remoteLanePreviews(app, s, state);
    return {
      basketId: plan.basketId,
      totalUsd: plan.totalUsd,
      feeEstimateUsd: plan.feeEstimateUsd,
      ...(await checkedPlan(app, s, plan)),
      ...status,
      status: state.canExecuteNow ? ("ready" as const) : ("waiting" as const),
      ...(lanes.length ? { lanes } : {}),
    };
  });

  /**
   * What the next buys would be with what the strategy holds now: the engine's own split for its catch-up speed, at today's
   * prices and network fee, without quotes. A basket on several chains is split by weight alone: each chain's batch has a fee of its own. With `basket`, one of the strategy's baskets as it is about to be saved (it is then taken
   * as the active one). Reads only.
   */
  r.post(
    "/api/strategies/:id/next-split",
    { schema: { params: IdParam, body: SplitPreviewRequest, response: { 200: SplitPreview } } },
    async (req): Promise<SplitPreview> => {
      const s = strategyOr404(app, req.params.id);
      const proposed = req.body.basket;
      if (proposed && !basketIdsOf(s.allocation).includes(proposed.id)) throw new HttpError(400, "bad_basket", "The strategy does not buy this basket");
      const basketId = proposed?.id ?? app.scheduler.state(s).activeBasketId;
      const basket = basketId ? app.store.getBasket(basketId) : null;
      if (!basket) throw new HttpError(409, "no_basket", "The strategy has no active basket");
      const chainOf = new Map<string, ChainKey>();
      const items = (proposed?.items ?? basket.items).map((i) => {
        const chain = itemChain(i, basket);
        const read = (address: string) => {
          if (address === CASH) return CASH;
          if (proposed && !(app.chains.enabled(chain) && app.chains.get(chain).isValidAddress(address)))
            throw new HttpError(400, "bad_token", `Invalid token address: ${address}`);
          const token = normalizeAsset(chain, address);
          chainOf.set(token, chain);
          return token;
        };
        return { token: read(i.token), weightBps: i.weightBps, ...(i.alternatives?.length ? { alternatives: i.alternatives.map(read) } : {}) };
      });
      const symbolOf = (token: string) =>
        [chainOf.get(token), s.chain, ...strategyChains(app.store, s)].flatMap((c) => (c && app.store.getToken(c, token)?.symbol) || [])[0] ?? null;
      const holdings = holdingsInScope(
        foldAlternatives(await app.scheduler.holdingsUsd(s), items),
        s.allocation,
        items.map((i) => i.token),
      );
      const pot = await nextBatch(app, s);
      const oneChain = [...chainOf.values()].every((c) => c === s.chain);
      const { input, legs } = await app.scheduler.splitAhead(s, items, holdings, pot, oneChain);
      const split = nextSplit(input, legs);
      return {
        basketId: basket.id,
        catchUpBps: s.catchUpBps,
        batchUsd: input.batchUsd,
        heldUsd: split.heldUsd,
        rows: split.rows.map((row) => ({ ...row, symbol: row.token === CASH ? null : symbolOf(row.token) })),
        batchesToTarget: split.batchesToTarget,
      };
    },
  );
}
