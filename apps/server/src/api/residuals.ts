import type { WalletResiduals } from "@diversify/shared";
import type { App } from "../app.ts";
import type { WalletRow } from "../db/store.ts";
import { laneClaims } from "../engine/lane-claims.ts";
import { lifecycleOf } from "../engine/lifecycle.ts";
import { potAmount } from "../engine/settlement.ts";
import { walletBalances } from "./routes-trading.ts";

/**
 * What a wallet holds that no strategy's pot and no open trade claims, per asset: the only money that can be sent or bridged
 * without touching another strategy's. Real money only (paper credits and trades are test money).
 */
export async function walletResiduals(app: App, w: WalletRow): Promise<WalletResiduals> {
  const balances = await walletBalances(app, w);
  // A strategy with lanes has a wallet on each chain: only the credits on this wallet claim its balance, those owed to another lane
  // included (they are money of the strategy on this wallet, never a residual).
  const strategies = app.store.strategiesOnWallet(w.id);
  const claims = new Map<string, Map<string, bigint>>(); // asset -> strategy -> amount
  for (const s of strategies) {
    for (const c of app.store.openCredits(s.id)) {
      if (c.simulated || c.walletId !== w.id) continue;
      const m = claims.get(c.asset) ?? new Map<string, bigint>();
      m.set(s.id, (m.get(s.id) ?? 0n) + BigInt(c.amount));
      claims.set(c.asset, m);
    }
  }
  const flying = new Map<string, bigint>();
  for (const e of app.store.executionsByStatus(["pending", "quoted", "simulated", "signed", "submitted", "held"])) {
    if (e.walletId !== w.id || e.params.simulated === true) continue;
    flying.set(e.assetIn, (flying.get(e.assetIn) ?? 0n) + (e.kind === "withdraw" || e.kind === "forward" ? BigInt(e.amountIn) : potAmount(e)));
  }
  // A lane transfer's money, and deposits held for one: not a pot's, not free (engine/lane-claims.ts).
  for (const [asset, amount] of laneClaims(app.store, w.id)) flying.set(asset, (flying.get(asset) ?? 0n) + amount);
  return {
    walletId: w.id,
    checkedAt: new Date().toISOString(),
    assets: balances.map((b) => {
      const m = claims.get(b.asset) ?? new Map<string, bigint>();
      const claimed = [...m.values()].reduce((a, v) => a + v, 0n);
      const inFlight = flying.get(b.asset) ?? 0n;
      return {
        asset: b.asset,
        symbol: b.symbol,
        decimals: b.decimals,
        balance: b.amount,
        claimedByPots: claimed.toString(),
        inFlight: inFlight.toString(),
        free: (BigInt(b.amount) - claimed - inFlight).toString(),
        usdValue: b.usdValue,
        strategies: [...m].map(([id, amount]) => {
          const s = strategies.find((x) => x.id === id)!;
          return { strategyId: id, name: s.name, lifecycle: lifecycleOf(app.store, s), amount: amount.toString() };
        }),
      };
    }),
  };
}

/** The free amount of one asset (base units), never below zero. */
export async function freeOf(app: App, w: WalletRow, asset: string): Promise<bigint> {
  const row = (await walletResiduals(app, w)).assets.find((a) => a.asset === asset);
  if (!row) return 0n;
  const free = BigInt(row.free);
  return free > 0n ? free : 0n;
}
