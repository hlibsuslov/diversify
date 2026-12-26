import { coinText } from "../engine/coin-text.ts";
import {
  CHAINS,
  NATIVE,
  normalizeAsset,
  SendExecuteRequest,
  SendPreview,
  SendPreviewRequest,
  SendResult,
  type ConvertRecipient,
  type SendConfirmation,
} from "@diversify/shared";
import type { App } from "../app.ts";
import { publicExecution, type ExecutionRow, type WalletRow } from "../db/store.ts";
import {
  CONVERT_FEE_HEADROOM,
  CONVERT_PLAN_TTL_MS,
  groupExecutions,
  planHolds,
  previewedAt,
  resolveRecipient,
  signPlan,
  type ResolvedRecipient,
} from "../engine/convert.ts";
import { DEFAULT_FEE_LEVEL } from "../engine/executor.ts";
import { assertKeyBuyLimit, buyProblem, fundsStrategy, KeyBuyLimitError } from "../engine/key-buys.ts";
import {
  assertKeySendLimit,
  keyOperationId,
  keySendLimit,
  keySendOf,
  KeySendLimitError,
  requestPrint,
  sendProblem,
  tightestSendLimit,
} from "../engine/key-sends.ts";
import { queueWithdrawal } from "../engine/withdrawals.ts";
import { inAddressBook, isOwnWallet } from "../engine/address-book.ts";
import { asHttp, modeOf, spendersNote } from "./convert-preview.ts";
import { recipientsNow, walletTurn } from "./funding.ts";
import { keyTransaction } from "./key-reach.ts";
import { HttpError, requireSender, type ZodApi } from "./request.ts";
import { roomOf } from "./routes-trading.ts";

/**
 * Sending an asset with a `full` API key (ADR 0009). The owner's own dialog keeps using /api/withdraw, which no key may call: it can
 * confirm a new address and take strategies' money, and neither exists here.
 *
 *   POST /api/send/preview  amount, recipient, fee, what stays free, the cap; and, when nothing blocks it, a confirmation. Nothing moves.
 *   POST /api/send/execute  that confirmation, unchanged, with an idempotency key; checked again in the wallet's turn, then queued as an
 *                           ordinary withdrawal in the same transaction as the cap and the audit row.
 */

const LIMIT = { rateLimit: { max: 30, timeWindow: "1 minute" } };
const EMPTY_WALLET_NOTE = "Pick a smaller amount, or another wallet (list_wallet_residuals shows what is free).";

/** What this idempotency key created, a conversion included: one key never stands for two requests. */
function sendByOperation(app: App, groupId: string): ExecutionRow | null {
  return groupExecutions(app.store, groupId)[0] ?? null;
}

/** What the hash vouches for. Bound to the key: another key can't execute this one's preview. */
const planParts = (keyId: string, c: Omit<SendConfirmation, "planHash">): unknown[] => [
  "send",
  keyId,
  c.walletId,
  c.asset,
  c.amount,
  c.recipient,
  c.to,
  c.mode,
  c.maxFeeNative,
  c.expiresAt,
];

export type AllowedRecipient = ResolvedRecipient & { kind: "self" | "primary" | "own_wallet" | "address_book" };

/** Where a key may send: the owner's wallets and the address book. A non-custodial vault only when the owner put it in the book. */
export function keyRecipient(app: App, w: WalletRow, to: ConvertRecipient): AllowedRecipient {
  let r: ResolvedRecipient;
  try {
    r = resolveRecipient(app.store, w, to, (a) => app.chains.get(w.chain).isValidAddress(a));
  } catch (err) {
    return asHttp(err);
  }
  // Judged by the address, not by how it was named: the primary wallet may be a vault, or a wallet removed since.
  const vault = app.store.listWallets().some((x) => x.chain === w.chain && x.keySource === "contract" && normalizeAsset(w.chain, x.address) === r.address);
  if (!r.same && !inAddressBook(app.store, w.chain, r.address) && (vault || !isOwnWallet(app.store, w.chain, r.address))) {
    throw new HttpError(
      403,
      "not_in_address_book",
      `${r.address} is neither in the address book nor one of the owner's wallets on ${CHAINS[w.chain].name}`,
      "An API key can't add an address: the owner adds it to the address book in the panel, or sends it there.",
    );
  }
  return r as AllowedRecipient;
}

/** A key never moves money out of a non-custodial vault. */
export function keySource(app: App, walletId: string): WalletRow {
  const w = app.store.getWallet(walletId);
  if (!w) throw new HttpError(404, "not_found", "Wallet not found", "List wallets (list_wallets) for valid ids.");
  if (!app.chains.enabled(w.chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[w.chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
  if (w.keySource === "contract") throw new HttpError(403, "owner_required", "A non-custodial vault's money is the owner's alone to move");
  return w;
}

export function limitAsHttp(err: unknown): never {
  if (err instanceof KeySendLimitError) throw new HttpError(409, err.code, err.message, err.nextAction);
  throw err;
}

/** The audit row of a key's send, which Telegram passes on. Written in the transaction that queues it. */
export function auditKeySend(
  app: App,
  s: {
    keyId: string;
    keyName: string;
    w: WalletRow;
    to: ResolvedRecipient;
    groupId: string;
    executionIds: string[];
    usd: number;
    mode: "paper" | "live";
  },
): void {
  const limit = keySendLimit(app.store, s.mode);
  app.bus.log("warn", "withdraw.apikey", `API key '${s.keyName}' sends from ${s.w.label} to ${s.to.label ?? s.to.address}`, {
    keyId: s.keyId,
    keyName: s.keyName,
    walletId: s.w.id,
    executionIds: s.executionIds,
    groupId: s.groupId,
    to: s.to.address,
    recipient: s.to.label,
    mode: s.mode,
    usd: s.usd,
    usedUsd: limit.usedUsd,
    dailyUsd: limit.dailyUsd,
  });
}

async function planSend(app: App, keyId: string, w: WalletRow, req: Pick<SendPreviewRequest, "asset" | "amount" | "to">) {
  const { chain } = w;
  const d = app.chains.get(chain);
  if (req.asset !== NATIVE && !d.isValidAddress(req.asset)) {
    throw new HttpError(400, "bad_asset", "Invalid token address for this network", 'Pick the asset from list_wallet_residuals, or use "native".');
  }
  const asset = normalizeAsset(chain, req.asset);
  const to = keyRecipient(app, w, req.to);
  if (to.same) throw new HttpError(400, "same_wallet", "That is the same wallet");

  const mode = modeOf(app);
  const room = await roomOf(app, w, asset, to.address);
  const amount = req.amount === "max" ? room.free : BigInt(req.amount);
  const { fee } = await d.estimateTransferFee(w.address, asset, to.address, DEFAULT_FEE_LEVEL).catch((err: unknown) => {
    throw new HttpError(502, "no_estimate", `Can't estimate the network fee: ${err instanceof Error ? err.message : String(err)}`);
  });
  const amountUsd = await app.prices.limitValueUsd(chain, asset, amount).catch(() => null);
  const feeUsd = await app.prices.limitValueUsd(chain, NATIVE, fee).catch(() => null);
  const limit = tightestSendLimit(app.store, keyId, mode);

  const blockers: { code: string; message: string; nextAction: string }[] = [];
  const block = (code: string, message: string, nextAction: string) => blockers.push({ code, message, nextAction });
  const signs = chain === "mock" || mode === "live";
  if (app.store.getSettings().killSwitch)
    block("kill_switch", "The emergency stop is on: API keys send nothing", "The owner turns it off, then preview again.");
  if (signs && !app.vault.unlocked) block("vault_locked", "The vault is locked: the transfer can't be signed", "The owner unlocks the vault in the panel.");
  if (!w.enabled) block("wallet_disabled", "The wallet is disabled", "The owner enables the wallet.");
  if (!w.hasKey) block("watch_only", "This wallet is watch-only: nothing can be sent from it", "Pick a wallet with a key.");
  if (amount <= 0n || amount > room.free) {
    block(
      "committed_funds",
      `Only ${coinText(app.store, chain, asset, room.free)} are free on this wallet; the rest belongs to strategies or open operations`,
      EMPTY_WALLET_NOTE,
    );
  }
  if (asset !== NATIVE && room.feeShort > 0n) {
    block("fee_not_free", `The network fee needs ${coinText(app.store, chain, NATIVE, room.feeShort)} more than is free`, "Top up the wallet's coin.");
  }
  if (amountUsd === null || feeUsd === null) {
    block("price_unknown", "No current USD price for this asset or its network fee: the daily limit can't be checked", "The owner sends it from the panel.");
  } else {
    const over = sendProblem(app.store, keyId, mode, amountUsd + feeUsd);
    if (over) block("send_limit", over, new KeySendLimitError().nextAction);
    const overBuys = fundsStrategy(app.store, keyId, chain, to.address, asset, amount) && buyProblem(app.store, { keyId, mode }, amountUsd);
    if (overBuys) block("buy_limit", overBuys, new KeyBuyLimitError(overBuys).nextAction);
  }
  return { asset, to, mode, signs, room, amount, fee, amountUsd, feeUsd, limit, blockers };
}

export function registerSendRoutes(r: ZodApi, app: App): void {
  r.post("/api/send/preview", { config: LIMIT, schema: { body: SendPreviewRequest, response: { 200: SendPreview } } }, async (req) => {
    const { keyId } = requireSender(req);
    const w = keySource(app, req.body.walletId);
    const p = await planSend(app, keyId, w, req.body);
    const [symbol, decimals] = await Promise.all([app.catalog.symbol(w.chain, p.asset), app.catalog.decimals(w.chain, p.asset)]);
    const expiresAt = new Date(Date.now() + CONVERT_PLAN_TTL_MS).toISOString();
    const ready = p.blockers.length === 0;
    const plan = {
      walletId: w.id,
      asset: p.asset,
      amount: p.amount.toString(),
      recipient: p.to.address,
      to: req.body.to,
      mode: p.mode,
      maxFeeNative: BigInt(Math.ceil(Number(p.fee) * CONVERT_FEE_HEADROOM)).toString(),
      expiresAt,
    };
    const spenders = p.to.walletId ? spendersNote(app, p.to.walletId, w.chain, p.asset) : null;
    return {
      walletId: w.id,
      walletLabel: w.label,
      chain: w.chain,
      mode: p.mode,
      signs: p.signs,
      asset: p.asset,
      symbol,
      decimals,
      amount: plan.amount,
      amountUsd: p.amountUsd,
      recipient: { kind: p.to.kind as "primary" | "own_wallet" | "address_book", address: p.to.address, label: p.to.label, walletId: p.to.walletId },
      feeNative: p.fee.toString(),
      feeSymbol: CHAINS[w.chain].nativeSymbol,
      feeUsd: p.feeUsd,
      free: p.room.free.toString(),
      freeAfter: (p.room.free > p.amount ? p.room.free - p.amount : 0n).toString(),
      limit: p.limit,
      warnings: spenders ? [spenders] : [],
      ready,
      blockers: p.blockers,
      confirmation: ready ? { ...plan, planHash: signPlan(planParts(keyId, plan)) } : null,
      expiresAt,
    };
  });

  r.post("/api/send/execute", { config: LIMIT, schema: { body: SendExecuteRequest, response: { 200: SendResult } } }, async (req) => {
    const { keyId, keyName } = requireSender(req);
    const assertKept = recipientsNow(app);
    const { idempotencyKey, confirm: _confirm, acknowledgeLive, planHash, ...plan } = req.body;
    const w = keySource(app, plan.walletId);
    const groupId = keyOperationId(keyId, idempotencyKey);
    const request = requestPrint([w.id, plan.asset, plan.amount, plan.recipient]);
    const answer = (e: ExecutionRow, repeated: boolean) => ({
      groupId,
      repeated,
      execution: publicExecution(e),
      limit: tightestSendLimit(app.store, keyId, plan.mode),
    });

    // The same send again (a retry after a timeout), even with a plan that has expired since: what it created, nothing new.
    const existing = (): ExecutionRow | null => {
      const e = sendByOperation(app, groupId);
      if (e && keySendOf(e)?.request !== request) {
        throw new HttpError(409, "idempotency_conflict", "That idempotency key was used for a different send", "Use a new idempotency key for a new send.");
      }
      return e;
    };
    const again = existing();
    if (again) return answer(again, true);

    if (!planHolds(planHash, planParts(keyId, plan))) {
      throw new HttpError(
        409,
        "plan_mismatch",
        "This is not the send that was previewed",
        "Preview again and pass the confirmation exactly as it is returned.",
      );
    }
    if (Date.parse(plan.expiresAt) <= Date.now()) throw new HttpError(409, "plan_expired", "The preview has expired", "Preview again.");
    if (plan.mode === "live" && acknowledgeLive !== true) {
      throw new HttpError(409, "live_not_acknowledged", "This moves real funds (live mode)", "Confirm again with acknowledgeLive: true.");
    }

    const queued = await walletTurn(w.id, async () => {
      const ahead = existing();
      if (ahead) return { id: ahead.id, repeated: true };
      const changed = (why: string): never => {
        throw new HttpError(409, "plan_changed", `The previewed send no longer holds: ${why}`, "Preview again.");
      };
      const now = await planSend(app, keyId, w, { asset: plan.asset, amount: plan.amount, to: plan.to });
      if (now.to.address !== plan.recipient) changed("the recipient is now a different address");
      if (now.mode !== plan.mode) changed(`trading mode is now ${now.mode}`);
      const [blocker] = now.blockers;
      if (blocker) throw new HttpError(blocker.code === "vault_locked" ? 423 : 409, blocker.code, blocker.message, blocker.nextAction);
      if (now.fee > BigInt(plan.maxFeeNative))
        changed(
          `the network fee rose to ${coinText(app.store, w.chain, NATIVE, now.fee)}, over the previewed ceiling of ${coinText(app.store, w.chain, NATIVE, plan.maxFeeNative)}`,
        );
      const usd = now.amountUsd! + now.feeUsd!;
      try {
        // One transaction: the cap is read, the withdrawal queued and the audit row written together, or none of it.
        return keyTransaction(app, req, () => {
          const raced = existing();
          if (raced) return { id: raced.id, repeated: true };
          assertKept([now.to.address], w.chain, previewedAt(plan.expiresAt));
          assertKeySendLimit(app.store, keyId, plan.mode, usd);
          // It becomes a strategy's deposit: a funding, so it counts toward the limit for buying as well.
          const funds = fundsStrategy(app.store, keyId, w.chain, now.to.address, now.asset, BigInt(plan.amount));
          const keyBuy = funds ? { keyId, usd: now.amountUsd!, mode: plan.mode } : undefined;
          if (keyBuy) assertKeyBuyLimit(app.store, keyBuy, keyBuy.usd);
          const q = queueWithdrawal(app.store, app.bus, w, {
            asset: now.asset,
            amount: plan.amount,
            to: now.to.address,
            idempotencyKey: groupId,
            groupId,
            mode: plan.mode,
            feeReserve: now.room.feeReserve,
            keySend: { keyId, usd, request },
            ...(keyBuy ? { keyBuy } : {}),
          });
          auditKeySend(app, { keyId, keyName, w, to: now.to, groupId, executionIds: [q.id], usd, mode: plan.mode });
          return { id: q.id, repeated: false };
        });
      } catch (err) {
        return limitAsHttp(err);
      }
    });
    void app.executor.tick();
    return answer(app.store.getExecution(queued.id)!, queued.repeated);
  });
}
