import { CHAINS, NATIVE, normalizeAsset, type FundingSource } from "@diversify/shared";
import type { App } from "../app.ts";
import type { StrategyRow } from "../db/store.ts";
import { laneClaims } from "../engine/lane-claims.ts";
import { isRemoteLane, triggerAssetsOn } from "../engine/lanes.ts";
import { basketTokens } from "../engine/planner.ts";
import { redactSecrets } from "../lib/redact.ts";
import { HttpError } from "./http.ts";

/**
 * What a strategy's wallet holds that no pot or open trade already claims: what a funding or a one-time run may spend.
 */
/** Trades that still hold their input on the wallet. */
const UNFINISHED = ["pending", "quoted", "simulated", "signed", "submitted", "held"];

export async function fundingSources(app: App, s: StrategyRow): Promise<FundingSource[]> {
  const w = app.store.getWallet(s.walletId);
  if (!w) throw new HttpError(404, "not_found", "Wallet not found");
  if (!w.hasKey && w.keySource !== "contract") throw new HttpError(409, "watch_only", "This wallet is watch-only: it can't trade");
  const d = app.chains.get(w.chain);
  const buys = basketTokens(app.store, s, w.chain);
  const assets = new Set<string>([NATIVE]);
  const seen = app.store.db
    .prepare("SELECT DISTINCT asset FROM deposits WHERE wallet_id = ? AND simulated = 0 UNION SELECT DISTINCT asset FROM credits WHERE wallet_id = ?")
    .all(w.id, w.id) as { asset: string }[];
  for (const row of seen) assets.add(row.asset);
  // On another lane's chain the strategy's trigger list means that chain's stablecoins: the home chain's addresses are no assets there.
  for (const t of isRemoteLane(s) ? triggerAssetsOn(s, w.chain) : s.triggerAssets) if (t !== "*") assets.add(normalizeAsset(w.chain, t));
  const lane = laneClaims(app.store, w.id);
  const reservedOf = (asset: string): bigint => {
    const credits = app.store.db.prepare("SELECT amount FROM credits WHERE wallet_id = ? AND asset = ? AND batch_id IS NULL").all(w.id, asset) as {
      amount: string;
    }[];
    const trades = app.store.db
      .prepare(`SELECT amount_in FROM executions WHERE wallet_id = ? AND asset_in = ? AND status IN (${UNFINISHED.map(() => "?").join(",")})`)
      .all(w.id, asset, ...UNFINISHED) as { amount_in: string }[];
    // Money a lane transfer speaks for, or held for one, is not free for a funding either.
    let sum = lane.get(asset) ?? 0n;
    for (const c of credits) sum += BigInt(c.amount);
    for (const t of trades) sum += BigInt(t.amount_in);
    if (asset === NATIVE) sum += BigInt(app.store.getSettings().gasReserve[w.chain] ?? CHAINS[w.chain].defaultGasReserve);
    return sum;
  };
  const out: FundingSource[] = [];
  const unread: string[] = [];
  for (const asset of assets) {
    if (buys.has(asset)) continue; // never re-spend what the strategy accumulates
    try {
      const balance = await d.getBalance(w.address, asset);
      if (balance === 0n) continue;
      const reserved = reservedOf(asset);
      const available = balance > reserved ? balance - reserved : 0n;
      out.push({
        asset,
        symbol: await app.catalog.symbol(w.chain, asset),
        decimals: await app.catalog.decimals(w.chain, asset),
        balance: balance.toString(),
        reserved: reserved.toString(),
        available: available.toString(),
        availableUsd: available > 0n ? await app.prices.valueUsd(w.chain, asset, available).catch(() => null) : 0,
      });
    } catch (err) {
      unread.push(redactSecrets(err instanceof Error ? err.message : String(err)));
    }
  }
  // Never answer "nothing free" when the truth is "couldn't read": a busy RPC is not an empty wallet.
  if (unread.length)
    throw new HttpError(
      503,
      "balances_unavailable",
      `Couldn't read the wallet's balances right now (${unread[0]!.slice(0, 120)}). Try again in a few seconds.`,
    );
  return out.sort((a, b) => (b.availableUsd ?? 0) - (a.availableUsd ?? 0));
}

/**
 * Funding reads what is free on the wallet (balances over RPC) and then credits it. Two requests running side by side
 * would both read the same free balance and both credit it, so they take turns. The key is the wallet, not the
 * strategy: strategies on one wallet draw from the same balance.
 */
const fundTurns = new Map<string, Promise<void>>();
export async function walletTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (fundTurns.get(key) ?? Promise.resolve()).then(fn);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  fundTurns.set(key, settled);
  try {
    return await run;
  } finally {
    if (fundTurns.get(key) === settled) fundTurns.delete(key);
  }
}
