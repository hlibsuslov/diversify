import { coinText } from "../engine/coin-text.ts";
import {
  CHAINS,
  NATIVE,
  normalizeAsset,
  type BuyCheck,
  type ChainKey,
  type ConvertLeg,
  type ConvertPreview,
  type ConvertRecipient,
  type ConvertRequest,
} from "@diversify/shared";
import type { App } from "../app.ts";
import type { WalletRow } from "../db/store.ts";
import { checkFee, checkQuote } from "../engine/buy-checks.ts";
import {
  CONVERT_FEE_HEADROOM,
  CONVERT_MAX_PREMIUM_PCT,
  CONVERT_PLAN_TTL_MS,
  ConvertError,
  planHashOf,
  resolveRecipient,
  type ResolvedRecipient,
} from "../engine/convert.ts";
import { DEFAULT_FEE_LEVEL } from "../engine/executor.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { assertNotLookalike, HttpError } from "./request.ts";
import { feeReserveOf } from "./fee-reserve.ts";
import { signedFreeOf, walletResiduals } from "../engine/residuals.ts";
import { quoteWithView } from "./trade-quote.ts";

/**
 * The plan of a conversion, read-only: for each selected input the quote, price impact, slippage floor, fees (the transfer to the
 * recipient included), the reference deviation of a tokenized stock, and the executor's own checks (buy-checks.ts) on it; whether the
 * recipient can take the asset (Solana opens a token account, its rent paid by the source wallet) and whether the wallet's coin
 * covers it; and, when every input passes, the bounds a confirmation covers. The executor applies the same checks again when it
 * signs, so what is previewed as buyable is what gets through. Nothing here moves money.
 */

export interface ConvertPlan {
  view: ConvertPreview;
  recipient: ResolvedRecipient;
  /** The normalized target asset. */
  target: string;
  wallet: WalletRow;
  /** The coin each input's network fees need, by asset (none for a contract wallet: its operator pays). */
  feeReserves: ReadonlyMap<string, bigint>;
}

export const modeOf = (app: App): "paper" | "live" => (app.config.allowLive && app.store.getSettings().tradingMode === "live" ? "live" : "paper");

/** A recipient or asset problem of the request itself, as the error the API answers with. */
export function asHttp(err: unknown): never {
  if (err instanceof ConvertError) throw new HttpError(err.status, err.code, err.message, err.nextAction);
  throw err;
}

/** A warning when what arrives on one of the owner's wallets is what a strategy there buys with. */
export function spendersNote(app: App, walletId: string, chain: ChainKey, asset: string): string | null {
  const spenders = app.store
    .strategiesOnWallet(walletId)
    .filter((s) => s.enabled && !isClosed(s) && (s.triggerAssets.includes("*") || s.triggerAssets.some((t) => t !== "*" && normalizeAsset(chain, t) === asset)))
    .map((s) => s.name);
  return spenders.length ? `${spenders.join(", ")} on that wallet buy with deposits of this asset: they may spend what arrives` : null;
}

const refused = (code: string, reason: string): BuyCheck => ({ ok: false, code, reason });
const percent = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 10_000) / 100 : null);

export async function planConvert(app: App, req: ConvertRequest): Promise<ConvertPlan> {
  const w = app.store.getWallet(req.walletId);
  if (!w) throw new HttpError(404, "not_found", "Wallet not found", "List wallets (list_wallets) for valid ids.");
  const chain = w.chain;
  if (!app.chains.enabled(chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
  const d = app.chains.get(chain);
  const settings = app.store.getSettings();
  const mode = modeOf(app);
  const signs = chain === "mock" || mode === "live";
  const assetOf = (a: string): string => {
    if (a === NATIVE) return a;
    if (!d.isValidAddress(a))
      throw new HttpError(400, "bad_asset", `Invalid token address: ${a}`, 'Pick the asset from the catalog (search_tokens) or use "native".');
    return normalizeAsset(chain, a);
  };

  // ---- the asset everything becomes
  const target = assetOf(req.asset);
  const targetToken = target === NATIVE ? null : await app.catalog.ensure(chain, target).catch(() => null);
  if (target !== NATIVE && !targetToken) {
    throw new HttpError(422, "unknown_token", "That asset couldn't be read on this network", "Check the address, or import the token first (import_token).");
  }
  assertNotLookalike(chain, target);
  const nativeMeta = { symbol: CHAINS[chain].nativeSymbol, decimals: CHAINS[chain].nativeDecimals };
  const targetMeta = target === NATIVE ? nativeMeta : { symbol: targetToken!.symbol, decimals: targetToken!.decimals };

  // ---- where it goes
  let recipient: ResolvedRecipient;
  try {
    recipient = resolveRecipient(app.store, w, req.to, (a) => d.isValidAddress(a));
  } catch (err) {
    return asHttp(err);
  }

  // ---- what stops the whole operation
  const blockers: ConvertPreview["blockers"] = [];
  if (settings.killSwitch) {
    blockers.push({
      code: "kill_switch",
      message: "The emergency stop is on: no buy starts",
      nextAction: "The owner turns the emergency stop off, then preview again.",
    });
  }
  if (signs && !app.vault.unlocked) {
    blockers.push({ code: "vault_locked", message: "The vault is locked: the buys can't be signed", nextAction: "The owner unlocks the vault in the panel." });
  }
  if (!w.enabled) blockers.push({ code: "wallet_disabled", message: "The wallet is disabled", nextAction: "The owner enables the wallet." });
  if (!w.hasKey && w.keySource !== "contract") {
    blockers.push({ code: "watch_only", message: "This wallet is watch-only: it can't trade", nextAction: "Import the wallet's key in the panel." });
  }
  const status = app.chains.status().find((c) => c.key === chain);
  if (status?.lastError && !status.healthy) {
    blockers.push({
      code: "chain_unhealthy",
      message: `The ${status.name} RPC is failing`,
      nextAction: "Check get_provider_status; preview again when an endpoint answers.",
    });
  }

  // ---- what can be converted: the wallet's free balances, or a strategy's pot (what closing it would release)
  const reserve = BigInt(settings.gasReserve[chain] ?? CHAINS[chain].defaultGasReserve);
  const held = new Map<string, { free: bigint; symbol: string; decimals: number }>();
  if (req.strategyId) {
    const s = app.store.getStrategy(req.strategyId);
    if (!s) throw new HttpError(404, "not_found", "Strategy not found", "List strategies (list_strategies) for valid ids.");
    if (!app.store.strategiesOnWallet(w.id).some((x) => x.id === s.id))
      throw new HttpError(400, "wrong_wallet", "That strategy runs on another wallet", "Use the strategy's own wallet.");
    for (const c of app.store.openCredits(s.id)) {
      // A strategy with lanes has a pot on each of its wallets: this wallet's part only.
      if (c.simulated || c.walletId !== w.id) continue;
      const cur = held.get(c.asset);
      held.set(c.asset, {
        free: (cur?.free ?? 0n) + BigInt(c.amount),
        symbol: cur?.symbol ?? (await app.catalog.symbol(chain, c.asset)),
        decimals: cur?.decimals ?? (await app.catalog.decimals(chain, c.asset)),
      });
    }
  } else {
    for (const a of (await walletResiduals(app, w)).assets) {
      const free = BigInt(a.free);
      if (free > 0n) held.set(a.asset, { free, symbol: a.symbol, decimals: a.decimals });
    }
  }

  const vault = w.keySource === "contract";
  const legs: ConvertLeg[] = [];
  /** The coin each leg's network fees need: a transfer's as a plain send keeps it (transferFeeReserve), a swap's as estimated. */
  const feesNative: (bigint | null)[] = [];
  const minOut = new Map<string, bigint>();
  const seen = new Set<string>();
  let nativeLeaving = 0n;
  for (const input of req.inputs) {
    const asset = assetOf(input.asset);
    if (seen.has(asset)) throw new HttpError(400, "duplicate_input", "The same asset is listed twice", "List each asset once.");
    seen.add(asset);
    const have = held.get(asset);
    const available = !have ? 0n : asset === NATIVE && !req.strategyId ? (have.free > reserve ? have.free - reserve : 0n) : have.free;
    const amount = input.amount === "max" ? available : BigInt(input.amount);
    const symbol = have?.symbol ?? (await app.catalog.symbol(chain, asset).catch(() => null));
    const decimals = have?.decimals ?? (await app.catalog.decimals(chain, asset).catch(() => null));
    const usd = amount > 0n ? await app.prices.valueUsd(chain, asset, amount).catch(() => null) : null;
    const leg: ConvertLeg = {
      asset,
      symbol,
      decimals,
      amount: amount.toString(),
      free: available.toString(),
      usdValue: usd,
      action: asset === target ? "send" : "convert",
      quote: null,
      receives: null,
      receivesUsd: null,
      feeUsd: null,
      feePct: null,
      referenceDeviationPct: null,
      check: { ok: true, code: null, reason: null },
      warnings: [],
    };
    legs.push(leg);
    feesNative.push(null);
    const refuse = (code: string, reason: string) => {
      leg.check = refused(code, reason);
    };
    if (amount <= 0n) {
      refuse(
        "nothing_free",
        have
          ? `Nothing of ${symbol ?? asset} is free to convert${asset === NATIVE ? " beyond the gas reserve" : ""}`
          : `The wallet holds no free ${symbol ?? asset}`,
      );
      continue;
    }
    if (amount > available) {
      refuse(
        "exceeds_free",
        `Only ${coinText(app.store, chain, asset, available)} are free${req.strategyId ? " in the pot" : ""}; ${coinText(app.store, chain, asset, amount)} was asked`,
      );
      continue;
    }
    if (usd === null) {
      // A missing price never passes as a fine one: the fee share and the quote against our own prices can't be judged without it.
      refuse("price_unknown", `No USD price for ${symbol ?? asset}: its fees and quote can't be judged. Send it as it is instead (Send), or leave it out`);
      continue;
    }
    if (asset === NATIVE) nativeLeaving += amount;
    if (settings.globalMaxTradeUsd !== null && usd > settings.globalMaxTradeUsd) {
      leg.warnings.push(`The global per-trade limit ($${settings.globalMaxTradeUsd}) will cut this input to that size; the rest stays on the wallet`);
    }
    if (asset === NATIVE && req.strategyId) leg.warnings.push("The wallet keeps its gas reserve: less than the pot's coin may be converted");

    // Already the target asset: nothing to swap, it is sent as it is (a plain withdrawal) unless it is to stay where it is.
    if (asset === target) {
      if (recipient.same) {
        refuse("already_target", `Already ${targetMeta.symbol}, and the recipient is this wallet: nothing to do. Leave it out`);
        continue;
      }
      const fee = await d.estimateTransferFee(w.address, asset, recipient.address, DEFAULT_FEE_LEVEL).catch(() => null);
      const feeUsd = fee === null ? null : await app.prices.valueUsd(chain, NATIVE, fee.fee).catch(() => null);
      feesNative[feesNative.length - 1] = fee && feeReserveOf(d, fee);
      leg.feeUsd = feeUsd;
      leg.feePct = feeUsd === null ? null : percent(feeUsd, usd);
      if (feeUsd === null) refuse("fee_unknown", "The network fee of this transfer can't be read right now");
      else if (feeUsd > (req.maxFeePct / 100) * usd)
        refuse("fee_limit", `The network fee (about $${feeUsd.toFixed(2)}) is over ${req.maxFeePct}% of this amount ($${usd.toFixed(2)})`);
      leg.receives = amount.toString();
      leg.receivesUsd = usd;
      continue;
    }

    // Swap: the quote, then the executor's own checks on it.
    let quoted: Awaited<ReturnType<typeof quoteWithView>>;
    try {
      quoted = await quoteWithView(app, w, {
        assetIn: asset,
        assetOut: target,
        amountIn: amount,
        slippageBps: req.slippageBps,
        dex: "auto",
        maxImpactBps: req.maxImpactBps,
      });
    } catch (err) {
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) {
        refuse("no_quote", err.message);
        continue;
      }
      throw err;
    }
    const { quote, view } = quoted;
    leg.quote = {
      dex: quote.dex,
      route: quote.route,
      expectedOut: quote.expectedOut.toString(),
      minOut: quote.minOut.toString(),
      priceImpactBps: quote.priceImpactBps,
      liquidityUsd: quote.liquidityUsd ?? targetToken?.market?.liquidityUsd ?? null,
    };
    leg.receives = quote.expectedOut.toString();
    leg.receivesUsd = await app.prices.valueUsd(chain, target, quote.expectedOut).catch(() => null);
    leg.warnings.push(...view.warnings.filter((x) => !x.startsWith("Paper mode")));
    const verdict = await checkQuote(
      { prices: app.prices, catalog: app.catalog },
      {
        chain,
        quote,
        usdIn: usd,
        token: targetToken,
        strategy: null,
        maxImpactBps: req.maxImpactBps,
        minLiquidityUsd: null,
        maxPremiumPct: CONVERT_MAX_PREMIUM_PCT,
      },
    );
    if (verdict.ok === false) {
      refuse(verdict.code, verdict.reason);
      leg.referenceDeviationPct = verdict.reference?.premiumPct ?? null;
      continue;
    }
    leg.referenceDeviationPct = verdict.reference?.premiumPct ?? null;
    // The fee of the buy and of sending its output on (conservative: a route that can pay the recipient directly needs no transfer).
    const fee = await checkFee(
      { prices: app.prices },
      {
        chain,
        driver: d,
        level: DEFAULT_FEE_LEVEL,
        assetIn: asset,
        assetOut: target,
        vault,
        transfers: recipient.same ? 0 : 1,
        maxFeePct: req.maxFeePct,
        usdIn: usd,
      },
    );
    feesNative[feesNative.length - 1] = fee.fee ?? null;
    leg.feeUsd = fee.feeUsd ?? null;
    leg.feePct = fee.feeUsd == null ? null : percent(fee.feeUsd, usd);
    if (fee.ok === false) {
      refuse(fee.code, fee.reason);
      continue;
    }
    if (fee.feeUsd == null) leg.warnings.push("The network fee couldn't be priced; the fee limit was not checked");
    minOut.set(asset, quote.minOut);
  }

  // ---- the recipient: can it take the asset, and does the wallet's coin cover the account and the fees
  const rent = target === NATIVE || !d.accountSetupCost ? 0n : await d.accountSetupCost(recipient.address, target).catch(() => null);
  const rentUsd = rent === null ? null : rent > 0n ? await app.prices.valueUsd(chain, NATIVE, rent).catch(() => null) : 0;
  let canReceive: BuyCheck = { ok: true, code: null, reason: null };
  if (rent === null)
    canReceive = refused(
      "recipient_unreadable",
      "The recipient's token account can't be read right now, so its rent can't be told. Try again in a few seconds",
    );
  else if (!vault) {
    // Free coin only, like a plain send (ADR 0006): strategies' coin and what queued transfers keep for their fees never pay for this.
    // For a strategy's pot, its own coin too: closing it releases that.
    const free = await signedFreeOf(app, w, NATIVE).catch(() => null);
    const native = free === null ? null : free + (req.strategyId ? (held.get(NATIVE)?.free ?? 0n) : 0n);
    const knownFees = feesNative.every((f) => f !== null);
    // The estimate of a transfer of the asset itself already counts the rent of the account it opens.
    const opened = legs.some((l) => l.action === "send") ? 0n : rent;
    const needed = opened + feesNative.reduce<bigint>((sum, f) => sum + (f ?? 0n), 0n);
    // A swap's gas moves more than a transfer's, whose reserve has its own margin.
    const margin = legs.some((l) => l.action === "convert") ? reserve / 4n : 0n;
    const room = native === null ? null : native - nativeLeaving - margin;
    if (native === null) canReceive = refused("coin_unreadable", `The wallet's ${nativeMeta.symbol} balance can't be read right now`);
    else if (knownFees && room !== null && needed > room) {
      const lack = needed - (room > 0n ? room : 0n);
      canReceive = refused(
        "needs_coin",
        `The wallet needs about ${coinText(app.store, chain, NATIVE, lack)} more for the network fees${rent > 0n ? " and the recipient's new token account" : ""}`,
      );
    }
  }
  const recipientWarnings: string[] = [];
  if (recipient.kind === "new_address") {
    recipientWarnings.push("A new address: confirm it with the master password; it is saved to the address book under the name you give");
  }
  if (recipient.walletId && !recipient.same) {
    const spenders = spendersNote(app, recipient.walletId, chain, target);
    if (spenders) recipientWarnings.push(spenders);
  }

  // ---- totals, and what a confirmation covers
  const sum = (values: (number | null)[]): number | null =>
    values.length && values.every((v) => v !== null) ? values.reduce<number>((a, v) => a + v!, 0) : null;
  const feesUsd = sum(legs.map((l) => l.feeUsd));
  const ready = blockers.length === 0 && legs.every((l) => l.check.ok) && canReceive.ok;
  const expiresAt = new Date(Date.now() + CONVERT_PLAN_TTL_MS).toISOString();
  let confirmation: ConvertPreview["confirmation"] = null;
  if (ready && !req.strategyId) {
    const to: ConvertRecipient =
      req.to.kind === "address"
        ? { kind: "address", address: recipient.address }
        : req.to.kind === "wallet"
          ? { kind: "wallet", walletId: req.to.walletId }
          : req.to;
    const body = {
      walletId: w.id,
      asset: target,
      to,
      inputs: legs.map((l) => ({ asset: l.asset, amount: l.amount })),
      slippageBps: req.slippageBps,
      maxImpactBps: req.maxImpactBps,
      maxFeePct: req.maxFeePct,
      bounds: {
        minOut: [...minOut].map(([asset, amount]) => ({ asset, amount: amount.toString() })),
        maxFeesUsd: feesUsd === null ? null : Math.ceil(feesUsd * CONVERT_FEE_HEADROOM * 10_000 + 1) / 10_000,
        recipient: recipient.address,
        mode,
        expiresAt,
      },
    };
    confirmation = { ...body, planHash: planHashOf(body) };
  }
  const view: ConvertPreview = {
    walletId: w.id,
    chain,
    mode,
    signs,
    target: { asset: target, symbol: targetMeta.symbol, decimals: targetMeta.decimals },
    recipient: {
      kind: recipient.kind,
      address: recipient.address,
      label: recipient.label,
      walletId: recipient.walletId,
      needsPassword: recipient.kind === "new_address",
      delivery: recipient.same ? "none" : vault ? "forward" : "direct",
      canReceive,
      accountRentNative: rent === null ? null : rent.toString(),
      accountRentUsd: rentUsd,
      warnings: recipientWarnings,
    },
    legs,
    totals: {
      inputUsd: sum(legs.map((l) => l.usdValue)),
      receivesUsd: sum(legs.map((l) => l.receivesUsd)),
      feesUsd,
      rentUsd,
    },
    ready,
    blockers,
    confirmation,
    expiresAt,
  };
  const feeReserves = new Map(vault ? [] : legs.flatMap((l, i) => (feesNative[i] ? [[l.asset, feesNative[i]] as const] : [])));
  return { view, recipient, target, wallet: w, feeReserves };
}
