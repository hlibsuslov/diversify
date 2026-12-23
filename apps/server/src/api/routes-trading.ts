import type { Store } from "../db/store.ts";
import { coinText } from "../engine/coin-text.ts";
import {
  laneCoinAddress,
  StableCoin,
  Balance,
  CHAINS,
  ChainKey,
  Deposit,
  DepositQuery,
  Execution,
  ExecutionQuery,
  ManualTrade,
  NATIVE,
  normalizeAsset,
  QuoteRequest,
  QuoteView,
  SimulateDeposit,
  Token,
  TokenImport,
  TokenPage,
  TokenPatch,
  TokenQuery,
  Wallet,
  WalletUpdate,
  Withdraw,
  WithdrawalGroup,
  WithdrawEstimate,
  WithdrawEstimateQuery,
  type ChainKey as ChainKeyT,
  trustTier,
  TrustTier,
} from "@diversify/shared";
import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { assertKeyBuyLimit, countedShareOf, isKeyCountedBuy, type KeyBuy, keyBuyOf, setKeyBuy } from "../engine/key-buys.ts";
import { committedFeeOf, committedOf, CommittedShortError, queueWithdrawal, withdrawalByKey } from "../engine/withdrawals.ts";
import { assertSameMode, keyBuyer, keyBuyUsd, walletTurn } from "./funding.ts";
import { feeReserveOf, transferFeeReserve, walletResiduals } from "./residuals.ts";
import { isBlockedAddress } from "../engine/primary-wallet.ts";
import { BOOK_KEY, addressBook } from "../engine/address-book.ts";
import { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import type { ChainDriver, SwapQuote } from "../chains/types.ts";
import { publicExecution, publicWallet, type DepositRow, type ExecutionRow, type WalletRow } from "../db/store.ts";
import { DEFAULT_FEE_LEVEL, nativeFeeReserve } from "../engine/executor.ts";
import { basketTokens } from "../engine/planner.ts";
import { settleUnspent } from "../engine/settlement.ts";
import { walletUse } from "../engine/wallet-pool.ts";
import { depositSummaries } from "../engine/deposit-summary.ts";
import { toDepositView } from "../engine/trace.ts";
import { assertNotLookalike, HttpError, isOwner, requireAdmin, requireOwner, type ZodApi } from "./request.ts";
import { assertInAddressBook } from "./routes-book.ts";
import { registerActivityRoutes } from "./routes-activity.ts";
import { registerErrorRoutes } from "./routes-errors.ts";
import { isAllowedTransferDestination } from "../engine/address-book.ts";

const Ok = z.object({ ok: z.literal(true) });
const IdParam = z.object({ id: z.string() });
const TokenParams = z.object({ chain: ChainKey, address: z.string() });
const Page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), total: z.number() });

const WITHDRAW_LIMIT = { rateLimit: { max: 30, timeWindow: "1 minute" } };
/** A failed withdrawal may be retried within a day of the owner's request; later it takes a new one. */
const WITHDRAW_RETRY_WINDOW_MS = 24 * 3_600_000;
export function registerTradingRoutes(r: ZodApi, app: App): void {
  const wallet = (id: string): WalletRow => {
    const w = app.store.getWallet(id);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found");
    return w;
  };
  const driver = (chain: ChainKeyT): ChainDriver => {
    if (!app.chains.enabled(chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
    return app.chains.get(chain);
  };
  const asset = (chain: ChainKeyT, a: string): string => {
    if (a === NATIVE) return a;
    if (!driver(chain).isValidAddress(a)) throw new HttpError(400, "bad_asset", `Invalid token address: ${a}`);
    return normalizeAsset(chain, a);
  };

  // ---------------- wallets ----------------

  r.get("/api/wallets", { schema: { response: { 200: z.array(Wallet) } } }, async () =>
    app.store.listWallets().map((w) => ({ ...publicWallet(w), use: walletUse(app.store, w) })),
  );

  // POST /api/wallets (all create modes) and POST /api/wallets/:id/reveal live in routes-keys.ts.

  r.patch("/api/wallets/:id", { schema: { params: IdParam, body: WalletUpdate, response: { 200: Wallet } } }, async (req) => {
    requireAdmin(req);
    wallet(req.params.id);
    app.store.updateWallet(req.params.id, req.body);
    return publicWallet(wallet(req.params.id));
  });

  r.delete("/api/wallets/:id", { schema: { params: IdParam, response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    const w = wallet(req.params.id);
    const busy = app.store.executionsByStatus(["signed", "submitted"]).some((e) => e.walletId === w.id);
    if (busy) throw new HttpError(409, "in_flight", "Wallet has transactions in flight; wait for them to settle");
    // A wallet of a strategy's lane holds money owed to that lane: removing it would take the credits with it.
    if (app.store.isLaneWallet(w.id))
      throw new HttpError(
        409,
        "lane_wallet",
        "This wallet is a chain of a strategy with a basket on several chains: its money and history are on it",
        "Disable the wallet instead.",
        { strategies: app.store.strategiesOnWallet(w.id).map(({ id, name }) => ({ id, name })) },
      );
    app.store.deleteWallet(w.id);
    app.bus.log("warn", "wallets", `Wallet '${w.label}' removed (${w.address})${w.hasKey ? " — its encrypted key was deleted" : ""}`);
    return { ok: true as const };
  });

  r.get("/api/wallets/:id/balances", { schema: { params: IdParam, response: { 200: z.array(Balance) } } }, async (req) => {
    const w = wallet(req.params.id);
    driver(w.chain); // a chain this server doesn't run: 400 chain_disabled
    return walletBalances(app, w);
  });

  // ---------------- tokens ----------------

  const detail = (token: Token): Token => ({ ...token, pricing: app.catalog.pricing(token) });

  /** What the owner looks at is refreshed ahead of the rest of the catalog; what an agent pages through is not. */
  const noteSeen = (req: FastifyRequest, tokens: readonly Token[]) => {
    if (isOwner(req)) app.market.noteVisible(tokens);
  };

  r.get("/api/tokens", { schema: { querystring: TokenQuery, response: { 200: TokenPage } } }, async (req) => {
    const page = app.store.queryTokens(req.query);
    noteSeen(req, page.items);
    // What each listed token's last assessment says; a token without one is simply absent (never assessed, not "unavailable").
    return { ...page, availability: app.store.tradabilitySummaries(page.items) };
  });

  r.get("/api/tokens/:chain/:address", { schema: { params: TokenParams, response: { 200: Token } } }, async (req) => {
    const token = await app.catalog.ensure(req.params.chain, asset(req.params.chain, req.params.address));
    noteSeen(req, [token]);
    return detail(token);
  });

  r.post("/api/tokens/import", { schema: { body: TokenImport, response: { 200: Token } } }, async (req) => {
    const t = await app.catalog.analyze(req.body.chain, asset(req.body.chain, req.body.address));
    app.bus.log("info", "tokens", `Imported ${t.symbol} on ${CHAINS[t.chain].name} (risk: ${t.risk?.level ?? "unknown"})`);
    return t;
  });

  r.patch("/api/tokens/:chain/:address", { schema: { params: TokenParams, body: TokenPatch, response: { 200: Token } } }, async (req) => {
    const addr = asset(req.params.chain, req.params.address);
    await app.catalog.ensure(req.params.chain, addr);
    app.store.patchToken(req.params.chain, addr, req.body);
    return app.store.getToken(req.params.chain, addr)!;
  });

  r.post("/api/tokens/:chain/:address/refresh", { schema: { params: TokenParams, response: { 200: Token } } }, async (req) =>
    detail(await app.catalog.analyze(req.params.chain, asset(req.params.chain, req.params.address))),
  );

  r.post(
    "/api/tokens/sync",
    { schema: { body: z.object({ chain: ChainKey.optional() }).default({}), response: { 200: z.object({ added: z.number() }) } } },
    async (req) => {
      const added = await app.catalog.syncLists(req.body.chain);
      // Ranks only refresh when a day old, or when the last try failed; the on-chain reads behind them can take minutes, so they run on.
      void app.catalog.syncRanks({ now: true });
      return { added };
    },
  );

  // ---------------- deposits ----------------

  const depositView = (d: DepositRow): Deposit => toDepositView(app.store, d);

  r.get("/api/deposits", { schema: { querystring: DepositQuery, response: { 200: Page(Deposit) } } }, async (req) => {
    const page = app.store.listDeposits(req.query);
    const summaries = depositSummaries(app.store, page.items);
    return { items: page.items.map((d) => ({ ...depositView(d), summary: summaries.get(d.id) })), total: page.total };
  });

  r.post("/api/deposits/simulate", { schema: { body: SimulateDeposit, response: { 200: Deposit } } }, async (req) => {
    requireAdmin(req);
    const w = wallet(req.body.walletId);
    const a = asset(w.chain, req.body.asset);
    await app.catalog.decimals(w.chain, a);
    if (w.chain === "mock") {
      const txHash = app.chains.mock.injectDeposit(w.address, a, BigInt(req.body.amount));
      await app.monitor.tick("mock");
      const row = app.store.db.prepare("SELECT id FROM deposits WHERE tx_hash = ? AND wallet_id = ?").get(txHash, w.id) as { id: string } | undefined;
      if (!row) throw new HttpError(409, "not_scanned", "The simulator deposit was not picked up (is the wallet enabled?)");
      return depositView(app.store.getDeposit(row.id)!);
    }
    return depositView(app.monitor.simulate(w, a, BigInt(req.body.amount)));
  });

  // ---------------- executions ----------------

  r.get("/api/executions", { schema: { querystring: ExecutionQuery, response: { 200: Page(Execution) } } }, async (req) => {
    const page = app.store.listExecutions(req.query);
    return { items: page.items.map(publicExecution), total: page.total };
  });

  /** What starting this again by a key counts toward the limit for buying by keys; null when it doesn't: the owner's, or not a buy. */
  const buyAgain = async (req: FastifyRequest, e: ExecutionRow | null): Promise<KeyBuy | null> => {
    const key = keyBuyer(app, req);
    if (!key || !e || !isKeyCountedBuy(e)) return null;
    const usd = await keyBuyUsd(app, e.chain, e.assetIn, BigInt(e.amountIn));
    return { ...key, usd: usd * (1 - countedShareOf(app.store, key.mode, e)) };
  };
  const transition = (id: string, from: Execution["status"][], to: Execution["status"], verb: string, buy: KeyBuy | null = null) => {
    const e = app.store.getExecution(id);
    if (!e) throw new HttpError(404, "not_found", "Execution not found");
    if (!from.includes(e.status)) throw new HttpError(409, "bad_state", `Can't ${verb} an execution that is ${e.status}`);
    // A deferred buy already gave its money back to the pot (and the pot may have spent it again): running it too would pay twice.
    if (verb === "retry" && app.store.hasReturnedCredit(id)) {
      throw new HttpError(
        409,
        "returned_to_pot",
        "This buy was deferred and its money is back in the strategy's pot; it will be bought again from there. Retrying it would spend the money twice",
      );
    }
    // Conditional on the status read above, so it can't overwrite a move the engine made in between. A cancelled batch buy gives its
    // money back to the pot in the same transaction (nothing was signed: only unsigned states can be cancelled).
    const next = app.store.transaction(() => {
      const moved = app.store.transitionExecution(id, from, {
        status: to,
        error: to === "cancelled" ? "Cancelled by operator" : null,
        nextAttemptAt: 0,
        ...(verb === "retry" ? { attempts: 0 } : {}),
      });
      if (moved && to === "pending" && (buy || keyBuyOf(moved))) setKeyBuy(app.store, id, buy);
      // Asked for by hand: the market gets a whole new window (executor.ts, marketRetry), not what was left of the last one.
      if (moved && verb === "retry") {
        app.store.db.prepare("UPDATE executions SET params = json_remove(params, '$.marketRetry') WHERE id = ?").run(id);
        return app.store.getExecution(id);
      }
      if (moved && to === "cancelled") settleUnspent(app.store, moved, "cancelled by the operator");
      return moved;
    });
    if (!next) throw new HttpError(409, "bad_state", `Can't ${verb} an execution that just changed state`);
    app.bus.publish({ type: "execution", execution: publicExecution(next) });
    app.bus.log("info", "executions", `Execution ${verb}: ${id}`);
    return publicExecution(next);
  };

  registerActivityRoutes(r, app);
  registerErrorRoutes(r, app);

  r.post("/api/executions/:id/retry", { schema: { params: IdParam, response: { 200: Execution } } }, async (req) => {
    requireAdmin(req);
    const target = app.store.getExecution(req.params.id);
    if (target?.kind === "withdraw") {
      // A withdrawal moves the owner's money out: its retry is the owner's call, within a day of the request it repeats. A
      // successful one can never be retried (only failed or skipped ones), so nothing already sent goes twice.
      requireOwner(req, "retrying a withdrawal");
      // A signed transaction may still be on chain (or land): retrying could send twice. Only one that never signed anything.
      if (target.txs.length > 0) {
        throw new HttpError(
          409,
          "signed_before",
          "A transaction of this withdrawal was signed: its outcome must be settled first",
          "Run a reconciliation (get_reconciliation) and check the transaction on an explorer.",
        );
      }
      // Its money credited to strategies went back to them when it failed: sending it now would take it without asking again.
      if (committedOf(target) || committedFeeOf(target)) {
        throw new HttpError(
          409,
          "committed_returned",
          "This withdrawal took money credited to strategies; it went back to them when the withdrawal failed",
          "Start a new withdrawal: it asks for the master password again.",
        );
      }
      if (Date.now() - Date.parse(target.createdAt) > WITHDRAW_RETRY_WINDOW_MS) {
        throw new HttpError(
          409,
          "retry_expired",
          "This withdrawal was requested more than a day ago",
          "Start a new withdrawal for what is still on the wallet.",
        );
      }
    }
    // A manual buy paid to another address moves money out, by itself or with the transfer after it; its cap was counted when it was
    // asked for: retrying either is the owner's.
    if (target?.kind === "manual_buy" && target.toAddress) requireOwner(req, "retrying a buy paid to another address");
    if (target?.kind === "forward" && app.store.buyBehind(target)?.kind === "manual_buy") {
      requireOwner(req, "retrying the transfer after a buy paid to another address");
    }
    const retryable = target && (target.status === "failed" || target.status === "skipped");
    const w = retryable && ["withdraw", "manual_buy", "forward"].includes(target.kind) ? app.store.getWallet(target.walletId) : undefined;
    const buy = retryable ? await buyAgain(req, target) : null;
    if (!target || !w) return transition(req.params.id, ["failed", "skipped"], "pending", "retry", buy);
    // What it sends was free when it was asked for; by now a strategy may own it. Checked again in the wallet's turn (ADR 0006).
    return walletTurn(w.id, async () => {
      const room = await roomOf(app, w, target.assetIn, target.kind === "withdraw" ? (target.toAddress ?? w.address) : undefined);
      if (BigInt(target.amountIn) > room.free) throw committedFunds(app.store, w.chain, room.free, target.assetIn);
      if (target.kind === "withdraw" && target.assetIn !== NATIVE && room.feeShort > 0n) throw feeNotFree(app.store, w.chain, room);
      return transition(req.params.id, ["failed", "skipped"], "pending", "retry", buy);
    });
  });
  r.post("/api/executions/:id/cancel", { schema: { params: IdParam, response: { 200: Execution } } }, async (req) => {
    requireAdmin(req);
    return transition(req.params.id, ["pending", "held", "quoted"], "cancelled", "cancel");
  });
  r.post("/api/executions/:id/release", { schema: { params: IdParam, response: { 200: Execution } } }, async (req) => {
    requireAdmin(req);
    return transition(req.params.id, ["held"], "pending", "release", await buyAgain(req, app.store.getExecution(req.params.id)));
  });
  r.post("/api/executions/release-all", { schema: { response: { 200: z.object({ count: z.number() }) } } }, async (req) => {
    requireAdmin(req);
    const held = app.store.executionsByStatus(["held"]);
    const buys = new Map<string, KeyBuy | null>();
    for (const e of held) buys.set(e.id, await buyAgain(req, e));
    // All of them or none: no await from here on.
    const usd = [...buys.values()].reduce((sum, b) => sum + (b?.usd ?? 0), 0);
    const key = keyBuyer(app, req);
    if (key && [...buys.values()].some(Boolean)) assertKeyBuyLimit(app.store, key.mode, usd);
    for (const e of held) transition(e.id, ["held"], "pending", "release", buys.get(e.id));
    return { count: held.length };
  });
  r.post("/api/executions/cancel-held", { schema: { response: { 200: z.object({ count: z.number() }) } } }, async (req) => {
    requireAdmin(req);
    const held = app.store.executionsByStatus(["held"]);
    for (const e of held) transition(e.id, ["held"], "cancelled", "cancel");
    return { count: held.length };
  });

  // ---------------- manual trading & withdrawals ----------------

  r.post("/api/trade/quote", { schema: { body: QuoteRequest, response: { 200: QuoteView } } }, async (req) => {
    const w = wallet(req.body.walletId);
    return quoteView(app, w, {
      assetIn: asset(w.chain, req.body.assetIn),
      assetOut: asset(w.chain, req.body.assetOut),
      amountIn: BigInt(req.body.amountIn),
      slippageBps: req.body.slippageBps,
      dex: req.body.dex,
      maxImpactBps: 500,
    });
  });

  r.post("/api/trade/execute", { schema: { body: ManualTrade, response: { 200: Execution } } }, async (req) => {
    requireAdmin(req);
    const w = wallet(req.body.walletId);
    const { killSwitch, tradingMode: mode } = app.store.getSettings();
    if (killSwitch) throw new HttpError(409, "kill_switch", "Emergency stop is on");
    // A recipient other than the wallet itself: the owner's choice from the address book. Requests without one are what they were.
    let to: string | null = null;
    if (req.body.to !== undefined) {
      requireOwner(req, "a manual buy paid to another address");
      if (!driver(w.chain).isValidAddress(req.body.to)) throw new HttpError(400, "bad_address", "Invalid recipient address");
      to = normalizeAsset(w.chain, req.body.to);
      assertInAddressBook(app.store, w.chain, to);
    }
    const assetIn = asset(w.chain, req.body.assetIn);
    const assetOut = asset(w.chain, req.body.assetOut);
    assertNotLookalike(w.chain, assetOut);
    const e = await walletTurn(w.id, async () => {
      // A manual buy spends the wallet's free balance only: an admin key must never swap away money credited to strategies.
      const room = await roomOf(app, w, assetIn);
      if (BigInt(req.body.amountIn) > room.free) throw committedFunds(app.store, w.chain, room.free, assetIn);
      const key = keyBuyer(app, req);
      const buy = key && { ...key, usd: await keyBuyUsd(app, w.chain, assetIn, BigInt(req.body.amountIn)) };
      assertSameMode(app, mode);
      // No await between the limit and the insert: two at once can't both take the last of it.
      if (buy) assertKeyBuyLimit(app.store, buy.mode, buy.usd);
      return app.store.insertExecution({
        kind: "manual_buy",
        mode,
        status: "pending",
        chain: w.chain,
        walletId: w.id,
        depositId: null,
        strategyId: null,
        parentId: null,
        assetIn,
        assetOut,
        amountIn: req.body.amountIn,
        toAddress: to,
        params: {
          slippageBps: req.body.slippageBps,
          dex: req.body.dex,
          maxPriceImpactBps: 1_000,
          runMode: mode,
          ...(to ? { delivery: req.body.delivery } : {}),
          ...(buy ? { apiBuy: buy } : {}),
        },
      })!;
    });
    app.bus.log("info", "trade", `Manual trade queued on ${w.label}`, { executionId: e.id });
    void app.executor.tick();
    return publicExecution(e);
  });

  r.post("/api/withdraw", { config: WITHDRAW_LIMIT, schema: { body: Withdraw, response: { 200: Execution } } }, async (req) => {
    requireAdmin(req);
    const mode = app.store.getSettings().tradingMode;
    const w = wallet(req.body.walletId);
    if (!driver(w.chain).isValidAddress(req.body.to)) throw new HttpError(400, "bad_address", "Invalid destination address");
    if (normalizeAsset(w.chain, req.body.to) === normalizeAsset(w.chain, w.address)) throw new HttpError(400, "same_wallet", "That is the same wallet");
    // Zero, burn and system addresses: what is sent there is lost.
    if (isBlockedAddress(w.chain, req.body.to))
      throw new HttpError(400, "blocked_address", "That is a zero, burn or system address: nothing can be sent there");
    if (!isAllowedTransferDestination(app.store, w.chain, req.body.to)) {
      const confirm = req.body.confirmNewAddress;
      if (!confirm) {
        throw new HttpError(
          400,
          "not_in_address_book",
          `${req.body.to} is neither in the address book nor one of your wallets on ${CHAINS[w.chain].name}`,
          "Confirm the new address with the master password (confirmNewAddress), or add it to the address book first.",
        );
      }
      // A new recipient takes what adding it to the address book takes: the master password, so a stolen session can't send out.
      await app.passwords.check(
        req,
        () => app.vault.verifyPassword(confirm.password),
        (err) => {
          app.bus.log("warn", "withdraw", "Withdrawal to a new address refused: wrong master password");
          return new HttpError(403, "bad_password", err instanceof Error ? err.message : "Wrong master password");
        },
      );
      if (confirm.saveAs) {
        const address = normalizeAsset(w.chain, req.body.to);
        const book = addressBook(app.store);
        if (!book.some((e) => e.chain === w.chain && e.address === address)) {
          app.store.setKv(BOOK_KEY, [...book, { id: randomUUID(), chain: w.chain, address, label: confirm.saveAs, createdAt: new Date().toISOString() }]);
          app.bus.log("warn", "address-book", `Address added to the book: ${confirm.saveAs} ${address} (${CHAINS[w.chain].name})`);
        }
      }
      app.bus.log("warn", "withdraw", `Withdrawal to a new address confirmed by the owner: ${req.body.to}`, { walletId: w.id });
    }
    // Money credited to strategies or owed to lanes (ADR 0006): the owner's session and the master password, checked before anything.
    const spendCommitted = req.body.spendCommitted;
    if (spendCommitted) {
      requireOwner(req, "withdrawing money credited to strategies");
      // What the vault says stays in the log: the caller learns only that the password was not accepted.
      await app.passwords.check(
        req,
        () => app.vault.verifyPassword(spendCommitted.password),
        (err) => {
          app.bus.log("warn", "withdraw", "Withdrawal of money credited to strategies refused: wrong master password", {
            walletId: w.id,
            error: err instanceof Error ? err.message : String(err),
          });
          return new HttpError(403, "bad_password", "Wrong master password");
        },
      );
    }
    const a = asset(w.chain, req.body.asset);
    const amount = BigInt(req.body.amount);
    const created = await walletTurn(w.id, async () => {
      // The same request again returns what it created, before the balance it already took is counted against it.
      const again = req.body.idempotencyKey ? withdrawalByKey(app.store, w.id, req.body.idempotencyKey) : null;
      if (again) return again;
      // Read inside the wallet's turn: what another withdrawal of this wallet queued meanwhile is counted.
      const room = await roomOf(app, w, a, req.body.to);
      assertSameMode(app, mode);
      const coin = a === NATIVE;
      // The coin pays its own fee: what the free part can't pay of it is taken from strategies' coin with the amount. A token's fee is
      // paid in coin too, taken apart (committedFee).
      const committed = amount > room.free ? amount - room.free + (coin ? room.feeShort : 0n) : 0n;
      const committedFee = coin ? 0n : room.feeShort;
      if (committed > 0n) {
        if (committed > room.credited) {
          throw new HttpError(
            409,
            "not_available",
            `Only ${coinText(app.store, w.chain, a, room.free + room.credited)} is on the wallet outside open buys and transfers; ${coinText(app.store, w.chain, a, room.free)} of it is free`,
            "Wait for the open operations to settle, or send less.",
          );
        }
        if (!spendCommitted) throw committedFunds(app.store, w.chain, room.free, a);
      }
      if (committedFee > 0n) {
        if (!spendCommitted) throw feeNotFree(app.store, w.chain, room);
        if (committedFee > room.feeCredited) {
          throw new HttpError(
            409,
            "not_available",
            `The network fee needs ${coinText(app.store, w.chain, NATIVE, room.feeShort)} more than is free, and only ${coinText(app.store, w.chain, NATIVE, room.feeCredited)} is on the wallet outside open operations`,
            "Top up the wallet's coin, or wait for the open operations to settle.",
          );
        }
      }
      if (committed > 0n || committedFee > 0n) {
        if (mode !== "live") {
          throw new HttpError(
            409,
            "paper_mode",
            "A paper withdrawal can't take money credited to strategies: it would leave the books without money the wallet still holds",
            `Send at most the free ${coinText(app.store, w.chain, a, room.free)}.`,
          );
        }
      }
      try {
        const queued = queueWithdrawal(app.store, app.bus, w, {
          asset: a,
          amount: req.body.amount,
          to: req.body.to,
          mode,
          feeReserve: room.feeReserve,
          ...(req.body.idempotencyKey ? { idempotencyKey: req.body.idempotencyKey } : {}),
          ...(req.body.groupId ? { groupId: req.body.groupId } : {}),
          ...(committed > 0n ? { committed } : {}),
          ...(committedFee > 0n ? { committedFee } : {}),
          // What strategies' coin paid toward the fee reserve, refunded down to the fee paid once it is mined (settlement.ts). The coin
          // past its free part pays the whole reserve when the free part covered it (committed = amount − (free − reserve)).
          feeTake: {
            reserve: room.feeReserve,
            short: coin && room.feeShort === 0n ? (committed < room.feeReserve ? committed : room.feeReserve) : room.feeShort,
          },
          audit: { by: req.principal?.address ?? req.principal?.kind ?? "unknown", ip: req.ip },
        });
        return queued.id;
      } catch (err) {
        if (err instanceof CommittedShortError) throw new HttpError(409, "plan_changed", err.message, "Check the wallet's balances and try again.");
        throw err;
      }
    });
    const e = app.store.getExecution(created)!;
    void app.executor.tick();
    return publicExecution(e);
  });

  // Withdrawals sent together, as one operation: each asset's transfer, how many went through, which can be retried.
  r.get(
    "/api/withdrawals/:groupId",
    { schema: { params: z.object({ groupId: z.string().min(8).max(100) }), response: { 200: WithdrawalGroup } } },
    async (req) => {
      const rows = app.store.db
        .prepare("SELECT id FROM executions WHERE kind = 'withdraw' AND json_extract(params, '$.groupId') = ? ORDER BY created_at")
        .all(req.params.groupId) as { id: string }[];
      if (!rows.length) throw new HttpError(404, "not_found", "No withdrawal with this group id", "Withdrawals are grouped when sent together from the panel.");
      const items = rows.map((r) => publicExecution(app.store.getExecution(r.id)!));
      const count = (f: (e: (typeof items)[number]) => boolean) => items.filter(f).length;
      return {
        groupId: req.params.groupId,
        total: items.length,
        transferred: count((e) => e.status === "confirmed"),
        inFlight: count((e) => e.status === "signed" || e.status === "submitted" || e.status === "simulated"),
        failed: count((e) => e.status === "failed" || e.status === "cancelled"),
        waiting: count((e) => e.status === "pending" || e.status === "quoted" || e.status === "held"),
        items,
      };
    },
  );

  // The Send dialog's fee line and Max: the same fee and reserve the executor uses when it prepares the withdrawal.
  r.get(
    "/api/wallets/:id/withdraw-estimate",
    { schema: { params: IdParam, querystring: WithdrawEstimateQuery, response: { 200: WithdrawEstimate } } },
    async (req) => {
      requireAdmin(req);
      const w = wallet(req.params.id);
      if (w.keySource === "contract") throw new HttpError(400, "contract_wallet", "A contract wallet's operator pays its network fees");
      const d = driver(w.chain);
      const a = asset(w.chain, req.query.asset);
      const to = req.query.to ?? w.address;
      if (!d.isValidAddress(to)) throw new HttpError(400, "bad_address", "Invalid destination address");
      let balance: bigint;
      let estimate: { fee: bigint; reserve: bigint };
      try {
        [balance, estimate] = await Promise.all([
          d.getBalance(w.address, a),
          a === NATIVE
            ? nativeFeeReserve(d, w.address, to, DEFAULT_FEE_LEVEL)
            : d.estimateTransferFee(w.address, a, to, DEFAULT_FEE_LEVEL).then((e) => ({ fee: e.fee, reserve: feeReserveOf(d, e) })),
        ]);
      } catch (err) {
        throw new HttpError(502, "no_estimate", `Can't estimate the network fee: ${(err as Error).message}`);
      }
      const kept = a === NATIVE ? estimate.reserve : 0n;
      const max = balance > kept ? balance - kept : 0n;
      return {
        asset: a,
        balance: balance.toString(),
        fee: estimate.fee.toString(),
        feeUsd: await app.prices.valueUsd(w.chain, NATIVE, estimate.fee).catch(() => null),
        max: max.toString(),
        reserve: estimate.reserve.toString(),
      };
    },
  );
}

/**
 * What a withdrawal or a manual buy of `asset` may take from a wallet now: `free` (no strategy's credit, open buy or transfer claims
 * it, never below zero) and `credited`, the wallet's open credits of it that the owner may take on top with the master password
 * (ADR 0006), no more than the balance outside open operations holds. A withdrawal (`to` given) pays its network fee in the chain's
 * coin: what the engine keeps for that fee comes out of the free coin, never out of strategies' money unless the owner takes it.
 * `feeShort` is the part of the fee the free coin can't pay, `feeCredited` the strategies' coin that could (for the coin itself, the
 * same as `credited`).
 */
export async function roomOf(
  app: App,
  w: WalletRow,
  asset: string,
  to?: string,
): Promise<{ free: bigint; credited: bigint; feeShort: bigint; feeCredited: bigint; feeReserve: bigint }> {
  const rows = (await walletResiduals(app, w, [asset])).assets;
  const part = (a: string) => {
    const row = rows.find((r) => r.asset === a);
    if (!row) return { raw: 0n, credited: 0n };
    const raw = BigInt(row.free) > 0n ? BigInt(row.free) : 0n;
    const outside = BigInt(row.balance) - BigInt(row.inFlight) - raw;
    const claimed = BigInt(row.claimedByPots);
    return { raw, credited: outside < 0n ? 0n : claimed < outside ? claimed : outside };
  };
  const own = part(asset);
  const coin = asset === NATIVE ? own : part(NATIVE);
  const reserve = to === undefined ? 0n : await transferFeeReserve(app, w, asset, to);
  const feeShort = reserve > coin.raw ? reserve - coin.raw : 0n;
  const free = asset === NATIVE ? (own.raw > reserve ? own.raw - reserve : 0n) : own.raw;
  return { free, credited: own.credited, feeShort, feeCredited: coin.credited, feeReserve: reserve };
}

const feeNotFree = (store: Store, chain: ChainKey, room: { feeShort: bigint }): HttpError =>
  new HttpError(
    409,
    "fee_not_free",
    `The network fee needs ${coinText(store, chain, NATIVE, room.feeShort)} more than is free on this wallet; the rest of the coin is credited to strategies`,
    "Top up the wallet's coin, or (owner, live mode) confirm paying the fee from strategies' coin with the master password (spendCommitted).",
  );

const committedFunds = (store: Store, chain: ChainKey, free: bigint, asset: string): HttpError =>
  new HttpError(
    409,
    "committed_funds",
    `Only ${coinText(store, chain, asset, free)} is free on this wallet; the rest is credited to strategies or owed to their lanes`,
    "Send at most the free amount, or (owner, live mode) confirm taking the rest with the master password (spendCommitted).",
  );

export async function quoteView(
  app: App,
  w: WalletRow,
  q: { assetIn: string; assetOut: string; amountIn: bigint; slippageBps: number; dex: string; maxImpactBps: number },
): Promise<QuoteView> {
  return (await quoteWithView(app, w, q)).view;
}

/** A quote as the API shows it, with the driver's quote itself (what the executor's checks run on). */
export async function quoteWithView(
  app: App,
  w: WalletRow,
  q: { assetIn: string; assetOut: string; amountIn: bigint; slippageBps: number; dex: string; maxImpactBps: number },
): Promise<{ quote: SwapQuote; view: QuoteView }> {
  if (q.amountIn <= 0n) throw new HttpError(400, "bad_amount", "Amount must be above zero");
  const d = app.chains.get(w.chain);
  let quote: SwapQuote;
  try {
    quote = await d.quote({
      assetIn: q.assetIn,
      assetOut: q.assetOut,
      amountIn: q.amountIn,
      slippageBps: q.slippageBps,
      wallet: w.address,
      dexes: q.dex === "auto" ? undefined : [q.dex as SwapQuote["dex"]],
    });
  } catch (err) {
    throw new HttpError(422, "no_quote", `No quote: ${(err as Error).message}`);
  }
  const token = await app.catalog.ensure(w.chain, q.assetOut).catch(() => null);
  const warnings: string[] = [];
  if (quote.priceImpactBps !== null && quote.priceImpactBps > q.maxImpactBps)
    warnings.push(`Price impact ${(quote.priceImpactBps / 100).toFixed(2)}% is above the ${(q.maxImpactBps / 100).toFixed(2)}% limit`);
  if (quote.priceImpactBps === null) warnings.push("Price impact unknown");
  // Token risk is the owner's call; only thin liquidity is worth a warning here.
  const liq = quote.liquidityUsd ?? token?.market?.liquidityUsd ?? null;
  if (liq !== null && liq < 10_000) warnings.push(`Thin liquidity ($${Math.round(liq).toLocaleString("en-US")}): large buys may move the price`);
  if (app.store.getSettings().tradingMode === "paper") warnings.push("Paper mode: nothing will be sent on-chain");
  const view: QuoteView = {
    dex: quote.dex,
    route: quote.route,
    amountIn: quote.amountIn.toString(),
    expectedOut: quote.expectedOut.toString(),
    minOut: quote.minOut.toString(),
    priceImpactBps: quote.priceImpactBps,
    liquidityUsd: quote.liquidityUsd ?? token?.market?.liquidityUsd ?? null,
    gasEstimate: quote.gasEstimate?.toString() ?? null,
    usdValueIn: await app.prices.valueUsd(w.chain, q.assetIn, q.amountIn).catch(() => null),
    warnings,
  };
  return { quote, view };
}

export type { ExecutionRow };

/**
 * What a wallet holds: the assets its strategies buy or pay with, what it ever received or bought, and (where the chain reads it in
 * one go) every token it holds. A balance that can't be read is an error for the whole answer (503 balances_unavailable), never a
 * missing row or a zero: a busy RPC is not an empty wallet.
 */
export async function walletBalances(app: App, w: WalletRow, extra: readonly string[] = []): Promise<z.infer<typeof Balance>[]> {
  const d = app.chains.get(w.chain);
  // `extra`: assets the caller asks about that the wallet may hold without the engine knowing them (a token sent to it from outside).
  const assets = new Set<string>([NATIVE, ...extra]);
  for (const s of app.store.strategiesOnWallet(w.id)) {
    // This wallet's chain only: a strategy with lanes has tokens on others, with wallets there.
    for (const t of basketTokens(app.store, s, w.chain)) assets.add(t);
    if (s.walletId === w.id) {
      for (const t of s.triggerAssets) if (t !== "*") assets.add(normalizeAsset(w.chain, t));
    } else {
      // A lane's wallet takes USDT and USDC.
      for (const coin of StableCoin.options) assets.add(laneCoinAddress(w.chain, coin) ?? NATIVE);
    }
  }
  const seen = app.store.db
    .prepare(
      "SELECT DISTINCT asset FROM deposits WHERE wallet_id = ? UNION SELECT DISTINCT asset_out FROM executions WHERE wallet_id = ? AND asset_out IS NOT NULL",
    )
    .all(w.id, w.id) as { asset: string }[];
  for (const row of seen) assets.add(row.asset);

  const unavailable = (detail: string): never => {
    throw new HttpError(
      503,
      "balances_unavailable",
      `Couldn't read the wallet's balances right now (${detail.slice(0, 160)}); nothing is shown rather than a wrong zero`,
      "Retry in a few seconds; if it keeps failing, check get_provider_status for the RPC endpoints.",
    );
  };
  const amounts = new Map<string, bigint>();
  if (d.getWalletBalances) {
    // One consistent read (Solana: the coin and the token accounts of both token programs) instead of a request per asset.
    const held = await d.getWalletBalances(w.address).catch((err: unknown) => unavailable(errorMessage(err)));
    for (const [asset, amount] of held) {
      if (amount > 0n) assets.add(normalizeAsset(w.chain, asset));
      amounts.set(normalizeAsset(w.chain, asset), amount);
    }
    for (const a of assets) if (!amounts.has(a)) amounts.set(a, 0n);
  } else {
    // Per asset, a few at a time: a burst of parallel reads is what rate limits answer with 429.
    const list = [...assets];
    for (let i = 0; i < list.length; i += 3) {
      const part = list.slice(i, i + 3);
      const read = await Promise.allSettled(part.map((a) => d.getBalance(w.address, a)));
      read.forEach((r, j) => {
        if (r.status === "rejected") unavailable(`${part[j]}: ${errorMessage(r.reason)}`);
        else amounts.set(part[j]!, r.value);
      });
    }
  }
  const out: z.infer<typeof Balance>[] = [];
  for (const [asset, amount] of amounts) {
    if (asset !== NATIVE && amount === 0n) continue;
    // Metadata of a token found on the wallet but not yet in the catalog: read once; if it can't be, the row still shows the amount.
    const decimals = await app.catalog.decimals(w.chain, asset).catch(() => null);
    out.push({
      asset,
      symbol: await app.catalog.symbol(w.chain, asset),
      decimals: decimals ?? 0,
      amount: amount.toString(),
      usdValue: decimals === null ? null : await app.prices.valueUsd(w.chain, asset, amount).catch(() => null),
    });
  }
  // The coin first, tokens something vouches for next, and last what nothing does: anyone can send a look-alike to an address.
  const place = (asset: string) => {
    if (asset === NATIVE) return 0;
    const token = app.store.getToken(w.chain, asset);
    return token && trustTier(token) !== TrustTier.unverified ? 1 : 2;
  };
  return out
    .map((b) => ({ b, at: place(b.asset) }))
    .sort((x, y) => x.at - y.at)
    .map((x) => x.b);
}
