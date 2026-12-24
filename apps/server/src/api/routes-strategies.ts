import { randomUUID } from "node:crypto";
import {
  addressFamily,
  Analytics,
  AnalyticsQuery,
  Basket,
  BasketChange,
  basketDiffIsEmpty,
  CASH,
  BasketInput,
  basketChains,
  BatchPreview,
  BuyFee,
  BuyFeeQuery,
  CHAINS,
  ChainKey,
  DEFAULT_EXECUTION_MODE,
  DepositSplit,
  destinationOn,
  diffBasket,
  basketHold,
  sameShare,
  FundingSource,
  GasStatus,
  itemChain,
  laneCoinAddress,
  lanePaths,
  LANE_RUNNABLE,
  laneRoutes,
  NATIVE,
  needsPremiumLimit,
  normalizeAsset,
  planOwed,
  smallestTransferUsd,
  SplitPreview,
  SplitPreviewRequest,
  Strategy,
  StrategyFund,
  StrategyFundResult,
  StrategyCreate,
  StrategyInput,
  StableCoin,
  toFloat,
  type PortfolioMode,
  type PriceBasis,
  rollup,
  type TopUp,
  type BasketDiff,
  type BasketItem,
  type LaneOwed,
  type StrategyPlanState,
  type BatchLanePreview,
  type StrategyState,
  waitRecord,
} from "@diversify/shared";
import { boughtSince, portfolioMode, strategyModes } from "../engine/portfolio.ts";
import { isAddress } from "viem";
import { isValidSolanaAddress } from "../chains/solana/keys.ts";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { DirectUnsupportedError, type FeeLevel } from "../chains/types.ts";
import { errorMessage } from "../chains/registry.ts";
import { NOT_CONVERSION, type StrategyRow, type WalletRow } from "../db/store.ts";
import { assertNotLookalike, HttpError, isOwner, requireAdmin, requireOwner, type ZodApi } from "./request.ts";
import { assertInAddressBook } from "./routes-book.ts";
import { assertStillFree, auditKeyFunding, fundingSources, keyBuyer, keyBuyUsd, walletTurn } from "./funding.ts";
import { placementToken } from "../engine/placement.ts";
import { movesOfDeposit } from "../engine/move-view.ts";
import { creationByKey, keyTransaction, walletsFor } from "./key-reach.ts";
import { countKeyFunding, KeyBuyLimitError } from "../engine/key-buys.ts";
import { checkBuys } from "./buy-preview.ts";
import { batchCosts } from "../engine/costs.ts";
import { takeFromScanGap } from "../engine/scan-gaps.ts";
import { foldAlternatives, holdingsInScope, nextSplit } from "../engine/allocator.ts";
import { holdsSmallLegs } from "../engine/execution-mode.ts";
import { returnRemovedLegs } from "../engine/basket-edit.ts";
import { basketKeepsCash, basketTokens, type OverAllocation, overAllocations, takesDeposit, topUpFor, usedByHandSince } from "../engine/planner.ts";
import { depositParts } from "../engine/deposit-split.ts";
import { moneyTrail } from "../engine/money-trail.ts";
import type { BatchPlan, RunForce } from "../engine/scheduler.ts";
import { addressBook, inAddressBook } from "../engine/address-book.ts";
import { expectPickUp, pickUpMissed, switchOn } from "../engine/switch-on.ts";
import { openLeases } from "../db/lease-store.ts";
import { ensureLaneWallets } from "../engine/lane-wallets.ts";
import { type LeaseFacts, leaseFacts, takeWallet } from "../engine/wallet-pool.ts";
import { toHttp } from "./routes-keys.ts";
import {
  isRemoteLane,
  laneView,
  laneViews,
  nextRunOf,
  releaseStrandedReservations,
  movesOffOnNewChain,
  switchLaneTransfers,
  strategyChains,
} from "../engine/lanes.ts";
import { groupWaits, type WaitNote } from "../engine/lane-waits.ts";
import { isClosed, lifecycleOf } from "../engine/lifecycle.ts";
import { registerLifecycleRoutes } from "./routes-lifecycle.ts";
import { planState, registerReplanRoutes, replanAfterChange } from "./routes-replan.ts";
import { registerPricingRoutes, releaseStaleHolds } from "./routes-pricing.ts";
import { configFingerprint, configVersion } from "../engine/replan.ts";
import { accountSetupTransactions, chooseDelivery, sameAddress, sameDestination } from "../engine/delivery.ts";
import { buildDirectRoute } from "../engine/direct-route.ts";
import { buyFee } from "../engine/fees.ts";

/** How long the gas status waits for each fee estimate before reporting it unknown. */
const GAS_FEE_WAIT_MS = 8_000;

/** Who forces a run decides whether it may buy stock legs outside the US session: only the owner's own session may. */
const forcedBy = (req: FastifyRequest): RunForce => (isOwner(req) ? "owner" : "agent");

/** Stands for any token a strategy pays with, where only "not the native coin" matters. */
const ANY_TOKEN = "token";

const Ok = z.object({ ok: z.literal(true) });
const IdParam = z.object({ id: z.string() });
type BatchPreviewDelivery = NonNullable<z.infer<typeof BatchPreview>["delivery"]>;

/** Baskets (what to buy), strategies (when and how), gas health and portfolio analytics. */
export function registerStrategyRoutes(r: ZodApi, app: App): void {
  const strategyOr404 = (id: string): StrategyRow => {
    const s = app.store.getStrategy(id);
    if (!s) throw new HttpError(404, "not_found", "Strategy not found");
    return s;
  };

  // ---------------- baskets ----------------

  /** `before`: the basket as saved, whose tokens stay whatever their listing: this check is about what is added. */
  const validateBasket = async (input: BasketInput, before: Pick<Basket, "chain" | "items"> | null = null): Promise<BasketInput> => {
    if (!app.chains.enabled(input.chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[input.chain].name} is disabled on this server`);
    const had = new Set((before?.items ?? []).flatMap((i) => [i.token, ...(i.alternatives ?? [])].map((t) => `${i.chain ?? before!.chain}:${t}`)));
    const paired = new Set((before?.items ?? []).flatMap((i) => (i.alternatives ?? []).map((a) => `${i.chain ?? before!.chain}:${i.token}>${a}`)));
    const items = [];
    const listed = new Set<string>();
    for (const item of input.items) {
      if (item.token === CASH) {
        items.push(item);
        continue;
      }
      // An item names its chain only when it is not the basket's own, so a basket on one chain is stored as it always was.
      const chain = item.chain ?? input.chain;
      if (!app.chains.enabled(chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server`);
      const d = app.chains.get(chain);
      if (item.token === NATIVE || !d.isValidAddress(item.token)) throw new HttpError(400, "bad_token", `Invalid token address: ${item.token}`);
      const token = normalizeAsset(chain, item.token);
      await app.catalog.ensure(chain, token).catch((err) => {
        throw new HttpError(400, "bad_token", `Can't read token ${item.token}: ${(err as Error).message}`);
      });
      // Logical baskets: the owner's own list of other tokens for the same thing, each a real token of the item's chain.
      const alternatives: string[] = [];
      for (const alt of item.alternatives ?? []) {
        if (alt === NATIVE || alt === CASH || !d.isValidAddress(alt)) throw new HttpError(400, "bad_token", `Invalid alternative token address: ${alt}`);
        const normal = normalizeAsset(chain, alt);
        await app.catalog.ensure(chain, normal).catch((err) => {
          throw new HttpError(400, "bad_token", `Can't read token ${alt}: ${(err as Error).message}`);
        });
        alternatives.push(normal);
      }
      // The same token twice, one naming the basket's chain and one not, is only seen once the chain is filled in.
      for (const t of [token, ...alternatives]) {
        if (listed.has(`${chain}:${t}`)) throw new HttpError(400, "bad_token", `A token can be listed once, as an item or as one alternative: ${t}`);
        listed.add(`${chain}:${t}`);
        const row = app.store.getToken(chain, t)!;
        const saved = had.has(`${chain}:${t}`);
        const hold = basketHold(row);
        if (hold && (!saved || hold.code === "lookalike"))
          throw new HttpError(
            400,
            hold.code,
            saved ? `${row.symbol} (${t}) can't stay in a basket: ${hold.reason}` : `${row.symbol} (${t}) can't be added to a basket: ${hold.reason}`,
            saved ? "Remove it from the basket, then save." : undefined,
          );
      }
      const own = app.store.getToken(chain, token)!;
      for (const a of alternatives) {
        const alt = app.store.getToken(chain, a)!;
        if ((own.stock || alt.stock) && !sameShare(own, alt) && !paired.has(`${chain}:${token}>${a}`))
          throw new HttpError(400, "other_share", `${alt.symbol} can't be an alternative of ${own.symbol}: it is not a token of the same share`);
      }
      items.push({ token, weightBps: item.weightBps, ...(chain !== input.chain ? { chain } : {}), ...(alternatives.length ? { alternatives } : {}) });
    }
    return { ...input, items };
  };

  /** Tokens of a saved basket that no trusted source confirms (placement rule 1): the owner may hold them, and is told. */
  const unverifiedIn = (b: Basket) =>
    b.items
      .flatMap((i) => (i.token === CASH ? [] : [i.token, ...(i.alternatives ?? [])].map((token) => ({ chain: i.chain ?? b.chain, token }))))
      .flatMap((ref) => {
        const t = CHAINS[ref.chain].testnet ? null : app.store.getToken(ref.chain, ref.token);
        return t && !placementToken(t).verified ? [{ ...ref, symbol: t.symbol }] : [];
      });
  /** The saved basket as answered, its unverified tokens named; the ones just added are also written down as a warning. */
  const savedAnswer = (b: Basket, before: Pick<Basket, "chain" | "items"> | null): Basket => {
    const unverified = unverifiedIn(b);
    const had = new Set((before?.items ?? []).flatMap((i) => [i.token, ...(i.alternatives ?? [])].map((t) => `${i.chain ?? before!.chain}:${t}`)));
    const added = unverified.filter((u) => !had.has(`${u.chain}:${u.token}`));
    if (added.length > 0)
      app.bus.log(
        "warn",
        "baskets",
        `Basket '${b.name}' has tokens whose address is not verified: ${added.map((u) => `${u.symbol} on ${CHAINS[u.chain].name}`).join(", ")}`,
        { basketId: b.id, tokens: added },
      );
    return { ...b, ...(unverified.length ? { unverified } : {}) };
  };

  /**
   * Gives a strategy with a basket on several chains its wallets, one per chain (engine/lane-wallets.ts). Throws an HttpError;
   * call it inside the transaction that saves what made the strategy multi-chain, so a refusal leaves nothing half done.
   */
  const ensureLanes = (s: StrategyRow, facts: LeaseFacts): void => {
    const lanes = app.store.lanesOf(s).length;
    if (strategyChains(app.store, s).length <= 1 && lanes === 0) return;
    try {
      ensureLaneWallets(app, s, facts);
    } catch (err) {
      throw toHttp(err);
    }
  };

  const namesOf = (strategies: StrategyRow[]) => strategies.map(({ id, name }) => ({ id, name }));

  const logMovesOff = (req: FastifyRequest, s: StrategyRow): void =>
    app.bus.log(
      "warn",
      "strategy.lane_transfers",
      `'${s.name}' now buys on several chains: its moves between chains were turned off; the owner can turn them on`,
      {
        by: req.principal?.address ?? "local",
        ip: req.ip,
        strategyId: s.id,
        before: true,
        after: false,
        reason: "second_chain",
      },
    );

  /**
   * A strategy that forwards delivers lane by lane: each lane sends what it buys on its own chain to its chain family's address
   * (docs/CHAIN_LANES.md). So every family its baskets buy on needs an address, valid for that family and in the address book on each
   * of its chains. An address kept for a family it doesn't buy on yet (so that a token of that family can be added to the basket) is
   * checked as far as it can be: valid, and in the book on a chain this server runs. The strategy's own family is `address`, never
   * listed in `family`, and its own chain keeps the checks of validateStrategy. Throws an HttpError 400.
   */
  const assertDeliveryFamilies = (s: Pick<StrategyRow, "chain" | "allocation" | "destination">): void => {
    const d = s.destination;
    if (d.mode !== "forward") return;
    const chains = strategyChains(app.store, s);
    const home = addressFamily(s.chain);
    if (home && d.family?.[home] !== undefined)
      throw new HttpError(400, "bad_destination", "The strategy's own address is `address`: `family` lists the other chain families only");
    for (const family of ["evm", "solana"] as const) {
      const address = d.family?.[family];
      if (address === undefined || chains.some((c) => addressFamily(c) === family)) continue;
      const running = (Object.keys(CHAINS) as ChainKey[]).filter((c) => addressFamily(c) === family && app.chains.enabled(c));
      const name = family === "solana" ? "Solana" : "an EVM chain";
      if (running.length === 0) throw new HttpError(400, "chain_disabled", `This server runs no chain for the ${name} address`);
      if (!running.some((c) => app.chains.get(c).isValidAddress(address)))
        throw new HttpError(400, "bad_destination", `Invalid destination address for ${name}`);
      if (!running.some((c) => inAddressBook(app.store, c, address))) assertInAddressBook(app.store, running[0]!, address);
    }
    for (const chain of chains) {
      if (chain === s.chain) continue;
      const address = destinationOn(d, s.chain, chain);
      if (!address) {
        const names = chains.filter((c) => addressFamily(c) === addressFamily(chain)).map((c) => CHAINS[c].name);
        throw new HttpError(
          400,
          "bad_destination",
          `A strategy that forwards what it buys needs an address for every chain family its basket buys on: add one for ${names.join(" and ")}`,
          "Add the address in the destination settings, or set the destination to hold.",
          { missingAddressOn: chain },
        );
      }
      // A lane can outlive its chain being turned off here: its address is checked all the same, without the chain's driver, so
      // turning the chain back on can't leave its buys waiting on an address the executor refuses.
      const valid = app.chains.enabled(chain)
        ? app.chains.get(chain).isValidAddress(address)
        : addressFamily(chain) === "solana"
          ? isValidSolanaAddress(address)
          : isAddress(address);
      if (!valid) throw new HttpError(400, "bad_destination", `Invalid destination address for ${CHAINS[chain].name}`);
      assertInAddressBook(app.store, chain, address);
    }
  };

  r.get("/api/baskets", { schema: { response: { 200: z.array(Basket) } } }, async () => app.store.listBaskets());

  r.post("/api/baskets", { schema: { body: BasketInput, response: { 200: Basket } } }, async (req) => {
    requireAdmin(req);
    const b = app.store.saveBasket(null, await validateBasket(req.body));
    app.bus.log("info", "baskets", `Basket '${b.name}' created (${b.items.length} tokens)`);
    return savedAnswer(b, null);
  });

  r.put("/api/baskets/:id", { schema: { params: IdParam, body: BasketInput, response: { 200: Basket } } }, async (req) => {
    requireAdmin(req);
    const editable = (): Basket => {
      const b = app.store.getBasket(req.params.id);
      if (!b) throw new HttpError(404, "not_found", "Basket not found");
      if (b.chain !== req.body.chain && usedBy(b.id).length)
        throw new HttpError(409, "in_use", "Strategies use this basket; its network can't change", null, { strategies: namesOf(usedBy(b.id)) });
      return b;
    };
    const seen = editable();
    const checked = await validateBasket(req.body, seen);
    const added = basketChains(checked).filter((c) => !basketChains(seen).includes(c));
    const facts = await leaseFacts(app, added, walletsFor(app, req));
    // Read again: it may have been edited, deleted or taken into use while the network answered. Nothing waits from here to the commit.
    const existing = editable();
    // The version each strategy's plans were made with, written down before the edit (replan.ts counts the change).
    for (const s of usedBy(existing.id)) configVersion(app.store, s);
    // A new chain in a basket in use gives each strategy that uses it a wallet there, or the edit is refused as a whole.
    const { saved, movesOff } = keyTransaction(app, req, () => {
      const chainsBefore = new Map(usedBy(req.params.id).map((s) => [s.id, strategyChains(app.store, s)]));
      const promised = new Map(usedBy(req.params.id).map((s) => [s.id, promisedBy(s)]));
      const movesOff: StrategyRow[] = [];
      const b = app.store.saveBasket(req.params.id, checked);
      for (const s of usedBy(b.id)) {
        // A closed strategy buys nothing more: no wallet is made for it (a locked vault would refuse the edit for a strategy that is gone),
        // and what it owes its lanes goes with its pot.
        if (isClosed(s)) continue;
        // A forwarding strategy whose basket gains a chain family needs that family's address first: nothing bought is left without one.
        try {
          assertDeliveryFamilies(s);
          ensureLanes(s, facts);
          // A strategy takes no token of its own basket: one that left the basket is a coin it takes from now on.
          assertNotOverAllocated(s, promised.get(s.id));
        } catch (err) {
          // The basket is being saved, so the refusal says which strategy it comes from.
          if (err instanceof HttpError) err.about = { ...err.about, strategies: namesOf([s]) };
          throw err;
        }
        if (movesOffOnNewChain(app.store, s.id, chainsBefore.get(s.id) ?? [])) movesOff.push(s);
        // A chain the basket no longer touches no longer waits for the money owed to it.
        else releaseStrandedReservations(app.store, s);
      }
      return { saved: b, movesOff };
    });
    for (const s of movesOff) logMovesOff(req, s);
    const diff = diffBasket(saved.chain, existing.items, saved.items);
    // A change of an item's alternatives changes what plans are made of, though no token or weight of the basket moved.
    const alternativesChanged = alternativesOf(existing.items) !== alternativesOf(saved.items);
    if (!basketDiffIsEmpty(diff) || alternativesChanged) {
      // The strategies keep what they bought (statistics come from their trades). Buys not signed yet for a token that left are
      // undone first (with that reason); then every other plan made with the old tokens or weights is retired too, and the next
      // batch splits the pot by the basket as it is now.
      const users = usedBy(saved.id);
      const returned = users.reduce((n, s) => n + returnRemovedLegs(app.store, app.bus, s).length, 0);
      for (const s of users) replanAfterChange(app, s, `basket '${saved.name}' changed`);
      app.bus.log(
        "info",
        "baskets",
        `Basket '${saved.name}' changed: ${[describeDiff(saved.chain, diff), alternativesChanged ? "alternatives changed" : ""].filter(Boolean).join("; ")}${returned ? `; ${returned} unsigned buy${returned > 1 ? "s" : ""} returned to the pot` : ""}`,
        {
          basketId: saved.id,
          strategyIds: users.map((s) => s.id),
          added: diff.added,
          removed: diff.removed,
          reweighted: diff.reweighted,
          returnedBuys: returned,
        },
      );
      if (returned) void app.scheduler.tick();
    }
    return { ...savedAnswer(saved, existing), ...(movesOff.length ? { movesTurnedOff: movesOff.map((s) => ({ strategyId: s.id, name: s.name })) } : {}) };
  });

  /** The alternatives of every item, as one comparable string. */
  const alternativesOf = (items: BasketItem[]): string =>
    JSON.stringify(
      items
        .map((i) => [i.token.toLowerCase(), (i.alternatives ?? []).map((a) => a.toLowerCase())] as const)
        // The order of the items is the owner's layout; the order of one item's alternatives is its priority and counts.
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );

  /** "removed AAA, BBB; added CCC; AAA 20% → 30%" for the log. */
  const describeDiff = (chain: ChainKey, diff: BasketDiff): string => {
    const name = (token: string) => (token === CASH ? "stablecoins" : (app.store.getToken(chain, token)?.symbol ?? `${token.slice(0, 6)}…`));
    const pct = (bps: number) => `${bps / 100}%`;
    return [
      diff.removed.length ? `removed ${diff.removed.map((i) => name(i.token)).join(", ")}` : "",
      diff.added.length ? `added ${diff.added.map((i) => `${name(i.token)} ${pct(i.weightBps)}`).join(", ")}` : "",
      diff.reweighted.length ? `weights ${diff.reweighted.map((i) => `${name(i.token)} ${pct(i.fromBps)} → ${pct(i.toBps)}`).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("; ");
  };

  r.delete("/api/baskets/:id", { schema: { params: IdParam, response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    const users = usedBy(req.params.id);
    if (users.length) throw new HttpError(409, "in_use", `Used by: ${users.map((s) => s.name).join(", ")}`);
    app.store.deleteBasket(req.params.id);
    return { ok: true as const };
  });

  const usedBy = (basketId: string) =>
    app.store.listStrategies().filter((s) => (s.allocation.mode === "basket" ? s.allocation.basketId === basketId : s.allocation.basketIds.includes(basketId)));

  // ---------------- strategies ----------------

  /** The baskets an allocation can buy from, sorted so two allocations over the same baskets compare equal. */
  const basketIdsOf = (a: StrategyInput["allocation"]): string[] => [...(a.mode === "basket" ? [a.basketId] : a.basketIds)].sort();

  /** The chain a strategy runs on: its wallet's, or, before it is given one, its basket's. */
  const chainFor = (input: Omit<StrategyInput, "walletId"> & { walletId?: string }): ChainKey => {
    if (input.walletId === undefined) {
      const id = input.allocation.mode === "basket" ? input.allocation.basketId : input.allocation.basketIds[0]!;
      const b = app.store.getBasket(id);
      if (!b) throw new HttpError(400, "bad_basket", `Basket ${id} not found`);
      return b.chain;
    }
    const w = app.store.getWallet(input.walletId);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found");
    return w.chain;
  };

  const assertWallet = (walletId: string, existing?: StrategyRow): void => {
    const w = app.store.getWallet(walletId)!;
    if (w.role !== "deposit") throw new HttpError(400, "bad_wallet", "Strategies run on deposit wallets");
    // A wallet that is a lane of another strategy is that strategy's: a second one on it would be credited the same deposit. One that
    // shared it before the other got lanes keeps it and stays editable: together they can't take more than all (assertNotOverAllocated).
    const laneOwner = openLeases(app.store.db, w.id)
      .map((l) => app.store.getStrategy(l.strategyId)!)
      .find((x) => existing?.walletId !== walletId && x.id !== existing?.id && app.store.lanesOf(x).some((l) => l.walletId === w.id));
    if (laneOwner)
      throw new HttpError(
        409,
        "lane_wallet_taken",
        `This wallet is a chain of the strategy '${laneOwner.name}', which has a basket on several chains: its deposits there belong to it`,
        "Use another wallet for this strategy.",
      );
  };

  const validateStrategy = (input: Omit<StrategyInput, "walletId"> & { walletId?: string }, existing?: StrategyRow): ChainKey => {
    const chain = chainFor(input);
    if (input.walletId !== undefined) assertWallet(input.walletId, existing);
    const d = app.chains.get(chain);
    const basketIds = input.allocation.mode === "basket" ? [input.allocation.basketId] : input.allocation.basketIds;
    for (const id of basketIds) {
      const b = app.store.getBasket(id);
      if (!b) throw new HttpError(400, "bad_basket", `Basket ${id} not found`);
      if (b.chain !== chain)
        throw new HttpError(
          400,
          "bad_basket",
          input.walletId === undefined
            ? `Basket '${b.name}' is on ${CHAINS[b.chain].name}, the first one on ${CHAINS[chain].name}`
            : `Basket '${b.name}' is on ${CHAINS[b.chain].name}, the wallet on ${CHAINS[chain].name}`,
        );
      // A strategy that already buys the basket can still be edited, paused above all.
      if (!existing || !basketIdsOf(existing.allocation).includes(id))
        for (const i of b.items) for (const t of [i.token, ...(i.alternatives ?? [])]) assertNotLookalike(itemChain(i, b), t);
    }
    for (const t of input.triggerAssets)
      if (t !== "*" && t !== NATIVE && !d.isValidAddress(t)) throw new HttpError(400, "bad_trigger", `Invalid trigger asset: ${t}`);
    if (input.destination.mode === "forward" && !d.isValidAddress(input.destination.address))
      throw new HttpError(400, "bad_destination", "Invalid destination address");
    if (input.destination.mode === "forward") assertInAddressBook(app.store, chain, input.destination.address);
    assertDeliveryFamilies({ chain, allocation: input.allocation, destination: input.destination });
    if (input.dex !== "auto" && !CHAINS[chain].dexes.includes(input.dex))
      throw new HttpError(400, "bad_dex", `${input.dex} is not available on ${CHAINS[chain].name}`);
    if (input.feePolicy === "hybrid" && input.maxLegFeePct === null)
      throw new HttpError(
        400,
        "bad_fee_policy",
        "A hybrid fee policy needs the most one buy's fee may be of it (maxLegFeePct)",
        "Set maxLegFeePct, or use portfolio.",
      );
    if (input.feePolicy !== "individual" && input.maxLegFeePct !== null && input.maxLegFeePct < input.maxFeePct)
      throw new HttpError(
        400,
        "bad_fee_policy",
        "maxLegFeePct is below maxFeePct: no buy could use the shared budget",
        "Set maxLegFeePct at or above maxFeePct.",
      );
    if (input.minTradeUsd !== null && input.maxTradeUsd !== null && input.minTradeUsd > input.maxTradeUsd)
      throw new HttpError(400, "bad_limits", "Min trade is above max trade");
    // A policy that lets stocks be bought outside the regular session rests on a price to check them against: no premium limit, no policy.
    // A strategy saved before policies existed keeps saving as it is (an edit of its name must not fail on it): the check applies to new
    // strategies and to an edit that changes the policy or the premium limit.
    // The policy named (a new strategy gets the owner's default filled in before it is checked). The older two-field form alone
    // (tradingHours, closedMarket) is read as it always was.
    const policy = input.pricingPolicy;
    const pricingUnchanged =
      existing !== undefined && existing.pricingPolicy === policy && existing.stockRules.maxPremiumPct === input.stockRules.maxPremiumPct;
    if (!pricingUnchanged && policy && needsPremiumLimit(policy) && input.stockRules.maxPremiumPct === null)
      throw new HttpError(
        400,
        "bad_stock_rules",
        `The pricing policy ${policy} needs a premium limit (stockRules.maxPremiumPct): without one there is no share price to check a buy against`,
        "Set stockRules.maxPremiumPct (default 2), or use STRICT_MARKET_HOURS.",
      );
    return chain;
  };
  const describeDestination = (d: StrategyInput["destination"]): string =>
    d.mode === "hold" ? "stays on the wallet" : [`${d.address} (${d.delivery})`, ...Object.values(d.family ?? {})].join(", ");
  /**
   * Where bought tokens go, and how, is the owner's decision: an agent's API key may configure a strategy but never point it at
   * another address or change its delivery policy, not even by editing an enabled strategy. A new strategy starts on "hold".
   */
  const assertDestinationAllowed = (req: FastifyRequest, chain: ChainKey, before: StrategyInput["destination"], after: StrategyInput["destination"]): void => {
    if (isOwner(req)) return;
    if (!sameDestination(chain, before, after))
      throw new HttpError(
        403,
        "owner_required",
        "Owner session required: only the owner can change a strategy's destination address or delivery policy. An API key can't, whatever its scope.",
      );
  };
  const normalize = (chain: ChainKey, s: StrategyInput): StrategyInput => ({
    ...s,
    triggerAssets: s.triggerAssets.map((t) => (t === "*" ? t : normalizeAsset(chain, t))),
  });

  /**
   * Enabled strategies on one wallet may not take more than 100% of the same asset together. `before` is what was already promised:
   * strategies saved before this rule keep running, and an edit that doesn't take more than they did is still saved.
   */
  const assertNotOverAllocated = (s: StrategyRow, before: Promised = { over: [], basket: [] }): void => {
    if (!s.enabled) return;
    const worse = overAllocations(app.store, s, before.basket).find(
      (o) => !before.over.some((b) => b.walletId === o.walletId && b.asset === o.asset && b.percentBps >= o.percentBps),
    );
    if (worse) throw overAllocated(worse);
  };
  /** What a strategy takes too much of before an edit, and its basket then: a token that leaves it is a coin the strategy takes from now on. */
  type Promised = { over: OverAllocation[]; basket: string[] };
  const promisedBy = (s: StrategyRow): Promised => {
    const basket = [...basketTokens(app.store, s)];
    return { over: s.enabled ? overAllocations(app.store, s, basket) : [], basket };
  };
  const overAllocated = (o: OverAllocation) =>
    new HttpError(
      409,
      "over_allocated",
      `Together with ${o.others.map((x) => x.name).join(", ")} this strategy would take ${o.percentBps / 100}% of the same deposits on this wallet`,
      "Lower the shares to 100% together, or turn one of the strategies off.",
    );

  /** The wallet the pool gives a new strategy (engine/wallet-pool.ts), called in the transaction that creates it. */
  const freeWallet = (chain: ChainKey, allocation: StrategyInput["allocation"], facts: LeaseFacts): string => {
    try {
      return takeWallet(
        app,
        chain,
        strategyChains(app.store, { chain, allocation }).filter((c) => c !== chain),
        facts,
      ).id;
    } catch (err) {
      throw toHttp(err);
    }
  };

  const chainOf = (walletId: string, s: StrategyRow): ChainKey => app.store.getWallet(walletId)?.chain ?? s.chain;

  const view = async (s: StrategyRow): Promise<Strategy> => {
    const laneRows = app.store.lanesOf(s);
    // Each credit is on a wallet of a chain: a strategy with lanes has a pot on each, and an asset is priced on its own chain.
    const chainOf = (walletId: string): ChainKey => app.store.getWallet(walletId)?.chain ?? s.chain;
    const byAsset = new Map<string, { chain: ChainKey; asset: string; amount: bigint }>();
    for (const c of app.store.openCredits(s.id)) {
      const chain = chainOf(c.walletId);
      const k = `${chain}:${c.asset}`;
      const cur = byAsset.get(k) ?? { chain, asset: c.asset, amount: 0n };
      byAsset.set(k, { ...cur, amount: cur.amount + BigInt(c.amount) });
    }
    const pot: StrategyState["pot"] = [];
    let potUsd: number | null = 0;
    for (const { chain, asset: assetId, amount } of byAsset.values()) {
      const usd = await app.prices.valueUsd(chain, assetId, amount).catch(() => null);
      potUsd = usd === null || potUsd === null ? null : potUsd + usd;
      const meta = assetId === NATIVE ? { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals } : app.store.getToken(chain, assetId);
      pot.push({
        asset: assetId,
        symbol: meta?.symbol ?? null,
        decimals: meta?.decimals ?? null,
        amount: amount.toString(),
        usdValue: usd,
        ...(laneRows.length ? { chain } : {}),
      });
    }
    const lanes = laneRows.map((l) => ({ chain: l.chain, walletId: l.walletId, address: app.store.getWallet(l.walletId)?.address ?? "" }));
    const laneState = laneRows.length
      ? await laneStates(
          s,
          laneRows.map((l) => l.chain),
        )
      : [];
    const ownWait = laneRows.length || !pot.length ? null : app.scheduler.potWait(s);
    const over = new Map<string, number>();
    if (s.enabled) for (const o of overAllocations(app.store, s)) over.set(o.walletId, Math.max(over.get(o.walletId) ?? 0, o.percentBps));
    return {
      ...s,
      lanes,
      overAllocated: [...over].map(([walletId, percentBps]) => ({ walletId, percentBps })),
      lifecycle: lifecycleOf(app.store, s),
      state: { ...app.scheduler.state(s), pot, potUsd: pot.length ? potUsd : 0, lanes: laneState, topUp: topUpOf(s, s.chain, s.walletId, ownWait) },
    };
  };

  /** The deposit that ends a pot's wait for its size, in the coin the pot holds most of (one it takes, when it holds none). */
  const topUpOf = (s: StrategyRow, chain: ChainKey, walletId: string, note: WaitNote | null): TopUp | null => {
    if (!note || note.oneToken || (note.wait.code !== "size" && note.wait.code !== "pot")) return null;
    const { haveUsd, needUsd } = note.wait;
    if (haveUsd === null || needUsd === null) return null;
    const held = (coin: StableCoin): number =>
      app.store
        .openCredits(s.id)
        .filter((c) => c.walletId === walletId && c.reservedForLane === null && !c.simulated && c.asset === laneCoinAddress(chain, coin))
        .reduce((sum, c) => sum + Number(c.amount), 0);
    const coins = [...StableCoin.options].filter((c) => laneCoinAddress(chain, c)).sort((a, b) => held(b) - held(a));
    for (const coin of coins) {
      const topUp = topUpFor(app.store, s, chain, coin, { haveUsd, needUsd });
      if (topUp) return topUp;
    }
    return null;
  };

  /**
   * Per lane: what the lane can spend (its wallet's credits not owed elsewhere, priced on its chain) and what is owed to it from
   * deposits that landed on another chain, each with the amount it would take to move at the owner's limit (the cheapest known
   * route; no route runs yet, so it only says what it would take).
   */
  const laneStates = async (s: StrategyRow, chains: ChainKey[]): Promise<StrategyState["lanes"]> => {
    const settings = app.store.getSettings();
    const routes = laneRoutes((chain) => app.chains.enabled(chain), LANE_RUNNABLE);
    const credits = app.store.openCredits(s.id);
    const moving = app.store.inTransitCredits(s.id);
    // Set aside by a proposal that waits for the owner (ADR 0005): still owed, not moving.
    const proposed = app.store.inTransitCredits(s.id, ["PLANNED"]);
    const waits = await groupWaits(app, s, Date.now());
    const out: StrategyState["lanes"] = [];
    // A sum of credits priced each on its own chain: null when any of them has no price.
    const sum = async (list: { walletId: string; asset: string; amount: string }[]): Promise<number | null> => {
      let total: number | null = 0;
      for (const c of list) {
        const v = await app.prices.valueUsd(chainOf(c.walletId, s), c.asset, BigInt(c.amount)).catch(() => null);
        total = v === null || total === null ? null : total + v;
      }
      return total;
    };
    for (const chain of chains) {
      const lane = app.store.lanesOf(s).find((l) => l.chain === chain);
      const usd = await sum(credits.filter((c) => c.walletId === lane?.walletId && c.reservedForLane === null));
      const cashUsd = await sum(credits.filter((c) => c.walletId === lane?.walletId && c.reservedForLane === CASH));
      const inTransitUsd = await sum(moving.filter((c) => c.toChain === chain));
      // Owed to this lane: credits on other lanes' wallets reserved for it, per source chain and coin.
      const owed = new Map<string, LaneOwed>();
      for (const c of credits) {
        if (c.reservedForLane !== chain) continue;
        const from = chainOf(c.walletId, s);
        const coin = (["USDT", "USDC"] as const).find((k) => laneCoinAddress(from, k) === c.asset);
        const v = await app.prices.valueUsd(from, c.asset, BigInt(c.amount)).catch(() => null);
        if (!coin || v === null) continue;
        const k = `${from}:${coin}`;
        owed.set(k, { from: { chain: from, coin }, toChain: chain, usd: (owed.get(k)?.usd ?? 0) + v });
      }
      const maxFeePct = settings.crossChain.maxBridgeFeePct;
      const plan = planOwed([...owed.values()], routes, maxFeePct, undefined, false);
      const view = lane ? laneView(s, lane) : null;
      // Why each row waits is the funder's own answer (engine/lane-waits.ts); real money's where test money is owed the same way.
      const noteOf = (from: LaneOwed["from"]): WaitNote | null => {
        const asset = laneCoinAddress(from.chain, from.coin);
        const of = waits.filter((x) => x.group.toChain === chain && x.group.asset === asset && chainOf(x.group.walletId, s) === from.chain);
        return (of.find((x) => !x.group.simulated) ?? of[0])?.note ?? null;
      };
      const rowNote = (from: LaneOwed["from"]) => {
        const note = noteOf(from);
        return note && { reason: note.reason, wait: note.wait };
      };
      const potEmpty = !credits.some((c) => c.walletId === lane?.walletId && c.reservedForLane === null);
      const waiting = await sum(proposed.filter((c) => c.toChain === chain));
      const potNote = view && !potEmpty && s.lifecycle === "active" ? app.scheduler.potWait(view) : null;
      // Owed money that waits for this pot counts in it already, so it leaves less to send. Nothing is asked for while money is on its way.
      const coming = waits.find((x) => x.group.toChain === chain && !x.group.simulated && x.note.wait.code === "pot")?.note ?? null;
      out.push({
        chain,
        topUp: lane && !inTransitUsd ? topUpOf(s, chain, lane.walletId, coming ?? potNote) : null,
        potUsd: usd,
        cashUsd,
        inTransitUsd,
        potWait: !view || potEmpty ? null : s.lifecycle !== "active" ? waitRecord("paused", { haveUsd: usd }) : (potNote?.wait ?? null),
        owed: [
          ...(waiting
            ? (() => {
                const first = proposed.find((c) => c.toChain === chain);
                const from = first ? chainOf(first.walletId, s) : chain;
                const coin = (["USDT", "USDC"] as const).find((k) => first && laneCoinAddress(from, k) === first.asset) ?? "USDC";
                return [
                  {
                    from: { chain: from, coin },
                    toChain: chain,
                    usd: waiting,
                    minTransferUsd: waiting,
                    reason: "Waits for your approval of its first move",
                    wait: waitRecord("approval", { haveUsd: waiting }),
                  },
                ];
              })()
            : []),
          ...plan.waits.map((w) => ({ ...w, ...rowNote(w.from) })),
          ...plan.transfers.map((t) => ({
            from: t.from,
            toChain: chain,
            usd: t.usd,
            // null means no amount ever moves; this does, so the smallest one (never above what is owed: a cent of rounding at the edge).
            minTransferUsd: Math.min(smallestTransferUsd(lanePaths(routes, t.from, chain), maxFeePct) ?? t.usd, t.usd),
            ...(rowNote(t.from) ?? { reason: "No route this engine can run yet; it stays here", wait: waitRecord("noRoute", { haveUsd: t.usd }) }),
          })),
        ],
      });
    }
    return out;
  };

  r.get("/api/strategies", { schema: { response: { 200: z.array(Strategy) } } }, async () => Promise.all(app.store.listStrategies().map(view)));

  r.get("/api/strategies/:id", { schema: { params: IdParam, response: { 200: Strategy } } }, async (req) => view(strategyOr404(req.params.id)));

  /**
   * What became of a deposit, strategy by strategy: the part bought or waiting for the next buy where it landed, the stablecoin share
   * kept there, each other lane's share held for it, moving or arrived, a deposit set aside as dust; and the strategies that were
   * off when it came, which pick it up when turned on.
   */
  r.get("/api/deposits/:id/split", { schema: { params: IdParam, response: { 200: DepositSplit } } }, async (req) => {
    const d = app.store.getDeposit(req.params.id);
    if (!d) throw new HttpError(404, "not_found", "Deposit not found");
    const wallet = app.store.getWallet(d.walletId);
    const credits = app.store.depositCredits(d.id);
    const trail = moneyTrail(app.store, [d.id]);
    const usd = await app.scheduler.depositUsd(d);
    const coin = (["USDT", "USDC"] as const).find((k) => laneCoinAddress(d.chain, k) === d.asset);
    const out: DepositSplit["strategies"] = [];
    for (const s of wallet ? app.store.strategiesOnWallet(wallet.id) : []) {
      const own = credits.filter((c) => c.strategyId === s.id);
      const share = usd === null ? null : Math.round(((usd * s.percentBps) / 10_000) * 100) / 100;
      if (own.length === 0) {
        // Off when it came: crediting on turning it on looks back to the later of its creation and the age limit (creditMissedDeposits).
        // A strategy made after the deposit came was never that deposit's.
        if (s.enabled || isClosed(s) || Date.parse(s.createdAt) > Date.parse(d.detectedAt) || !wallet || !takesDeposit(app.store, s, wallet, d, d)) continue;
        const since = Math.max(Date.parse(s.createdAt), Date.now() - app.store.getSettings().maxDepositAgeSec * 1000);
        const pickup = !d.simulated && Date.parse(d.detectedAt) >= since && !usedByHandSince(app.store, d);
        out.push({ strategyId: s.id, name: s.name, state: "paused", usd: share, parts: [], pickup, minDepositUsd: s.minDepositUsd });
        continue;
      }
      const lanes = app.store.lanesOf(s);
      const lane = lanes.find((l) => l.walletId === d.walletId);
      const here = lane ? laneView(s, lane) : s;
      const states = lanes.length
        ? await laneStates(
            s,
            lanes.map((l) => l.chain),
          )
        : [];
      const amount = own.reduce((n, c) => n + BigInt(c.amount), 0n);
      const owedTo = (chain: ChainKey) => states.find((l) => l.chain === chain)?.owed.find((o) => o.from.chain === d.chain && o.from.coin === coin);
      const parts = depositParts(own, {
        chain: d.chain,
        amount,
        // Of what it was credited: turned on late, it may have got less than its share.
        usd: usd === null ? null : Math.round(((usd * Number(amount)) / Number(d.amount)) * 100) / 100,
        dust: s.minDepositUsd !== null && usd !== null && usd < s.minDepositUsd,
        transfer: trail.transfer,
        returned: (batchId) => trail.batch(batchId, d.asset),
        withdrawn: trail.withdrawn,
        heldReason: (chain) => owedTo(chain)?.reason ?? null,
        heldWait: (chain) => owedTo(chain)?.wait ?? null,
        // A paused strategy buys nothing, so it has no next buy to name (nextRunOf reads only the schedule).
        scheduled: {
          reason: app.scheduler.state(here).waitingReason ?? (lane ? (app.scheduler.potWait(here)?.reason ?? null) : null),
          wait: states.find((l) => l.chain === lane?.chain)?.potWait ?? null,
          nextAt: s.enabled ? (nextRunOf(app.store, here)?.toISOString() ?? null) : null,
        },
      });
      out.push({ strategyId: s.id, name: s.name, state: "credited", usd: share, parts, pickup: false, minDepositUsd: s.minDepositUsd });
    }
    return { depositId: d.id, strategies: out, moves: movesOfDeposit(app.store, d.id) };
  });

  // Whether the client named a pricing policy, itself or in the older stock rules (tradingHours): read from the body as sent,
  // since the schema fills tradingHours in when it is left out.
  const namesPolicy = new WeakSet<object>();
  r.post(
    "/api/strategies",
    {
      schema: { body: StrategyCreate, response: { 200: Strategy } },
      preValidation: async (req) => {
        const raw = req.body as { pricingPolicy?: unknown; stockRules?: { tradingHours?: unknown } } | null;
        if (raw && (raw.pricingPolicy !== undefined || raw.stockRules?.tradingHours !== undefined)) namesPolicy.add(req);
      },
    },
    async (req) => {
      requireAdmin(req);
      // A new strategy starts on the adaptive mode and on the owner's default pricing policy (Settings → Trading; ANY_TIME_DEX until
      // changed) unless it asks for others (older ones keep what they always did). The default is filled in before the checks, so a
      // default that needs a premium limit is refused without one like a named policy is.
      const { laneTransfers, shareWallet, ...given } = req.body;
      if (laneTransfers) requireOwner(req, "creating a strategy with moves between chains on");
      const body = namesPolicy.has(req) ? given : { ...given, pricingPolicy: app.store.getSettings().defaultPricingPolicy };
      const facts = await leaseFacts(app, strategyChains(app.store, { chain: chainFor(body), allocation: body.allocation }), walletsFor(app, req));
      // Nothing waits from here to the commit: the wallet that is free now is still free when it is leased.
      const chain = validateStrategy(body);
      assertDestinationAllowed(req, chain, { mode: "hold" }, body.destination);
      const s = creationByKey(app, req, () => {
        const walletId = body.walletId ?? freeWallet(chain, body.allocation, facts);
        if (shareWallet === false && openLeases(app.store.db, walletId).length > 0)
          throw new HttpError(409, "wallet_in_use", "Another strategy has this wallet now", "Leave the choice to the engine, or share the wallet.");
        const saved = app.store.saveStrategy(
          null,
          chain,
          normalize(chain, { ...body, walletId, executionMode: body.executionMode ?? DEFAULT_EXECUTION_MODE }),
          laneTransfers,
          facts.from.get(chain),
        );
        ensureLanes(saved, facts);
        assertNotOverAllocated(saved);
        return saved;
      });
      app.bus.log(
        "info",
        "strategies",
        `Strategy '${s.name}' created (${s.enabled ? "enabled" : "disabled"}${laneTransfers ? ", moves between chains on" : ""})`,
      );
      return view(s);
    },
  );

  r.put("/api/strategies/:id", { schema: { params: IdParam, body: StrategyInput, response: { 200: Strategy } } }, async (req) => {
    requireAdmin(req);
    const editable = (): StrategyRow => {
      const s = strategyOr404(req.params.id);
      if (isClosed(s)) throw new HttpError(409, "strategy_closed", "This strategy is closed: it can't be changed", "Create a new strategy.");
      return s;
    };
    const seen = editable();
    const leased = [seen.chain, ...app.store.lanesOf(seen).map((l) => l.chain)];
    const wanted = strategyChains(app.store, { chain: chainFor(req.body), allocation: req.body.allocation });
    const added = wanted.filter((c) => req.body.walletId !== seen.walletId || !leased.includes(c));
    const facts = await leaseFacts(app, added, walletsFor(app, req));
    // Read again: it may have been closed or edited while the network answered. Nothing waits from here to the commit.
    const existing = editable();
    // A client that sends the strategy back with only the older stock rules changed (tradingHours, closedMarket) means those: the policy
    // it echoes is the old one, so it is read from the rules. A policy that differs from the saved one is the client's choice and wins.
    const rulesEdited =
      req.body.stockRules.tradingHours !== existing.stockRules.tradingHours || req.body.stockRules.closedMarket !== existing.stockRules.closedMarket;
    const { pricingPolicy: echoed, ...unpolicied } = req.body;
    const body: StrategyInput = rulesEdited && echoed === existing.pricingPolicy ? unpolicied : req.body;
    const chain = validateStrategy(body, existing);
    assertDestinationAllowed(req, chain, existing.destination, body.destination);
    // Where a strategy's buys are paid from decides who sends to a forward destination: moving it to another wallet is the owner's call too.
    if (body.walletId !== existing.walletId && (existing.destination.mode === "forward" || body.destination.mode === "forward")) {
      requireOwner(req, "only the owner can move a strategy that forwards to a destination to another wallet");
    }
    // The pot, the open trades and every number in the statistics belong to the address the strategy runs on.
    if (body.walletId !== existing.walletId && app.store.strategyHasHistory(existing.id)) {
      throw new HttpError(
        409,
        "wallet_locked",
        "This strategy already has deposits or trades on its address, so it can't move to another one. Create a new strategy for that address; this one keeps its history.",
      );
    }
    // An edit that names neither the catch-up speed nor its older form leaves the split as it is.
    const speed = body.catchUpBps === undefined && body.rebalance === undefined ? { catchUpBps: existing.catchUpBps } : {};
    const before = configVersion(app.store, existing).fingerprint;
    // An edit that doesn't name the execution mode or the retry time leaves them as they are.
    const mode = { executionMode: req.body.executionMode ?? existing.executionMode, retryMinutes: req.body.retryMinutes ?? existing.retryMinutes };
    // Its lanes follow the wallet it started on: a strategy with lanes keeps it, like one with history.
    if (body.walletId !== existing.walletId && app.store.lanesOf(existing).length > 0)
      throw new HttpError(
        409,
        "wallet_locked",
        "This strategy has a wallet on each chain of its basket, so it can't move to another address",
        "Create a new strategy for that address.",
      );
    let movesOff = false;
    const s = keyTransaction(app, req, () => {
      editable();
      const chainsBefore = strategyChains(app.store, existing);
      const promised = promisedBy(existing);
      const saved = app.store.saveStrategy(req.params.id, chain, normalize(chain, { ...body, ...speed, ...mode }), undefined, facts.from.get(chain));
      ensureLanes(saved, facts);
      assertNotOverAllocated(saved, promised);
      if (saved.enabled && !existing.enabled) expectPickUp(app.store, saved.id);
      movesOff = movesOffOnNewChain(app.store, saved.id, chainsBefore);
      if (!movesOff) releaseStrandedReservations(app.store, saved);
      return app.store.getStrategy(saved.id)!;
    });
    if (movesOff) logMovesOff(req, s);
    app.bus.log("info", "strategies", `Strategy '${s.name}' updated`);
    const oldDest = describeDestination(existing.destination);
    const newDest = describeDestination(s.destination);
    // Buys planned before the edit keep the recipient and policy they were planned with.
    if (oldDest !== newDest)
      app.bus.log("warn", "strategies", `Strategy '${s.name}' delivery changed: ${oldDest} → ${newDest}`, {
        strategyId: s.id,
        by: req.principal?.kind ?? "unknown",
      });
    const was = basketIdsOf(existing.allocation);
    const now = basketIdsOf(s.allocation);
    if (was.join() !== now.join()) {
      const returned = returnRemovedLegs(app.store, app.bus, s).length;
      const names = (ids: string[]) => ids.map((id) => app.store.getBasket(id)?.name ?? "deleted basket").join(", ");
      app.bus.log(
        "info",
        "strategies",
        `Strategy '${s.name}' now buys ${names(now)} (was ${names(was)})${returned ? `; ${returned} unsigned buy${returned > 1 ? "s" : ""} returned to the pot` : ""}`,
        { strategyId: s.id, from: was, to: now, returnedBuys: returned },
      );
      if (returned) void app.scheduler.tick();
    }
    // A change of what a plan depends on (basket, weights, how many tokens a batch buys, price and session rules, fees, DEX,
    // wallet, destination) retires the plans made before it; a new name or schedule changes nothing (replan.ts).
    if (configFingerprint(app.store, s) !== before) replanAfterChange(app, s, "a change of its configuration");
    // Tokens set aside under the old stock pricing rules are looked at again now, not at the old rules' next check.
    releaseStaleHolds(app, existing, s);
    if (s.enabled && !existing.enabled) await pickUpMissed(app, s.id);
    return { ...(await view(app.store.getStrategy(s.id)!)), ...(movesOff ? { movesTurnedOff: [{ strategyId: s.id, name: s.name }] } : {}) };
  });

  /** Edits of the baskets a strategy buys, newest first: the story behind holdings that differ from today's targets. */
  r.get(
    "/api/strategies/:id/basket-changes",
    {
      schema: {
        params: IdParam,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
        response: { 200: z.array(BasketChange) },
      },
    },
    async (req) => {
      const s = strategyOr404(req.params.id);
      return app.store.basketChanges(basketIdsOf(s.allocation), s.chain, req.query.limit);
    },
  );

  // strict: enabling or disabling is all this takes. A body that also carries a destination is refused, never silently half-applied.
  r.patch("/api/strategies/:id", { schema: { params: IdParam, body: z.strictObject({ enabled: z.boolean() }), response: { 200: Strategy } } }, async (req) => {
    const s = strategyOr404(req.params.id);
    if (isClosed(s)) throw new HttpError(409, "strategy_closed", "This strategy is closed: it can't be turned on again", "Create a new strategy.");
    const turnsOn = req.body.enabled && !s.enabled;
    const refused = turnsOn ? switchOn(app.store, s) : null;
    if (refused?.refused === "over_allocated") throw overAllocated(refused.over);
    if (!turnsOn) app.store.setStrategyEnabled(s.id, req.body.enabled);
    app.bus.log("info", "strategies", `Strategy '${s.name}' ${req.body.enabled ? "enabled" : "disabled"}`);
    if (turnsOn) await pickUpMissed(app, s.id);
    return view(app.store.getStrategy(s.id)!);
  });

  // "Moves between chains" for one strategy (ADR 0005): the owner's switch, like the global ones; never an API key of any scope.
  r.patch(
    "/api/strategies/:id/lane-transfers",
    { schema: { params: IdParam, body: z.strictObject({ on: z.boolean() }), response: { 200: Strategy } } },
    async (req) => {
      requireOwner(req, "switching a strategy's moves between chains");
      const s = strategyOr404(req.params.id);
      if (s.laneTransfers !== req.body.on) {
        const { freed } = switchLaneTransfers(app.store, s.id, req.body.on);
        app.bus.log("warn", "strategy.lane_transfers", `Moves between chains of '${s.name}' turned ${req.body.on ? "ON" : "off"}`, {
          by: req.principal?.address ?? "local",
          ip: req.ip,
          strategyId: s.id,
          before: s.laneTransfers,
          after: req.body.on,
          freed,
        });
      }
      return view(app.store.getStrategy(s.id)!);
    },
  );

  r.delete("/api/strategies/:id", { schema: { params: IdParam, response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    const s = strategyOr404(req.params.id);
    // Deleting would take its credits, batches and runs with it (ON DELETE CASCADE): a strategy money went through is closed instead.
    if (app.store.strategyHasHistory(s.id)) {
      throw new HttpError(
        409,
        "has_history",
        "Money has moved through this strategy; deleting it would erase its financial history",
        "Close it (close_strategy): its pot is released or transferred, its history kept, and it is archived.",
      );
    }
    app.store.deleteStrategy(s.id);
    return { ok: true as const };
  });

  registerLifecycleRoutes(r, app, async (id) => view(strategyOr404(id)));
  registerReplanRoutes(r, app);
  registerPricingRoutes(r, app);

  /** Spend the pot now, ignoring the schedule, minimum batch and fee guard. */
  r.post("/api/strategies/:id/run-now", { schema: { params: IdParam, response: { 200: z.object({ executions: z.number() }) } } }, async (req) => {
    requireAdmin(req);
    if (app.store.getSettings().killSwitch) throw new HttpError(409, "kill_switch", "Emergency stop is on");
    const s = strategyOr404(req.params.id);
    if (isClosed(s)) throw new HttpError(409, "strategy_closed", "This strategy is closed", "Create a new strategy.");
    const ids = await app.scheduler.run(s, forcedBy(req), keyBuyer(app, req));
    if (!ids.length) throw new HttpError(409, "nothing_to_do", app.scheduler.state(s).waitingReason ?? "The pot is empty");
    void app.executor.tick();
    return { executions: ids.length };
  });

  // ---------------- spend money already on the wallet ----------------

  r.get("/api/strategies/:id/funding", { schema: { params: IdParam, response: { 200: z.array(FundingSource) } } }, async (req) =>
    fundingSources(app, strategyOr404(req.params.id)),
  );

  r.post("/api/strategies/:id/fund", { schema: { params: IdParam, body: StrategyFund, response: { 200: StrategyFundResult } } }, async (req) => {
    requireAdmin(req);
    const settings = app.store.getSettings();
    if (settings.killSwitch) throw new HttpError(409, "kill_switch", "Emergency stop is on");
    const s = strategyOr404(req.params.id);
    if (!s.enabled) throw new HttpError(409, "strategy_disabled", "Turn the strategy on first");
    const w = app.store.getWallet(s.walletId)!;
    const asset = req.body.asset === NATIVE ? NATIVE : normalizeAsset(w.chain, req.body.asset);
    const key = keyBuyer(app, req);
    const amount = await walletTurn(w.id, async () => {
      // Availability is read inside the turn: the request ahead of this one has already credited what it took.
      const source = (await fundingSources(app, s, asset)).find((f) => f.asset === asset);
      if (!source) throw new HttpError(400, "bad_asset", "Nothing of this asset can be spent by this strategy");
      const available = BigInt(source.available);
      const wanted = req.body.amount === "max" ? available : BigInt(req.body.amount);
      if (wanted <= 0n) throw new HttpError(400, "bad_amount", "Nothing available to add");
      if (wanted > available) throw new HttpError(400, "bad_amount", "More than is available on the wallet");
      const usd = key ? await keyBuyUsd(app, w.chain, asset, wanted) : 0;
      keyTransaction(app, req, () => {
        // Checked again: the balance and the price were waited for, and a closed strategy's wallet may be another's by now.
        const current = strategyOr404(s.id);
        if (isClosed(current)) throw new HttpError(409, "strategy_closed", "This strategy is closed", "Create a new strategy.");
        if (!current.enabled) throw new HttpError(409, "strategy_disabled", "Turn the strategy on first");
        if (current.walletId !== w.id) throw new HttpError(409, "strategy_changed", "The strategy moved to another wallet; nothing was added", "Try again.");
        assertStillFree(app, w, source);
        const id = randomUUID();
        app.store.addCredit({ id, strategyId: s.id, walletId: w.id, depositId: null, asset, amount: wanted.toString(), note: "From wallet balance" });
        takeFromScanGap(app.store, w.id, asset, wanted);
        if (key) countKeyFunding(app.store, id, { ...key, usd });
        auditKeyFunding(app, req, s, { walletId: w.id, asset, amount: wanted });
      });
      return wanted;
    });
    app.bus.log("info", "strategy.fund", `${s.name}: added wallet balance to the pot`, {
      strategyId: s.id,
      asset,
      amount: amount.toString(),
      by: req.principal?.kind ?? "unknown",
    });
    let executions = 0;
    let refused: string | null = null;
    if (req.body.runNow) {
      // The pot may hold more than what was just added, and more than the key may spend: then nothing is bought, and the money added stays.
      const ids = await app.scheduler.run(s, forcedBy(req), key).catch((err: unknown) => {
        if (!(err instanceof KeyBuyLimitError)) throw err;
        refused = `${err.message}. ${err.nextAction}`;
        return [] as string[];
      });
      executions = ids.length;
      if (executions) void app.executor.tick();
    }
    const after = app.store.getStrategy(s.id)!;
    return { added: amount.toString(), executions, waitingReason: executions ? null : (refused ?? app.scheduler.state(after).waitingReason ?? null) };
  });

  /** A plan's buys on the lane `s` (its chain, wallet and destination) as the executor would meet them: quoted and checked, with their costs and delivery. */
  const checkedPlan = async (s: StrategyRow, plan: BatchPlan) => {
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
          ? { directBlocked: await directBlocked(s, w, planned.to, { assetIn: b.assetIn, assetOut: b.token, amountIn: b.amount }) }
          : {}),
      });
    }
    const costs = await batchCosts(
      app,
      s,
      checked.filter((b) => !b.kept && b.check.code !== "session_wait").map((b) => ({ assetIn: b.assetIn, token: b.token })),
    ).catch(() => null);
    return { legs, costs, delivery: await previewDelivery(s, w, legs.length, plan.feeEstimateUsd) };
  };

  /**
   * The strategy's other lanes, each planned as the scheduler plans it: on its own wallet and chain, from what that wallet can
   * spend (money owed to another lane is not spendable where it landed), quoted and checked on that chain, delivered to its
   * family's address. A lane that can't plan says why and what it waits for. Empty for a strategy on one chain.
   */
  const remoteLanePreviews = async (s: StrategyRow, state: StrategyPlanState): Promise<BatchLanePreview[]> => {
    const remote = laneViews(app.store, s).filter(isRemoteLane);
    if (remote.length === 0) return [];
    const waits = await laneStates(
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
        ...(await checkedPlan(v, plan)),
        status: lane?.canExecuteNow ? "ready" : "waiting",
        waitingReason: lane?.waitingReason ?? null,
      });
    }
    return out;
  };

  r.post("/api/strategies/:id/preview", { schema: { params: IdParam, response: { 200: BatchPreview } } }, async (req) => {
    const s = strategyOr404(req.params.id);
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
      const lanes = await remoteLanePreviews(s, state);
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
    const lanes = await remoteLanePreviews(s, state);
    return {
      basketId: plan.basketId,
      totalUsd: plan.totalUsd,
      feeEstimateUsd: plan.feeEstimateUsd,
      ...(await checkedPlan(s, plan)),
      ...status,
      status: state.canExecuteNow ? ("ready" as const) : ("waiting" as const),
      ...(lanes.length ? { lanes } : {}),
    };
  });

  /**
   * What the next buys would be with what the strategy holds now: the engine's own split for its catch-up speed, at today's
   * prices, without quotes or fees. With `basket`, one of the strategy's baskets as it is about to be saved (it is then taken
   * as the active one). Reads only.
   */
  r.post(
    "/api/strategies/:id/next-split",
    { schema: { params: IdParam, body: SplitPreviewRequest, response: { 200: SplitPreview } } },
    async (req): Promise<SplitPreview> => {
      const s = strategyOr404(req.params.id);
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
      const batchUsd = await nextBatchUsd(s);
      const split = nextSplit({
        items,
        catchUpBps: s.catchUpBps,
        holdingsUsd: holdings,
        batchUsd,
        maxAssets: s.maxAssetsPerBuy,
        minLegUsd: s.minTradeUsd,
        ...(holdsSmallLegs(s) ? { hold: true } : {}),
      });
      return {
        basketId: basket.id,
        catchUpBps: s.catchUpBps,
        batchUsd,
        heldUsd: split.heldUsd,
        rows: split.rows.map((row) => ({ ...row, symbol: row.token === CASH ? null : symbolOf(row.token) })),
        batchesToTarget: split.batchesToTarget,
      };
    },
  );

  /**
   * The batch a split preview is worked out for, USD: the real pot (at least the smallest batch the schedule spends), or
   * with an empty pot the average of the latest batches, else that smallest batch. Null when none of them is known.
   */
  const nextBatchUsd = async (s: StrategyRow): Promise<number | null> => {
    let pot = 0;
    // The strategy's own chain's lane: its credits not owed elsewhere.
    const credits = app.store.lanesOf(s).length ? app.store.spendableCredits(s.id, s.walletId) : app.store.openCredits(s.id);
    for (const c of credits) {
      if (c.depositId && app.store.getDeposit(c.depositId)?.simulated) continue;
      const usd = await app.prices.valueUsd(s.chain, c.asset, BigInt(c.amount)).catch(() => null);
      if (usd === null) return null;
      pot += usd;
    }
    const smallest = Math.max(s.schedule.mode === "threshold" ? s.schedule.minBatchUsd : 0, s.minBatchUsd ?? 0);
    if (pot > 0) return Math.max(pot, smallest);
    return app.store.averageBatchUsd(s.id, 10) ?? (smallest > 0 ? smallest : null);
  };

  /**
   * Where the batch's output goes and what that costs in transactions. Reads only: the plan is what the engine tries first
   * (it can still fall back, by the owner's policy, when a route can't deliver directly).
   */
  const plannedDelivery = (s: StrategyRow, w: WalletRow) => {
    const to = s.destination.mode === "forward" ? s.destination.address : null;
    const policy = s.destination.mode === "forward" ? s.destination.delivery : null;
    const { mode } = chooseDelivery(
      { kind: "auto_buy", toAddress: to, chain: s.chain, params: policy ? { delivery: policy } : {} },
      w,
      w.keySource === "contract",
    );
    return { to, policy, mode };
  };

  /**
   * Why a leg of a direct plan can't be paid to the recipient straight away, or null. The same route the engine would take (a V3
   * route that can't pay is tried again through V2), asked of the driver without signing anything. Solana is left out: its swap is
   * built and simulated by Jupiter, which a preview should not trigger for every leg.
   */
  const directBlocked = async (
    s: StrategyRow,
    w: WalletRow,
    to: string | null,
    leg: { assetIn: string; assetOut: string; amountIn: bigint },
  ): Promise<string | null> => {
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
  };

  const previewDelivery = async (s: StrategyRow, w: WalletRow, legCount: number, swapFeeUsd: number | null): Promise<BatchPreviewDelivery> => {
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
  };

  // ---------------- gas ----------------

  r.get("/api/wallets/:id/gas", { schema: { params: IdParam, response: { 200: GasStatus } } }, async (req) => {
    const w = app.store.getWallet(req.params.id);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found");
    const d = app.chains.get(w.chain);
    const reserve = BigInt(app.store.getSettings().gasReserve[w.chain] ?? CHAINS[w.chain].defaultGasReserve);
    // An RPC that can't answer is "unknown", never a zero balance.
    const native = await d.getBalance(w.address, NATIVE).catch((err: unknown) => {
      throw new HttpError(
        503,
        "balances_unavailable",
        `The wallet's balance can't be read right now: ${errorMessage(err)}`,
        "Retry later; check get_provider_status.",
      );
    });
    // Fee estimates queue behind real buys at a rate-limited venue: each gets a bounded wait, and one that isn't ready in time is
    // reported as unknown (null) instead of holding the whole answer past a client's timeout.
    const fee = async (level: FeeLevel) =>
      Promise.race([d.estimateSwapFee(level).catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), GAS_FEE_WAIT_MS).unref?.())]);
    const [economy, standard, fast] = await Promise.all([fee("economy"), fee("standard"), fee("fast")]);
    const usd = async (v: bigint | null) => (v === null ? null : app.prices.valueUsd(w.chain, NATIVE, v).catch(() => null));
    return {
      native: native.toString(),
      reserve: reserve.toString(),
      swapFee: { economy: economy?.toString() ?? null, standard: standard?.toString() ?? null, fast: fast?.toString() ?? null },
      swapFeeUsd: { economy: await usd(economy), standard: await usd(standard), fast: await usd(fast) },
      runway: economy && economy > 0n ? Number(native / economy) : null,
      low: native < reserve,
    };
  });

  // The panel's "smallest buy at your limit": one buy's fee as the scheduler and the executor count it (engine/fees.ts).
  r.get(
    "/api/chains/:chain/buy-fee",
    { schema: { params: z.object({ chain: ChainKey }), querystring: BuyFeeQuery, response: { 200: BuyFee } } },
    async (req) => {
      const { chain } = req.params;
      if (!app.chains.enabled(chain)) throw new HttpError(404, "not_found", "Chain not enabled");
      const w = req.query.walletId ? app.store.getWallet(req.query.walletId) : null;
      if (req.query.walletId && w?.chain !== chain) throw new HttpError(404, "not_found", "Wallet not found");
      const d = app.chains.get(chain);
      const vault = w?.keySource === "contract";
      const usd = async (level: FeeLevel, asset: string) => {
        const fee = await buyFee(d, level, asset, { vault }).catch(() => null);
        return fee === null ? null : app.prices.valueUsd(chain, NATIVE, fee).catch(() => null);
      };
      const levels = async (asset: string) => ({
        economy: await usd("economy", asset),
        standard: await usd("standard", asset),
        fast: await usd("fast", asset),
      });
      // Any asset but the coin counts as a token here: what matters is that it is approved before the swap.
      return { token: await levels(ANY_TOKEN), native: await levels(NATIVE) };
    },
  );

  // ---------------- analytics ----------------

  r.get("/api/analytics", { schema: { querystring: AnalyticsQuery, response: { 200: Analytics } } }, async (req) =>
    analytics(app, req.query.range, req.query.includePaper),
  );
}

export async function analytics(app: App, range: "7d" | "30d" | "90d" | "all", includePaper: boolean): Promise<Analytics> {
  const days = { "7d": 7, "30d": 30, "90d": 90, all: 36_500 }[range];
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const modeFilter = includePaper ? "" : "AND mode = 'live'";
  const db = app.store.db;

  const daily = db
    .prepare(
      `SELECT substr(created_at, 1, 10) day,
         SUM(CASE WHEN status = 'confirmed' AND ${NOT_CONVERSION} THEN 1 ELSE 0 END) buys,
         COALESCE(SUM(CASE WHEN status = 'confirmed' AND ${NOT_CONVERSION} THEN usd_value END), 0) volumeUsd,
         COALESCE(SUM(fee_usd), 0) feesUsd,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) failed
       FROM executions WHERE kind IN ('auto_buy','manual_buy') AND created_at >= ? ${modeFilter}
       GROUP BY day ORDER BY day`,
    )
    .all(since) as { day: string; buys: number; volumeUsd: number; feesUsd: number; failed: number }[];

  // Real and test trades are never added up: each strategy counts in its own mode, the totals in the portfolio's.
  const totalsMode = includePaper ? portfolioMode(app.store) : "live";
  const modes = includePaper ? strategyModes(app.store) : new Map<string, PortfolioMode>();
  const modeOfStrategy = (id: string): PortfolioMode => modes.get(id) ?? totalsMode;

  // Everything below is read from what was bought (the executions), never from the basket as it is today: a token that left the
  // basket keeps its row, and one that comes back continues it. `cash` marks the conversions of the "keep in stablecoins" share.
  const rows = db
    .prepare(
      `SELECT strategy_id, mode, chain, asset_out, actual_out, usd_value, fee_usd, COALESCE(json_extract(params, '$.cash'), 0) AS cash
       FROM executions WHERE kind = 'auto_buy' AND status = 'confirmed' AND strategy_id IS NOT NULL AND ${NOT_CONVERSION} AND created_at >= ? ${modeFilter}`,
    )
    .all(since) as {
    strategy_id: string;
    mode: string;
    chain: ChainKey;
    asset_out: string;
    actual_out: string | null;
    usd_value: number | null;
    fee_usd: number | null;
    cash: number;
  }[];

  const breakdowns = await Promise.all(
    app.store.listStrategies().map(async (s) => {
      const mode = modeOfStrategy(s.id);
      const mine = rows.filter((r) => r.strategy_id === s.id && (r.mode === "live") === (mode === "live"));
      const active = app.scheduler.state(s).activeBasketId;
      const activeBasket = active ? app.store.getBasket(active) : null;
      // Targets are the CURRENT basket's weights; anything bought that is not in it has a target of 0. Without a basket there is nothing to compare with.
      // A token is a chain and an address (a basket may span chains): the same address on two chains is two positions.
      const keyOf = (chain: ChainKey, token: string) => `${chain}:${normalizeAsset(chain, token)}`;
      const targets = activeBasket ? new Map(activeBasket.items.map((i) => [keyOf(itemChain(i, activeBasket), i.token), i.weightBps])) : null;
      const listedOn = new Map<ChainKey, Set<string>>();
      const isListed = (chain: ChainKey, token: string) => {
        const known = listedOn.get(chain) ?? basketTokens(app.store, s, chain);
        listedOn.set(chain, known);
        return known.has(token);
      };
      const keepsCash = basketKeepsCash(app.store, s);
      const targetOf = (key: string) => (targets ? (targets.get(key) ?? 0) : null);

      // The stablecoin share is one bucket: what stayed in stablecoins plus what was converted into them. Its conversions are
      // left out of the token rows, or the same dollars would count twice.
      const keptUsd = app.store.cashKeptUsdSince(s.id, since, mode === "live");
      const cashUsd = keptUsd + mine.filter((r) => r.cash).reduce((sum, r) => sum + (r.usd_value ?? 0), 0);
      const bought = mine.filter((r) => !r.cash);
      const tokens = new Set([...bought.map((r) => keyOf(r.chain, r.asset_out)), ...(targets?.keys() ?? [])]);
      for (const key of tokens) if (key.slice(key.indexOf(":") + 1) === CASH) tokens.delete(key);

      const holdings = await Promise.all(
        [...tokens].map(async (key) => {
          const chain = key.slice(0, key.indexOf(":")) as ChainKey;
          const token = key.slice(key.indexOf(":") + 1);
          const legs = bought.filter((r) => keyOf(r.chain, r.asset_out) === key);
          const acquired = legs.reduce((sum, r) => sum + BigInt(r.actual_out ?? "0"), 0n);
          const meta = app.store.getToken(chain, token);
          // Asked for when it is due, then valued as the portfolio values it.
          await app.prices.priceUsd(chain, token).catch(() => null);
          const price = app.prices.storedPrice(chain, token);
          const valueUsd = meta && price ? toFloat(acquired, meta.decimals) * price.usd : null;
          return {
            chain: chain as ChainKey | undefined,
            token,
            symbol: meta?.symbol ?? null,
            decimals: meta?.decimals ?? null,
            acquired: acquired.toString(),
            investedUsd: legs.reduce((sum, r) => sum + (r.usd_value ?? 0), 0),
            valueUsd,
            priceBasis: (price ? (price.old ? "last" : price.basis) : null) as PriceBasis | null | undefined,
            weightBps: null as number | null,
            targetWeightBps: targetOf(key),
            inBasket: isListed(chain, token),
          };
        }),
      );
      if (cashUsd > 0 || targets?.has(keyOf(s.chain, CASH))) {
        holdings.push({
          chain: undefined,
          token: CASH,
          symbol: "Cash",
          decimals: null,
          acquired: "0",
          investedUsd: cashUsd,
          valueUsd: cashUsd,
          priceBasis: undefined,
          weightBps: null,
          targetWeightBps: targetOf(keyOf(s.chain, CASH)),
          inBasket: keepsCash,
        });
      }
      return { s, mode, buys: mine.length, feesUsd: mine.reduce((sum, r) => sum + (r.fee_usd ?? 0), 0), holdings };
    }),
  );

  // Read after the prices above were asked for. What it cost, what it is worth and the profit come from the portfolio's model alone.
  const booked = new Map<PortfolioMode, ReturnType<typeof boughtSince>>();
  const bookedIn = (mode: PortfolioMode) => {
    const known = booked.get(mode) ?? boughtSince(app, mode, since);
    booked.set(mode, known);
    return known;
  };
  const strategies = breakdowns.map(({ s, mode, buys, feesUsd, holdings }) => {
    const own = bookedIn(mode).positions.filter((p) => p.strategyId === s.id);
    const r = rollup(own);
    // A token's row counts what is left of it: a part converted by hand is not held any more. The kept stablecoins are one row,
    // whatever chain they are on.
    let known = true;
    for (const h of holdings) {
      const held = own.filter((p) => (h.token === CASH ? p.address === CASH : p.chain === h.chain && normalizeAsset(p.chain, p.address) === h.token));
      if (held.length > 0) {
        const left = rollup(held);
        h.investedUsd = left.costUsd;
        if (left.quantity === 0) h.valueUsd = 0;
        else if (h.valueUsd !== null) h.valueUsd = left.valueUsd;
      }
      // Never priced, or bought at a cost nobody knows: the strategy's own value and profit are unknown, not a guess.
      if (h.valueUsd === null ? h.acquired !== "0" : held.length === 0 && h.acquired !== "0") known = false;
    }
    const priced = known ? holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0) : 0;
    if (priced > 0) for (const h of holdings) h.weightBps = h.valueUsd !== null ? Math.round((h.valueUsd / priced) * 10_000) : null;
    return {
      strategyId: s.id,
      name: s.name,
      chain: s.chain,
      mode,
      buys,
      investedUsd: r.investedUsd,
      currentValueUsd: known ? r.valueUsd : null,
      pnlUsd: known && own.length > 0 ? r.pnlUsd : null,
      pnlPct: known ? r.pnlPct : null,
      feesUsd,
      holdings,
    };
  });
  const everything = bookedIn(totalsMode);
  const total = rollup(everything.positions);
  const nothing = everything.positions.length === 0;
  const totalBuys = daily.reduce((sum, d) => sum + d.buys, 0);
  const totalFailed = daily.reduce((sum, d) => sum + d.failed, 0);
  return {
    range,
    includePaper,
    daily,
    strategies,
    totals: {
      mode: totalsMode,
      investedUsd: total.investedUsd,
      currentValueUsd: nothing ? null : total.valueUsd,
      pnlUsd: nothing ? null : total.pnlUsd,
      stale: everything.assets.filter((a) => a.stale).map((a) => a.symbol),
      skippedBuys: everything.skipped,
      feesUsd: daily.reduce((sum, d) => sum + d.feesUsd, 0),
      successRate: totalBuys + totalFailed > 0 ? totalBuys / (totalBuys + totalFailed) : null,
    },
  };
}
