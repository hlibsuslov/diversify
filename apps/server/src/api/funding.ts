import { CHAINS, type ChainKey, destinationAddresses, NATIVE, normalizeAsset, type FundingSource, type WalletResiduals } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.ts";
import type { StrategyRow, WalletRow } from "../db/store.ts";
import { boughtCoinHeld } from "../engine/coin-owed.ts";
import { type KeyBuyer, noBuyPrice } from "../engine/key-buys.ts";
import { isRemoteLane, triggerAssetsOn } from "../engine/lanes.ts";
import { basketTokens } from "../engine/planner.ts";
import { scanGaps } from "../engine/scan-gaps.ts";
import { walletClaims } from "../engine/wallet-claims.ts";
import { redactSecrets } from "../lib/redact.ts";
import { modeOf } from "./convert-preview.ts";
import { HttpError } from "./request.ts";
import { walletResiduals } from "../engine/residuals.ts";

/** The trading mode a request started in (read before its first await) still holds when it queues: a switch in between was not confirmed. */
export function assertSameMode(app: App, mode: "paper" | "live"): void {
  const now = app.store.getSettings().tradingMode;
  if (now !== mode)
    throw new HttpError(409, "mode_changed", `Trading mode changed to ${now} while this was checked; nothing was queued`, "Check it and confirm again.");
}

/**
 * Our wallets as a request finds them, read before its first await. What it returns is asked right before the write, with no wait in
 * between, and refuses to pay one of them that was removed meanwhile: its key is gone, and the address book may still have the address. By
 * the wallet itself, not by the time: a clock can be set back. Only what an earlier request previewed (ISO) goes by the time as well.
 * Without a chain, on any of them.
 */
export function recipientsNow(app: App) {
  const wallets = app.store.listWallets();
  return (to: readonly string[], chain?: ChainKey, previewed?: string): void => {
    const paid = wallets.filter(
      (w) => (chain ?? w.chain) === w.chain && to.some((address) => normalizeAsset(w.chain, address) === normalizeAsset(w.chain, w.address)),
    );
    app.store.assertNotRemoved(...paid.map((w) => w.id));
    if (chain && previewed) for (const address of to) app.store.assertDestinationKept(chain, address, previewed);
  };
}

/** What a payment starts from, read before its first await: the trading mode, and the wallets it may be paid to. */
export const askedNow = (app: App) => ({ mode: app.store.getSettings().tradingMode, assertKept: recipientsNow(app) });

/** Right before it queues, both still hold: the mode, and the wallet it is paid to if that is one of ours. */
export function assertAsAsked(app: App, asked: ReturnType<typeof askedNow>, chain: ChainKey, to: string | null): void {
  assertSameMode(app, asked.mode);
  if (to !== null) asked.assertKept([to], chain);
}

/** Who the limit for buying by API keys counts a request for; null for the owner, whose buys don't count (ADR 0009). */
export function keyBuyer(app: App, req: FastifyRequest): KeyBuyer | null {
  return req.principal?.kind === "apikey" ? { keyId: req.principal.keyId ?? "unknown", mode: modeOf(app) } : null;
}

/** What spending this counts toward that limit, USD; refused without a current price. */
export async function keyBuyUsd(app: App, chain: ChainKey, asset: string, amount: bigint): Promise<number> {
  const usd = await app.prices.limitValueUsd(chain, asset, amount).catch(() => null);
  if (usd === null) throw noBuyPrice();
  return usd;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Free money an API key puts into a strategy: the owner is told (Telegram) and it stays in the audit log, because what it buys may go to
 * the strategy's destination and it counts toward the limit for buying, not the one for sends (ADR 0009). Call it in the crediting transaction.
 */
export function auditKeyFunding(
  app: App,
  req: FastifyRequest,
  s: StrategyRow,
  money: { walletId: string; asset: string; amount: bigint; runId?: string },
): void {
  const p = req.principal;
  if (p?.kind !== "apikey") return;
  app.bus.log("warn", "fund.apikey", `API key '${p.keyName}' puts wallet money into ${s.name}`, {
    keyId: p.keyId,
    keyName: p.keyName,
    strategyId: s.id,
    ...money,
    amount: money.amount.toString(),
    to: destinationAddresses(s.destination),
    mode: modeOf(app),
  });
}

/**
 * What a strategy's wallet holds that no pot or open operation already claims: what a funding or a one-time run may spend. The
 * free amount is the wallet's residual (engine/residuals.ts, the same one withdrawals and bridges read), less the gas reserve of the coin.
 *
 * An asset whose deposits are still being read is `unread`, with nothing available; the others can be used. `spending` is the one
 * asset about to be used, which is refused then; null lists them all.
 */
export async function fundingSources(app: App, s: StrategyRow, spending: string | null = null): Promise<FundingSource[]> {
  const w = app.store.getWallet(s.walletId);
  if (!w) throw new HttpError(404, "not_found", "Wallet not found");
  if (!w.hasKey && w.keySource !== "contract") throw new HttpError(409, "watch_only", "This wallet is watch-only: it can't trade");
  const buys = basketTokens(app.store, s, w.chain);
  const assets = new Set<string>([NATIVE]);
  const seen = app.store.db
    .prepare("SELECT DISTINCT asset FROM deposits WHERE wallet_id = ? AND simulated = 0 UNION SELECT DISTINCT asset FROM credits WHERE wallet_id = ?")
    .all(w.id, w.id) as { asset: string }[];
  for (const row of seen) assets.add(row.asset);
  // What arrived in blocks nobody could read has no deposit to name its asset.
  for (const g of scanGaps(app.store)) if (g.walletId === w.id) for (const a of [...g.above.map((x) => x.asset), ...g.unclear]) if (a) assets.add(a);
  // On another lane's chain the strategy's trigger list means that chain's stablecoins: the home chain's addresses are no assets there.
  for (const t of isRemoteLane(s) ? triggerAssetsOn(s, w.chain) : s.triggerAssets) if (t !== "*") assets.add(normalizeAsset(w.chain, t));
  const scanned = app.monitor.scannedBalance(w);
  let rows: WalletResiduals["assets"];
  try {
    rows = (await walletResiduals(app, w, [...assets])).assets;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(
      503,
      "balances_unavailable",
      `Couldn't read the wallet's balances right now (${redactSecrets(errorText(err)).slice(0, 120)}). Try again in a few seconds.`,
    );
  }
  const out: FundingSource[] = [];
  let behind = false;
  for (const row of rows) {
    if (!assets.has(row.asset) || (spending !== null && row.asset !== spending) || buys.has(row.asset)) continue; // never re-spend what the strategy accumulates
    const balance = BigInt(row.balance);
    if (balance === 0n) continue;
    const reserved = BigInt(row.claimedByPots) + BigInt(row.inFlight) + coinKept(app, w, row.asset);
    let available = balance > reserved ? balance - reserved : 0n;
    let unread = false;
    if (available > 0n && scanned) {
      // What arrived after the scan's position is a deposit it will credit by itself: offered here too, it would be credited twice.
      const seen = await scanned(row.asset, balance).catch(() => null);
      unread = seen === null;
      const fresh = seen === null ? available : balance > seen ? balance - seen : 0n;
      available = available > fresh ? available - fresh : 0n;
    }
    // The coin's scan can be hours behind the tokens' after an outage (its blocks are read one by one): asking again won't help a list.
    behind ||= unread && (row.asset !== NATIVE || spending !== null);
    out.push({
      asset: row.asset,
      symbol: row.symbol,
      decimals: row.decimals,
      balance: row.balance,
      reserved: reserved.toString(),
      available: available.toString(),
      availableUsd: available > 0n ? await app.prices.valueUsd(w.chain, row.asset, available).catch(() => null) : 0,
      ...(unread ? { unread } : {}),
    });
  }
  // Read now, so that the next try finds it done: an idle wallet's turn may be minutes away.
  // Not one whose scan is failing: it is asked again at its own, growing pace.
  if (behind && !app.monitor.scanHealth().some((h) => h.chain === w.chain && h.error && (h.walletId ?? w.id) === w.id))
    void app.monitor.tick(w.chain).catch(() => undefined);
  if (spending !== null) assertRead(out[0]);
  return out.sort((a, b) => (b.availableUsd ?? 0) - (a.availableUsd ?? 0));
}

export function assertRead(source: FundingSource | undefined): void {
  if (source?.unread) throw new HttpError(409, "deposits_unread", "This wallet's latest deposits are still being read. Try again in a few minutes.");
}

/**
 * Call it in the transaction that credits what fundingSources showed as free: what is claimed on the wallet is still what was counted
 * then. A strategy turned on or a withdrawal queued while prices and quotes were read would otherwise have its money taken again.
 */
export function assertStillFree(app: App, w: WalletRow, source: FundingSource): void {
  const claimed = (walletClaims(app.store, w.id).get(source.asset) ?? 0n) + coinKept(app, w, source.asset);
  if (claimed !== BigInt(source.reserved))
    throw new HttpError(409, "balance_changed", "The wallet's free balance changed while this was being prepared; nothing was added. Try again.");
}

/** The coin that is on the wallet and not free: its gas reserve, and what strategies bought. */
const coinKept = (app: App, w: WalletRow, asset: string): bigint =>
  asset === NATIVE ? BigInt(app.store.getSettings().gasReserve[w.chain] ?? CHAINS[w.chain].defaultGasReserve) + boughtCoinHeld(app.store, w.id) : 0n;

// Funding reads the free balance and then credits it: it takes the wallet's turn (lib/wallet-turn.ts).
export { walletTurn } from "../lib/wallet-turn.ts";
