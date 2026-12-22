import { CHAINS, type ChainKey, destinationAddresses, NATIVE, normalizeAsset, type FundingSource, type WalletResiduals } from "@diversify/shared";
import type { FastifyRequest } from "fastify";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { type KeyBuyer, noBuyPrice } from "../engine/key-buys.ts";
import { isRemoteLane, triggerAssetsOn } from "../engine/lanes.ts";
import { basketTokens } from "../engine/planner.ts";
import { scanGaps } from "../engine/scan-gaps.ts";
import { redactSecrets } from "../lib/redact.ts";
import { modeOf } from "./convert-preview.ts";
import { HttpError } from "./http.ts";
import { walletResiduals } from "./residuals.ts";

/** The trading mode a request started in (read before its first await) still holds when it queues: a switch in between was not confirmed. */
export function assertSameMode(app: App, mode: "paper" | "live"): void {
  const now = app.store.getSettings().tradingMode;
  if (now !== mode)
    throw new HttpError(409, "mode_changed", `Trading mode changed to ${now} while this was checked; nothing was queued`, "Check it and confirm again.");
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
 * free amount is the wallet's residual (api/residuals.ts, the same one withdrawals and bridges read), less the gas reserve of the coin.
 *
 * `spending` is the one asset about to be used, null to list them all. The coin's scan can be hours behind the tokens' after an outage
 * (its blocks are read one by one): a list then shows no coin to spend, and only a use of the coin itself is refused.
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
  const gas = BigInt(app.store.getSettings().gasReserve[w.chain] ?? CHAINS[w.chain].defaultGasReserve);
  const out: FundingSource[] = [];
  for (const row of rows) {
    if (!assets.has(row.asset) || (spending !== null && row.asset !== spending) || buys.has(row.asset)) continue; // never re-spend what the strategy accumulates
    const balance = BigInt(row.balance);
    if (balance === 0n) continue;
    const reserved = BigInt(row.claimedByPots) + BigInt(row.inFlight) + (row.asset === NATIVE ? gas : 0n);
    let available = balance > reserved ? balance - reserved : 0n;
    if (available > 0n && scanned) {
      // What arrived after the scan's position is a deposit it will credit by itself: offered here too, it would be credited twice.
      const seen = await scanned(row.asset).catch(() => null);
      if (seen === null && row.asset === NATIVE && spending === null) available = 0n;
      else if (seen === null) {
        // Read now, so that the next try finds it done: an idle wallet's turn may be minutes away.
        void app.monitor.tick(w.chain).catch(() => undefined);
        throw new HttpError(409, "deposits_unread", "This wallet's latest deposits are still being read. Try again in a few minutes.");
      } else {
        const fresh = balance > seen ? balance - seen : 0n;
        available = available > fresh ? available - fresh : 0n;
      }
    }
    out.push({
      asset: row.asset,
      symbol: row.symbol,
      decimals: row.decimals,
      balance: row.balance,
      reserved: reserved.toString(),
      available: available.toString(),
      availableUsd: available > 0n ? await app.prices.valueUsd(w.chain, row.asset, available).catch(() => null) : 0,
    });
  }
  return out.sort((a, b) => (b.availableUsd ?? 0) - (a.availableUsd ?? 0));
}

// Funding reads the free balance and then credits it: it takes the wallet's turn (lib/wallet-turn.ts).
export { walletTurn } from "../lib/wallet-turn.ts";
