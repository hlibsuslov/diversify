import { type ChainKey, type ConvertRecipient, isBounded, normalizeAsset, type StrategyInput } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.ts";
import { openLeases } from "../db/lease-store.ts";
import type { ExecutionRow, Store, StrategyRow, WalletRow } from "../db/store.ts";
import { getKey, hasExpired, joinKey, type KeyRow, keyEnded, NOT_ITS_STRATEGY, outOfBounds, walletIsOf } from "../engine/key-bounds.ts";
import { keyBuyOf } from "../engine/key-buys.ts";
import { keySendOf } from "../engine/key-sends.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { takesMore, tokensOf, walletsOf } from "../engine/planner.ts";
import { getPrimary } from "../engine/primary-wallet.ts";

/**
 * What a key with bounds may write to (ADR 0020). Every write route is in WRITES below; one that is not is refused to a key with any
 * bound, and test/key-bounds.test.ts fails until it is sorted. A key without bounds passes: its scope alone decides (http.ts).
 *
 * The check runs right before the route (http.ts), with the body read and validated. A route that waits for the network before it
 * writes does it in a keyTransaction, which checks again: a wallet or a basket may have become another strategy's meanwhile.
 */

const allocationIds = (a: StrategyInput["allocation"]): string[] => (a.mode === "basket" ? [a.basketId] : a.basketIds);

/** What a key held to a list of strategies reaches. */
export class KeyReach {
  private readonly store: Store;
  private readonly keyId: string;
  readonly strategies: readonly string[];

  constructor(store: Store, keyId: string, strategies: readonly string[]) {
    this.store = store;
    this.keyId = keyId;
    this.strategies = strategies;
  }

  strategy(id: unknown): boolean {
    return typeof id === "string" && this.strategies.includes(id);
  }

  /** One that no strategy uses, or only its own: a closed strategy counts too. */
  basket(id: string): boolean {
    return this.store.listStrategies().every((s) => this.strategy(s.id) || !allocationIds(s.allocation).includes(id));
  }

  /** A wallet whose free money it may spend. */
  wallet(id: unknown): boolean {
    return typeof id === "string" && walletIsOf(this.store, this.strategies, id);
  }

  /** The same for every wallet a strategy takes deposits on. */
  wallets(s: StrategyRow): boolean {
    return walletsOf(this.store, s).every((id) => this.wallet(id));
  }

  /** Whether money may go to this address: not to a wallet that another strategy has, which would take it as its deposit. */
  recipient(chain: WalletRow["chain"], address: string): boolean {
    const here = this.store.listWallets().filter((w) => w.chain === chain && normalizeAsset(chain, w.address) === normalizeAsset(chain, address));
    return here.every((w) => openLeases(this.store.db, w.id).every((l) => this.strategy(l.strategyId)));
  }

  /** A buy or transfer of its strategies, or one this key itself started. */
  execution(e: ExecutionRow): boolean {
    const parent = this.store.buyBehind(e);
    const strategyId = e.strategyId ?? parent?.strategyId;
    if (strategyId) return this.strategy(strategyId);
    return [e, parent].some((x) => x && (keyBuyOf(x)?.keyId === this.keyId || keySendOf(x)?.keyId === this.keyId));
  }

  /**
   * The same, when starting it spends money again: what no strategy owns is the wallet's free money. So is what a delivery sends, since a
   * bought token is nobody's on the books.
   */
  startsAgain(e: ExecutionRow): boolean {
    const ofStrategy = e.kind !== "forward" && (e.strategyId ?? this.store.buyBehind(e)?.strategyId) != null;
    return this.execution(e) && (ofStrategy || this.wallet(e.walletId));
  }
}

interface Asked {
  reach: KeyReach;
  store: Store;
  key: KeyRow;
  params: Record<string, string>;
  // The route's own schema has validated it.
  // biome-ignore lint/suspicious/noExplicitAny: each rule reads the body of its own route
  body: any;
}
/** Null, or why not. */
type Rule = (a: Asked) => string | null;

const NOT_ITS_WALLET = "This API key may only spend from a wallet that its own strategies alone have or had";
const NOT_MORE = "This API key may turn a strategy on, raise its share or let it take another coin only on wallets that its own strategies alone have or had";
const NOT_ITS_RECIPIENT = "This API key may not send to a wallet of another strategy: the money would become that strategy's deposit";
const NOT_ITS_BASKET = "This API key may only change or use a basket that no other strategy uses";
const NOT_ITS_BUY = "This API key may only act on buys of its own strategies and on what it started itself";
const SHARED = "This API key is held to its own strategies: what the whole engine shares it can't change";

const strategy: Rule = ({ reach, params }) => (reach.strategy(params.id) ? null : NOT_ITS_STRATEGY);
const basket: Rule = ({ reach, params }) => (reach.basket(params.id!) ? null : NOT_ITS_BASKET);
const wallet: Rule = ({ reach, params }) => (reach.wallet(params.id) ? null : NOT_ITS_WALLET);
const spentFrom: Rule = ({ reach, body }) => (reach.wallet(body.walletId) ? null : NOT_ITS_WALLET);
const first =
  (...rules: Rule[]): Rule =>
  (a) => {
    for (const rule of rules) {
      const why = rule(a);
      if (why) return why;
    }
    return null;
  };

const newStrategy: Rule = ({ reach, body }) => {
  if (body.walletId !== undefined && !reach.wallet(body.walletId)) return NOT_ITS_WALLET;
  return allocationIds(body.allocation).every((id) => reach.basket(id)) ? null : NOT_ITS_BASKET;
};
/**
 * What a strategy takes of the money on its wallets, now by an edit or when it is turned on (what came while it was off, switch-on.ts),
 * is the wallets' free money: on one that others have or had it takes no more than the owner set.
 */
const turnedOn: Rule = ({ reach, store, params, body }) => {
  const s = store.getStrategy(params.id!);
  return s && body.enabled && !s.enabled && !reach.wallets(s) ? NOT_MORE : null;
};
/** An edit may keep the wallet and the baskets the strategy has; a new one is held to the same as for a new strategy. */
const editedStrategy: Rule = ({ reach, store, params, body }) => {
  const before = store.getStrategy(params.id!);
  if (!before) return null; // the route answers 404
  if (body.walletId !== before.walletId && !reach.wallet(body.walletId)) return NOT_ITS_WALLET;
  const kept = allocationIds(before.allocation);
  if (!allocationIds(body.allocation).every((id) => kept.includes(id) || reach.basket(id))) return NOT_ITS_BASKET;
  const { walletId, percentBps, triggerAssets, allocation } = body as StrategyInput;
  const after = { ...before, walletId, percentBps, triggerAssets, allocation };
  return !reach.wallets(after) && ((body.enabled && !before.enabled) || takesMore(store, before, after)) ? NOT_MORE : null;
};
/** A token that leaves a strategy's baskets is a coin the strategy takes from then on. */
const editedBasket: Rule = ({ reach, store, params, body }) => {
  const [id, before] = [params.id!, store.getBasket(params.id!)];
  if (!before) return null; // the route answers 404
  const kept = tokensOf(body);
  const left = (chain: ChainKey) => [...tokensOf(before, chain)].filter((t) => !kept.has(t));
  const others = (s: StrategyRow) =>
    ({ ...s, allocation: { mode: "rotation", basketIds: allocationIds(s.allocation).filter((b) => b !== id) } }) as StrategyRow;
  const wider = store
    .listStrategies()
    .some((s) => allocationIds(s.allocation).includes(id) && !isClosed(s) && !reach.wallets(s) && takesMore(store, s, others(s), left));
  return wider ? NOT_MORE : null;
};
/** Funding takes the free money of the strategy's wallet. */
const fund: Rule = ({ reach, store, params }) => {
  const s = store.getStrategy(params.id!);
  return !s || reach.wallet(s.walletId) ? null : NOT_ITS_WALLET;
};
const closing: Rule = ({ reach, body }) => (body.pot.action !== "transfer" || reach.strategy(body.pot.strategyId) ? null : NOT_ITS_STRATEGY);
const applied: Rule = (a) => (a.body.dryRun === true ? null : strategy(a));

const newRun: Rule = ({ reach, store, body }) => {
  if (!reach.strategy(body.strategyId)) return NOT_ITS_STRATEGY;
  const from = body.walletId ?? store.getStrategy(body.strategyId)?.walletId;
  return from === undefined || reach.wallet(from) ? null : NOT_ITS_WALLET;
};
const plannedRun: Rule = (a) => {
  const run = a.store.getRun(a.params.id!);
  if (!run) return null; // the route answers 404
  const { walletId } = (run.plan as { bounds?: { walletId?: string } }).bounds ?? {};
  return newRun({ ...a, body: { strategyId: run.strategyId, walletId } });
};

const buy =
  (may: "execution" | "startsAgain"): Rule =>
  ({ reach, store, params }) => {
    const e = store.getExecution(params.id!);
    return !e || reach[may](e) ? null : NOT_ITS_BUY;
  };

const send =
  (from: (body: Asked["body"]) => string, to: (body: Asked["body"]) => ConvertRecipient): Rule =>
  ({ reach, store, body }) => {
    const w = store.getWallet(from(body));
    if (!w) return null; // the route answers 404
    if (!reach.wallet(w.id)) return NOT_ITS_WALLET;
    const r = to(body);
    const address = r.kind === "address" ? r.address : r.kind === "wallet" ? store.getWallet(r.walletId)?.address : getPrimary(store, w.chain)?.address;
    return r.kind === "self" || !address || reach.recipient(w.chain, address) ? null : NOT_ITS_RECIPIENT;
  };
const sent = send(
  (b) => b.walletId,
  (b) => b.to,
);

/**
 * "open": changes nothing, adds something of its own, or the route itself takes only what the key reaches (keyReach). "shared": changes
 * what every strategy and key uses. Anything else names what it writes to.
 */
export const WRITES: Record<string, Rule | "open" | "shared"> = {
  // Quotes, previews and measurements: nothing is written, or only the engine's own notes about a token.
  "POST /api/assets/placement": "open",
  "POST /api/baskets/:id/tradability": "open",
  "POST /api/baskets/check": "open",
  "POST /api/crosschain/lanes/preview": "open",
  "POST /api/crosschain/preview": "open",
  "POST /api/liquidity": "open",
  "POST /api/strategies/:id/next-split": "open",
  "POST /api/strategies/:id/preview": "open",
  "POST /api/tokens/:chain/:address/check": "open",
  "POST /api/tokens/:chain/:address/refresh": "open",
  "POST /api/tokens/import": "open",
  "POST /api/tradability": "open",
  "POST /api/trade/quote": "open",
  // A preview a key could execute is refused like the execute; other scopes only look.
  "POST /api/convert/preview": (a) => (a.key.scope === "full" ? sent(a) : null),
  "POST /api/send/preview": sent,

  // Its own things. The route of the emergency stop lets a key only turn it on, and that is never made harder.
  "POST /api/baskets": "open",
  "POST /api/owner-questions": "open",
  "POST /api/settings/kill-switch": "open",

  "DELETE /api/baskets/:id": basket,
  "PUT /api/baskets/:id": first(basket, editedBasket),

  "DELETE /api/strategies/:id": strategy,
  "PATCH /api/strategies/:id": first(strategy, turnedOn),
  "POST /api/strategies": newStrategy,
  "POST /api/strategies/:id/archive": strategy,
  "POST /api/strategies/:id/close": first(strategy, closing),
  "POST /api/strategies/:id/fund": first(strategy, fund),
  "POST /api/strategies/:id/replan": applied,
  "POST /api/strategies/:id/run-now": strategy,
  "PUT /api/strategies/:id": first(strategy, editedStrategy),
  // Without a list the route takes every strategy with stocks that the key reaches.
  "POST /api/strategies/pricing-policy": ({ reach, body }) => ((body.strategyIds ?? []).every((id: string) => reach.strategy(id)) ? null : NOT_ITS_STRATEGY),

  "POST /api/runs": newRun,
  "POST /api/runs/:id/confirm": plannedRun,
  "POST /api/runs/:id/execute": plannedRun,

  "POST /api/executions/:id/cancel": buy("execution"),
  "POST /api/executions/:id/release": buy("startsAgain"),
  "POST /api/executions/:id/retry": buy("startsAgain"),
  "POST /api/executions/cancel-held": "open",
  "POST /api/executions/release-all": "open",

  // The free money of a wallet.
  "PATCH /api/wallets/:id": wallet,
  "POST /api/convert/execute": sent,
  "POST /api/deposits/simulate": spentFrom,
  "POST /api/send/execute": sent,
  "POST /api/trade/execute": spentFrom,
  "POST /api/transfer-requests": send(
    (b) => b.fromWalletId,
    (b) => ({ kind: "wallet", walletId: b.toWalletId }),
  ),

  "PATCH /api/settings": "shared",
  "PATCH /api/strategies/:id/lane-transfers": "shared", // the owner's alone, whatever the bounds
  "PATCH /api/tokens/:chain/:address": "shared",
  "POST /api/benchmarks": "shared",
  "POST /api/tokens/sync": "shared",
  "POST /api/wallets": "shared",
};

/** Refuses a write outside the bounds of the API key that asks; the owner and keys without bounds pass. */
export function assertKeyReach(app: App, req: FastifyRequest): void {
  if (req.principal?.kind !== "apikey" || req.method === "GET") return;
  const key = getKey(app.store, req.principal.keyId ?? "");
  if (!key || hasExpired(key.bounds)) throw keyEnded();
  if (!isBounded(key.bounds)) return;
  // The route's pattern, which the router matched: never the address as it was typed.
  const rule = WRITES[`${req.method} ${req.routeOptions.url}`];
  if (!rule) throw outOfBounds("An API key with bounds may not use this route");
  const { strategies } = key.bounds;
  if (strategies === null || rule === "open") return;
  if (rule === "shared") throw outOfBounds(SHARED);
  const reach = new KeyReach(app.store, key.id, strategies);
  const why = rule({ reach, store: app.store, key, params: req.params as Record<string, string>, body: req.body });
  if (why) throw outOfBounds(why);
}

/** What the asking key is held to; null for the owner and a key that may change every strategy. */
export function keyReach(app: App, req: FastifyRequest): KeyReach | null {
  if (req.principal?.kind !== "apikey") return null;
  const key = getKey(app.store, req.principal.keyId ?? "");
  if (!key || hasExpired(key.bounds)) throw keyEnded();
  return key.bounds.strategies && new KeyReach(app.store, key.id, key.bounds.strategies);
}

/** What is held, for the two routes that take all of it: of a key held to its own strategies, only what it reaches. */
export function heldBuys(app: App, req: FastifyRequest, may: "execution" | "startsAgain"): ExecutionRow[] {
  const reach = keyReach(app, req);
  return app.store.executionsByStatus(["held"]).filter((e) => reach === null || reach[may](e));
}

/** Which free wallets of the pool a strategy may be given (wallet-pool.ts): any, but for a key held to a list, as it is when one is taken. */
export const walletsFor =
  (app: App, req: FastifyRequest) =>
  (walletId: string): boolean =>
    keyReach(app, req)?.wallet(walletId) ?? true;

/** A transaction that first checks the key's bounds again: the request waited since the check before the route. */
export function keyTransaction<T>(app: App, req: FastifyRequest, write: () => T): T {
  return app.store.transaction(() => {
    assertKeyReach(app, req);
    return write();
  });
}

/** The same for a strategy that is created: it joins the strategies of a key held to a list. */
export const creationByKey = <T extends { id: string }>(app: App, req: FastifyRequest, create: () => T): T =>
  keyTransaction(app, req, () => {
    const created = create();
    if (req.principal?.keyId) joinKey(app.store, req.principal.keyId, created.id);
    return created;
  });
