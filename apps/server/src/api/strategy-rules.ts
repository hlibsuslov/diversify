import {
  addressFamily,
  CHAIN_STABLES,
  CHAINS,
  type ChainKey,
  destinationAddresses,
  destinationOn,
  itemChain,
  NATIVE,
  needsPremiumLimit,
  normalizeAsset,
  type StrategyInput,
} from "@diversify/shared";
import { isAddress } from "viem";
import { isValidSolanaAddress } from "../chains/solana/keys.ts";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.ts";
import { dropOtherLaneSets } from "../db/bridge-store.ts";
import type { StrategyRow } from "../db/store.ts";
import { assertNotLookalike, HttpError, isOwner, requireOwner } from "./request.ts";
import { recipientsNow } from "./funding.ts";
import { walletsFor } from "./key-reach.ts";
import { assertInAddressBook } from "./routes-book.ts";
import { basketTokens, type OverAllocation, overAllocations } from "../engine/planner.ts";
import { inAddressBook } from "../engine/address-book.ts";
import { openLeases } from "../db/lease-store.ts";
import { ensureLaneWallets, type NamedWallets } from "../engine/lane-wallets.ts";
import { isRelayChain } from "../engine/bridge-relay.ts";
import { leaseFacts, type LeaseFacts, takeWallet } from "../engine/wallet-pool.ts";
import { toHttp } from "./routes-keys.ts";
import { buyingChains, lanesHashNow, strategyChains } from "../engine/lanes.ts";
import { sameDestination } from "../engine/delivery.ts";

/** What a strategy has to meet before it is saved, and what goes with saving one: its wallet, its lanes, its share of the deposits. */

export function strategyOr404(app: App, id: string): StrategyRow {
  const s = app.store.getStrategy(id);
  if (!s) throw new HttpError(404, "not_found", "Strategy not found");
  return s;
}

export const namesOf = (strategies: StrategyRow[]) => strategies.map(({ id, name }) => ({ id, name }));

/** The strategies a basket is still for. An archived one buys nothing more; one that is closing may still settle buys by its baskets. */
export const usedBy = (app: App, basketId: string) =>
  app.store
    .listStrategies()
    .filter(
      (s) => s.lifecycle !== "archived" && (s.allocation.mode === "basket" ? s.allocation.basketId === basketId : s.allocation.basketIds.includes(basketId)),
    );

/** Removing something may erase its history for good, when the owner chose that (ADR 0029): never by an API key. */
export function assertMayErase(app: App, req: FastifyRequest, hasHistory: boolean): void {
  if (hasHistory && app.store.getSettings().history.onRemove === "erase") requireOwner(req, "removing something erases its history (Settings)");
}

/** The baskets an allocation can buy from, sorted so two allocations over the same baskets compare equal. */
export const basketIdsOf = (a: StrategyInput["allocation"]): string[] => [...(a.mode === "basket" ? [a.basketId] : a.basketIds)].sort();

/** What a strategy asks to be saved as; without a wallet, the pool gives it one. */
type StrategyDraft = Omit<StrategyInput, "walletId"> & { walletId?: string };

/** The chain a strategy runs on: its wallet's, or, before it is given one, its basket's. */
export function chainFor(app: App, input: StrategyDraft): ChainKey {
  if (input.walletId === undefined) {
    const id = input.allocation.mode === "basket" ? input.allocation.basketId : input.allocation.basketIds[0]!;
    const b = app.store.getBasket(id);
    if (!b) throw new HttpError(400, "bad_basket", `Basket ${id} not found`);
    return b.chain;
  }
  const w = app.store.getWallet(input.walletId);
  if (!w) throw new HttpError(404, "not_found", "Wallet not found");
  return w.chain;
}

function assertWallet(app: App, walletId: string, existing?: StrategyRow): void {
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
}

type Forward = Extract<StrategyInput["destination"], { mode: "forward" }>;

/** The addresses kept for a chain family the strategy doesn't buy on: valid, and in the book on a chain this server runs. */
function assertSpareFamilies(app: App, d: Forward, chains: ChainKey[]): void {
  for (const family of ["evm", "solana"] as const) {
    const address = d.family?.[family];
    if (address === undefined || chains.some((c) => addressFamily(c) === family)) continue;
    const running = (Object.keys(CHAINS) as ChainKey[]).filter((c) => addressFamily(c) === family && app.chains.enabled(c));
    const name = family === "solana" ? "Solana" : "an EVM chain";
    if (running.length === 0) throw new HttpError(400, "chain_disabled", `This server runs no chain for the ${name} address`);
    if (!running.some((c) => app.chains.get(c).isValidAddress(address))) throw new HttpError(400, "bad_destination", `Invalid destination address for ${name}`);
    if (!running.some((c) => inAddressBook(app.store, c, address))) assertInAddressBook(app.store, running[0]!, address);
  }
}

/**
 * A strategy that forwards delivers lane by lane: each lane sends what it buys on its own chain to its chain family's address
 * (docs/CHAIN_LANES.md). So every family its baskets buy on needs an address, valid for that family and in the address book on each
 * of its chains. An address kept for a family it doesn't buy on yet (so that a token of that family can be added to the basket) is
 * checked as far as it can be: valid, and in the book on a chain this server runs. The strategy's own family is `address`, never
 * listed in `family`, and its own chain keeps the checks of validateStrategy. Throws an HttpError 400.
 */
export function assertDeliveryFamilies(app: App, s: Pick<StrategyRow, "chain" | "allocation" | "destination">): void {
  const d = s.destination;
  if (d.mode !== "forward") return;
  const chains = buyingChains(app.store, s);
  const home = addressFamily(s.chain);
  if (home && d.family?.[home] !== undefined)
    throw new HttpError(400, "bad_destination", "The strategy's own address is `address`: `family` lists the other chain families only");
  assertSpareFamilies(app, d, chains);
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
}

function assertBaskets(app: App, input: StrategyDraft, chain: ChainKey, existing?: StrategyRow): void {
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
}

function assertFeePolicy(input: Pick<StrategyInput, "feePolicy" | "maxFeePct" | "maxLegFeePct">): void {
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
}

function assertPremiumLimit(input: Pick<StrategyInput, "pricingPolicy" | "stockRules">, existing?: StrategyRow): void {
  // A policy that lets stocks be bought outside the regular session rests on a price to check them against: no premium limit, no policy.
  // A strategy saved before policies existed keeps saving as it is (an edit of its name must not fail on it): the check applies to new
  // strategies and to an edit that changes the policy or the premium limit.
  // The policy named (a new strategy gets the owner's default filled in before it is checked). The older two-field form alone
  // (tradingHours, closedMarket) is read as it always was.
  const policy = input.pricingPolicy;
  const pricingUnchanged = existing !== undefined && existing.pricingPolicy === policy && existing.stockRules.maxPremiumPct === input.stockRules.maxPremiumPct;
  if (!pricingUnchanged && policy && needsPremiumLimit(policy) && input.stockRules.maxPremiumPct === null)
    throw new HttpError(
      400,
      "bad_stock_rules",
      `The pricing policy ${policy} needs a premium limit (stockRules.maxPremiumPct): without one there is no share price to check a buy against`,
      "Set stockRules.maxPremiumPct (default 2), or use STRICT_MARKET_HOURS.",
    );
}

/** A chain that only takes deposits passes its money on, so both ends of the way have to be chains money moves between. */
function assertDepositChains(app: App, input: StrategyDraft, chain: ChainKey): void {
  const also = input.depositChains ?? [];
  if (also.length === 0) return;
  for (const c of new Set([chain, ...also])) {
    if (!isRelayChain(c)) throw new HttpError(400, "bad_deposit_chain", `Money can't move between ${CHAINS[c].name} and other chains`);
    if (!app.chains.enabled(c)) throw new HttpError(400, "chain_disabled", `${CHAINS[c].name} is disabled on this server (DIVERSIFY_CHAINS)`);
  }
}

/**
 * A strategy on several chains is credited in USDT and USDC only (planner.ts, creditLanes): any other token on its list would be taken
 * nowhere, so it is refused here. One that already had such a list before this was checked can still be edited, as long as the list stays
 * and no deposit chain is added.
 */
function assertPaidInWhatMoves(app: App, input: StrategyDraft, chain: ChainKey, existing?: StrategyRow): void {
  const also = input.depositChains ?? [];
  const had = existing !== undefined && app.store.lanesOf(existing).length > 0;
  if (!had && strategyChains(app.store, { chain, allocation: input.allocation, depositChains: also }).length <= 1) return;
  const listed = (on: ChainKey, assets: string[]) => assets.map((t) => (t === "*" ? t : normalizeAsset(on, t)));
  const triggers = listed(chain, input.triggerAssets);
  const stables = CHAIN_STABLES[chain].map((x) => normalizeAsset(chain, x.address));
  if (triggers.every((t) => t === "*" || stables.includes(t))) return;
  const kept = had && [...triggers].sort().join() === listed(existing.chain, existing.triggerAssets).sort().join();
  if (!kept || also.some((c) => !existing.depositChains.includes(c)))
    throw new HttpError(
      400,
      "bad_trigger",
      "A strategy that takes deposits on several chains is paid in USDT and USDC only",
      "Leave only USDT and USDC in what pays for the buys, or keep the strategy on one chain.",
    );
}

export function validateStrategy(app: App, input: StrategyDraft, existing?: StrategyRow): ChainKey {
  const chain = chainFor(app, input);
  if (input.walletId !== undefined) assertWallet(app, input.walletId, existing);
  const d = app.chains.get(chain);
  assertBaskets(app, input, chain, existing);
  for (const t of input.triggerAssets)
    if (t !== "*" && t !== NATIVE && !d.isValidAddress(t)) throw new HttpError(400, "bad_trigger", `Invalid trigger asset: ${t}`);
  assertDepositChains(app, input, chain);
  assertPaidInWhatMoves(app, input, chain, existing);
  if (input.destination.mode === "forward" && !d.isValidAddress(input.destination.address))
    throw new HttpError(400, "bad_destination", "Invalid destination address");
  if (input.destination.mode === "forward") assertInAddressBook(app.store, chain, input.destination.address);
  assertDeliveryFamilies(app, { chain, allocation: input.allocation, destination: input.destination });
  if (input.dex !== "auto" && !CHAINS[chain].dexes.includes(input.dex))
    throw new HttpError(400, "bad_dex", `${input.dex} is not available on ${CHAINS[chain].name}`);
  assertFeePolicy(input);
  if (input.minTradeUsd !== null && input.maxTradeUsd !== null && input.minTradeUsd > input.maxTradeUsd)
    throw new HttpError(400, "bad_limits", "Min trade is above max trade");
  assertPremiumLimit(input, existing);
  return chain;
}

export const describeDestination = (d: StrategyInput["destination"]): string =>
  d.mode === "hold" ? "stays on the wallet" : [`${d.address} (${d.delivery})`, ...Object.values(d.family ?? {})].join(", ");

/**
 * Where bought tokens go, and how, is the owner's decision: an agent's API key may configure a strategy but never point it at
 * another address or change its delivery policy, not even by editing an enabled strategy. A new strategy starts on "hold".
 */
export function assertDestinationAllowed(
  req: FastifyRequest,
  chain: ChainKey,
  before: StrategyInput["destination"],
  after: StrategyInput["destination"],
): void {
  if (isOwner(req)) return;
  if (!sameDestination(chain, before, after))
    throw new HttpError(
      403,
      "owner_required",
      "Owner session required: only the owner can change a strategy's destination address or delivery policy. An API key can't, whatever its scope.",
    );
}

/**
 * What saving a strategy reads from the network, and the check of where it sends what it buys: asked right before the save, also for a wallet
 * of ours that was removed while the network answered.
 */
export async function saveFacts(app: App, req: FastifyRequest, chains: readonly ChainKey[]) {
  const assertKept = recipientsNow(app);
  const facts = await leaseFacts(app, chains, walletsFor(app, req));
  const assertDestination = (chain: ChainKey, before: StrategyInput["destination"], after: StrategyInput["destination"]): void => {
    assertDestinationAllowed(req, chain, before, after);
    assertKept(destinationAddresses(after));
  };
  return { facts, assertDestination };
}

export const normalize = (chain: ChainKey, s: StrategyInput): StrategyInput => ({
  ...s,
  triggerAssets: s.triggerAssets.map((t) => (t === "*" ? t : normalizeAsset(chain, t))),
  depositChains: [...new Set(s.depositChains)].filter((c) => c !== chain),
});

/** What a strategy takes too much of before an edit, and its basket then: a token that leaves it is a coin the strategy takes from now on. */
type Promised = { over: OverAllocation[]; basket: string[] };

export function promisedBy(app: App, s: StrategyRow): Promised {
  const basket = [...basketTokens(app.store, s)];
  return { over: s.enabled ? overAllocations(app.store, s, basket) : [], basket };
}

/**
 * Enabled strategies on one wallet may not take more than 100% of the same asset together. `before` is what was already promised:
 * strategies saved before this rule keep running, and an edit that doesn't take more than they did is still saved.
 */
export function assertNotOverAllocated(app: App, s: StrategyRow, before: Promised = { over: [], basket: [] }): void {
  if (!s.enabled) return;
  const worse = overAllocations(app.store, s, before.basket).find(
    (o) => !before.over.some((b) => b.walletId === o.walletId && b.asset === o.asset && b.percentBps >= o.percentBps),
  );
  if (worse) throw overAllocated(worse);
}

export const overAllocated = (o: OverAllocation) =>
  new HttpError(
    409,
    "over_allocated",
    `Together with ${o.others.map((x) => x.name).join(", ")} this strategy would take ${o.percentBps / 100}% of the same deposits on this wallet`,
    "Lower the shares to 100% together, or turn one of the strategies off.",
  );

/**
 * Gives a strategy on several chains its wallets, one per chain (engine/lane-wallets.ts). Throws an HttpError;
 * call it inside the transaction that saves what made the strategy multi-chain, so a refusal leaves nothing half done.
 */
export function ensureLanes(app: App, s: StrategyRow, facts: LeaseFacts, named: NamedWallets = {}): void {
  const lanes = app.store.lanesOf(s).length;
  if (strategyChains(app.store, s).length <= 1 && lanes === 0 && Object.keys(named).length === 0) return;
  try {
    ensureLaneWallets(app, s, facts, named);
  } catch (err) {
    throw toHttp(err);
  }
  // Which of its lanes buy may have changed with no lane added: an approval of the lanes as they were ends here, for good.
  dropOtherLaneSets(app.store, s.id, lanesHashNow(app.store, s));
}

/** The wallet the pool gives a new strategy (engine/wallet-pool.ts), called in the transaction that creates it. */
export function freeWallet(app: App, chain: ChainKey, s: Pick<StrategyInput, "allocation" | "depositChains">, facts: LeaseFacts): string {
  try {
    return takeWallet(
      app,
      chain,
      strategyChains(app.store, { chain, allocation: s.allocation, depositChains: s.depositChains }).filter((c) => c !== chain),
      facts,
    ).id;
  } catch (err) {
    throw toHttp(err);
  }
}

export const logMovesOff = (app: App, req: FastifyRequest, s: StrategyRow): void =>
  app.bus.log("warn", "strategy.lane_transfers", `'${s.name}' is now on several chains: its moves between chains were turned off; the owner can turn them on`, {
    by: req.principal?.address ?? "local",
    ip: req.ip,
    strategyId: s.id,
    before: true,
    after: false,
    reason: "second_chain",
  });
