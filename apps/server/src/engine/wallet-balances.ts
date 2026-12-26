import { type Balance, laneCoinAddress, NATIVE, normalizeAsset, StableCoin, TrustTier, trustTier } from "@diversify/shared";
import type { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import { OF_WALLET, type WalletRow } from "../db/store.ts";
import { HttpError } from "../lib/http-error.ts";
import { basketTokens } from "./planner.ts";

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
      `SELECT DISTINCT asset FROM deposits WHERE wallet_id = ? UNION SELECT DISTINCT asset_out FROM executions WHERE wallet_id = ? AND asset_out IS NOT NULL AND ${OF_WALLET}`,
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
