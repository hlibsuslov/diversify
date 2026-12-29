import {
  CHAINS,
  formatUnits,
  NATIVE,
  normalizeAsset,
  SendGroup,
  SendGroupEstimate,
  type SendGroupEstimateItem,
  SendGroupEstimateRequest,
  type SendGroupItem,
  SendGroupRequest,
  toFloat,
} from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import type { ChainDriver, TransferFacts } from "../chains/types.ts";
import type { WalletRow } from "../db/store.ts";
import { isAllowedTransferDestination } from "../engine/address-book.ts";
import { coinText } from "../engine/coin-text.ts";
import { DEFAULT_FEE_LEVEL } from "../engine/executor.ts";
import { type AskedGroup, askedGroupOf, groupRows, sendGroupView, noteOnSend } from "../engine/send-group.ts";
import { type PlannedSend, planSend, sendTransactions, type SendAsk, type SpokenFor } from "../engine/send-planner.ts";
import { flyingOn, walletClaims } from "../engine/wallet-claims.ts";
import { CommittedShortError, queueWithdrawal } from "../engine/withdrawals.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { feeReserveOf } from "./fee-reserve.ts";
import { askedNow, assertAsAsked, walletTurn } from "./funding.ts";
import { HttpError, requireOwner, type ZodApi } from "./request.ts";
import { WITHDRAW_LIMIT } from "./routes-trading.ts";
import { assertRecipient, confirmWithdrawal } from "./withdraw-checks.ts";

/**
 * The longest a send or its estimate waits for the chain's nodes and for other work that reads this wallet's free money. Past it nothing is
 * queued and the answer says so. A healthy node answers within a second; a rate limited one asks for up to 10 (api.mainnet-beta, 2026-12-29).
 */
export const SEND_READ_MS = 12_000;

interface Checked {
  w: WalletRow;
  driver: ChainDriver;
  asks: SendAsk[];
}

function check(app: App, body: { walletId: string; to: string; items: readonly SendGroupItem[] }): Checked {
  const w = app.store.getWallet(body.walletId);
  if (!w) throw new HttpError(404, "not_found", "Wallet not found");
  if (!app.chains.enabled(w.chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[w.chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
  if (w.keySource === "contract")
    throw new HttpError(400, "contract_wallet", "A contract wallet sends its assets one by one", "Use POST /api/withdraw for each asset.");
  const driver = app.chains.get(w.chain);
  assertRecipient(driver, w, body.to);
  const asks = body.items.map(({ asset, amount }): SendAsk => {
    if (asset !== NATIVE && !driver.isValidAddress(asset)) throw new HttpError(400, "bad_asset", `Invalid token address: ${asset}`);
    return { asset: asset === NATIVE ? NATIVE : normalizeAsset(w.chain, asset), amount: amount === "max" ? "max" : BigInt(amount) };
  });
  if (new Set(asks.map((a) => a.asset)).size < asks.length) throw new HttpError(400, "duplicate_asset", "An asset is listed twice; list each one once");
  return { w, driver, asks };
}

/** What `work` finds within SEND_READ_MS, or a refusal that says nothing was sent. `work` looks at the signal right before it writes. */
async function inTime<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const late = new AbortController();
  const timer = setTimeout(
    () =>
      late.abort(
        new HttpError(
          503,
          "balances_unavailable",
          `The network's nodes did not answer within ${SEND_READ_MS / 1000} s; nothing was sent`,
          "Try again in a few seconds: the same request never sends twice. If it keeps failing, check the RPC endpoints (get_provider_status).",
        ),
      ),
    SEND_READ_MS,
  );
  try {
    return await untilAborted(late.signal, work(late.signal));
  } finally {
    clearTimeout(timer);
  }
}

function untilAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return Promise.race([work, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
}

/** The chain's side of the plan in one read, and the books' side now. No prices, no metadata: a send waits for nothing it doesn't need. */
async function readFacts(app: App, { w, driver, asks }: Checked, to: string): Promise<{ facts: Map<string, TransferFacts>; before: Map<string, bigint> }> {
  // Read before the balances and again after (spokenFor): what settles in between has left the wallet and ended its claim.
  const before = flyingOn(app.store, w.id);
  const assets = [...asks.map((a) => a.asset).filter((a) => a !== NATIVE), NATIVE];
  const read = driver.transferFacts(w.address, to, assets, DEFAULT_FEE_LEVEL, app.executor.readLanded(w.id));
  const facts = await read.catch((err: unknown) => {
    throw new HttpError(
      503,
      "balances_unavailable",
      `Couldn't read the wallet's balances right now (${errorMessage(err).slice(0, 160)}); nothing was sent`,
      "Retry in a few seconds; if it keeps failing, check get_provider_status for the RPC endpoints.",
    );
  });
  return { facts: new Map(facts.map((f) => [f.asset, f])), before };
}

function spokenFor(app: App, w: WalletRow, before: ReadonlyMap<string, bigint>): (asset: string) => SpokenFor {
  const flying = flyingOn(app.store, w.id);
  const claims = walletClaims(app.store, w.id);
  return (asset) => {
    const now = flying.get(asset) ?? 0n;
    const then = before.get(asset) ?? 0n;
    return { credited: (claims.get(asset) ?? 0n) - now, flying: then > now ? then : now };
  };
}

function refusalText(app: App, w: WalletRow, p: PlannedSend): string {
  const text = (asset: string, amount: bigint) => coinText(app.store, w.chain, asset, amount);
  switch (p.refusal?.code) {
    case "nothing_to_send":
      return p.credited > 0n ? `Nothing of it is free: ${text(p.asset, p.credited)} is credited to strategies` : "Nothing of it is free to send";
    case "not_available":
      return `Only ${text(p.asset, p.free + p.credited)} is on the wallet outside open buys and transfers; ${text(p.asset, p.free)} of it is free`;
    case "committed_funds":
      return `Only ${text(p.asset, p.free)} is free on this wallet; the rest is credited to strategies or owed to their lanes`;
    case "fee_not_free":
      return `The network fee needs ${text(NATIVE, p.feeShort)} more than is free`;
    default:
      return `It can't be sent: ${p.refusal?.detail ?? "the network refuses its transfer"}`;
  }
}

const usdOf = (app: App, w: WalletRow, asset: string, amount: bigint): number | null => {
  const decimals = asset === NATIVE ? CHAINS[w.chain].nativeDecimals : app.store.getToken(w.chain, asset)?.decimals;
  const price = app.prices.storedPrice(w.chain, asset);
  return decimals === undefined || price === null ? null : toFloat(amount, decimals) * price.usd;
};

function warningsOf(f: TransferFacts, seenShort: string | null): SendGroupEstimateItem["warnings"] {
  if (f.withheld === "changing") return [{ code: "transfer_fee", message: "The token keeps part of every transfer, and its rate is changing" }];
  if (f.withheld !== null && f.withheld !== "unknown") return [{ code: "transfer_fee", message: `The token keeps ${f.withheld.bps / 100}% of every transfer` }];
  return seenShort === null ? [] : [{ code: "transfer_tax", message: `An earlier transfer of it arrived ${seenShort}% short` }];
}

/** How much less than was sent the last measured transfer of a token from any wallet brought; null: nothing less, or none was seen. */
function seenShort(app: App, w: WalletRow, asset: string): string | null {
  const row = app.store.db
    .prepare(
      `SELECT amount_in, actual_out FROM executions WHERE kind IN ('withdraw', 'forward') AND chain = ? AND asset_in = ? AND status = 'confirmed'
       AND actual_out IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
    )
    .get(w.chain, asset) as { amount_in: string; actual_out: string } | undefined;
  if (!row || BigInt(row.actual_out) >= BigInt(row.amount_in)) return null;
  return formatUnits(((BigInt(row.amount_in) - BigInt(row.actual_out)) * 10_000n) / BigInt(row.amount_in), 2);
}

/** Seconds until the last of so many transactions is confirmed on a quiet network, and a second to get going (measured in test/send-group-speed.test.ts). */
function secondsFor(driver: ChainDriver, transactions: number, coin: boolean): number {
  // Confirmed in about 4 s, four shared ones at a time, the coin after them.
  if (driver.kind === "solana") return 4 * (Math.ceil((transactions - (coin ? 1 : 0)) / 4) + (coin ? 1 : 0));
  const blocks = Math.ceil(transactions / (driver.queuedTransfers ?? 1)) * ((CHAINS[driver.chain].blockTimeMs ?? 0) / 1000);
  // Four are prepared at a time, each in about a second: on a fast chain that is what takes long.
  return Math.ceil(Math.max(blocks, transactions / 4) + 1);
}

function estimateOf(
  app: App,
  { w, driver }: Checked,
  to: string,
  mode: "paper" | "live",
  facts: ReadonlyMap<string, TransferFacts>,
  plans: readonly PlannedSend[],
): SendGroupEstimate {
  const ready = plans.filter((p) => p.refusal === null);
  const tokens = ready.filter((p) => p.asset !== NATIVE).length;
  const coin = ready.length > tokens;
  const perTx = driver.queuedTransfers ? 1 : (driver.sweepMax ?? 1) || 1;
  const transactions = sendTransactions(tokens, coin, perTx);
  const factsOf = (p: PlannedSend) => facts.get(p.asset)!; // planSend threw without them
  const sum = (f: (p: PlannedSend) => bigint) => ready.reduce((n, p) => n + f(p), 0n);
  const rent = sum((p) => factsOf(p).rent);
  // Tokens that share a transaction share its base fee.
  const saved = driver.baseFee === undefined ? 0n : driver.baseFee * BigInt(ready.length - transactions);
  const expected = sum((p) => factsOf(p).fee) - saved + rent;
  const sentCoin = sum((p) => (p.asset === NATIVE ? p.amount : 0n));
  const { nativeSymbol: symbol, nativeDecimals: decimals } = CHAINS[w.chain];
  return {
    walletId: w.id,
    chain: w.chain,
    to: to,
    mode,
    newAddress: !isAllowedTransferDestination(app.store, w.chain, to),
    items: plans.map((p) => {
      const token = p.asset === NATIVE ? { symbol, decimals } : app.store.getToken(w.chain, p.asset);
      return {
        asset: p.asset,
        symbol: token?.symbol ?? `${p.asset.slice(0, 6)}…`,
        decimals: token?.decimals ?? 0,
        amount: p.amount.toString(),
        amountUsd: usdOf(app, w, p.asset, p.amount),
        receives: p.receives?.toString() ?? null,
        free: p.free.toString(),
        committed: p.credited.toString(),
        refusal: p.refusal && { code: p.refusal.code, message: refusalText(app, w, p), passwordHelps: p.refusal.passwordHelps },
        warnings: warningsOf(factsOf(p), p.asset === NATIVE ? null : seenShort(app, w, p.asset)),
      };
    }),
    ready: ready.length,
    fee: {
      symbol,
      decimals,
      expected: expected.toString(),
      expectedUsd: usdOf(app, w, NATIVE, expected),
      reserved: sum((p) => p.reserve).toString(),
      rent: rent.toString(),
      accountsToOpen: ready.filter((p) => factsOf(p).rent > 0n).length,
    },
    transactions,
    seconds: ready.length > 0 ? secondsFor(driver, transactions, coin) : 0,
    coinLeft: (facts.get(NATIVE)!.balance - sentCoin - expected).toString(), // the coin's facts are always read
  };
}

export function registerSendGroupRoutes(r: ZodApi, app: App): void {
  const planOf = (c: Checked, read: Awaited<ReturnType<typeof readFacts>>, mode: "paper" | "live", takeCredited: boolean): PlannedSend[] =>
    planSend({
      asks: c.asks,
      facts: read.facts,
      spoken: spokenFor(app, c.w, read.before),
      reserveOf: (fee) => feeReserveOf(c.driver, fee),
      live: mode === "live",
      takeCredited,
    });

  r.post(
    "/api/withdraw/group/estimate",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } }, schema: { body: SendGroupEstimateRequest, response: { 200: SendGroupEstimate } } },
    async (req) => {
      requireOwner(req, "sending from a wallet");
      const c = check(app, req.body);
      const mode = app.store.getSettings().tradingMode;
      const read = await inTime(() => withRpcPriority(0, () => readFacts(app, c, req.body.to)));
      return estimateOf(app, c, req.body.to, mode, read.facts, planOf(c, read, mode, false));
    },
  );

  /** The group this id already made, for the same request; another request under it is refused. */
  const repeated = (c: Checked, to: string, groupId: string): SendGroup | null => {
    const rows = groupRows(app.store, groupId);
    if (rows.length === 0) return null;
    const asked = askedGroupOf(rows)?.asked;
    const same =
      asked?.length === c.asks.length &&
      asked.every((a, i) => a.asset === c.asks[i]?.asset && a.amount === String(c.asks[i].amount)) &&
      rows.every((e) => e.walletId === c.w.id && e.toAddress !== null && normalizeAsset(c.w.chain, e.toAddress) === normalizeAsset(c.w.chain, to));
    if (!same) throw new HttpError(409, "group_differs", "This group id already sent something else", "Use a new groupId for another send.");
    return sendGroupView(app.store, groupId);
  };

  r.post(
    "/api/withdraw/group",
    { config: WITHDRAW_LIMIT, schema: { body: SendGroupRequest, response: { 200: SendGroup } } },
    async (req): Promise<SendGroup> => {
      requireOwner(req, "sending from a wallet");
      const { to, groupId } = req.body;
      const asked = askedNow(app);
      const c = check(app, req.body);
      const before = repeated(c, to, groupId);
      if (before) return before;
      const { confirmedTo } = await confirmWithdrawal(app, req, c.w, req.body);
      const group = await inTime((signal) =>
        walletTurn(c.w.id, () => {
          signal.throwIfAborted();
          // Given up, it leaves the wallet's turn at once: the next try must not wait for its reads.
          return untilAborted(
            signal,
            withRpcPriority(0, async () => {
              const read = await readFacts(app, c, to);
              // No wait from here to the write: the switches, the wallet paid to, the books and the time are looked at once more.
              signal.throwIfAborted();
              assertAsAsked(app, asked, c.w.chain, to);
              return (
                repeated(c, to, groupId) ??
                queueGroup(app, req, c, planOf(c, read, asked.mode, req.body.spendCommitted !== undefined), { mode: asked.mode, confirmedTo })
              );
            }),
          );
        }),
      );
      app.executor.wake();
      return group;
    },
  );

  r.get(
    "/api/withdraw/group/:groupId",
    { schema: { params: z.object({ groupId: z.string().min(8).max(100) }), response: { 200: SendGroup } } },
    async (req): Promise<SendGroup> => {
      requireOwner(req, "sending from a wallet");
      const group = sendGroupView(app.store, req.params.groupId);
      if (!group) throw new HttpError(404, "not_found", "Nothing was sent under this group id");
      return group;
    },
  );
}

/** Queues every asset that can go, in one write: all of them or, on any failure, none. */
function queueGroup(
  app: App,
  req: FastifyRequest<{ Body: SendGroupRequest }>,
  { w, asks }: Checked,
  plans: readonly PlannedSend[],
  { mode, confirmedTo }: { mode: "paper" | "live"; confirmedTo: boolean },
): SendGroup {
  const { to, groupId } = req.body;
  const refused: AskedGroup["refused"] = plans.flatMap((p) =>
    p.refusal ? [{ asset: p.asset, amount: p.amount.toString(), code: p.refusal.code, message: refusalText(app, w, p) }] : [],
  );
  const going = plans.filter((p) => p.refusal === null);
  const [first] = refused;
  if (going.length === 0 && first) throw new HttpError(409, first.code, first.message, "Nothing was sent. The estimate says what each asset needs.");
  try {
    app.store.transaction(() => {
      const ids = going.map((p) => {
        const { id } = queueWithdrawal(app.store, app.bus, w, {
          asset: p.asset,
          amount: p.amount.toString(),
          to,
          mode,
          groupId,
          ownersSend: true,
          confirmedTo,
          idempotencyKey: `${groupId}:${p.asset}`,
          feeReserve: p.reserve,
          ...(p.committed > 0n ? { committed: p.committed } : {}),
          ...(p.committedFee > 0n ? { committedFee: p.committedFee } : {}),
          // As in POST /api/withdraw: what strategies' coin pays toward the reserve, refunded down to the fee paid (settlement.ts).
          feeTake: { reserve: p.reserve, short: p.asset === NATIVE && p.feeShort === 0n ? (p.committed < p.reserve ? p.committed : p.reserve) : p.feeShort },
          audit: { by: req.principal?.address ?? req.principal?.kind ?? "unknown", ip: req.ip },
        });
        app.store.updateExecution(id, { usdValue: usdOf(app, w, p.asset, p.amount) });
        if (p.asset === NATIVE && asks.some((a) => a.asset === NATIVE && a.amount === "max")) noteOnSend(app.store, id, { sendMax: p.amount.toString() });
        return id;
      });
      noteOnSend(app.store, ids[0]!, { sendGroup: { asked: asks.map((a) => ({ asset: a.asset, amount: String(a.amount) })), refused } }); // `going` is not empty
    });
  } catch (err) {
    if (err instanceof CommittedShortError) throw new HttpError(409, "plan_changed", err.message, "Check the wallet's balances and try again.");
    throw err;
  }
  return sendGroupView(app.store, groupId)!; // just written
}
