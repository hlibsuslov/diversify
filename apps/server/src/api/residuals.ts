import type { WalletResiduals } from "@diversify/shared";
import type { App } from "../app.ts";
import { listBridgeOps } from "../db/bridge-store.ts";
import type { WalletRow } from "../db/store.ts";
import { lifecycleOf } from "../engine/lifecycle.ts";
import { potAmount } from "../engine/settlement.ts";
import { walletBalances } from "./routes-trading.ts";

/** The states of a lane transfer whose money no pot claims: made, on its way, or arrived and not yet credited. */
const LANE_IN_FLIGHT = ["APPROVED", "SOURCE_SUBMITTED", "SOURCE_CONFIRMED", "BRIDGE_PENDING", "DESTINATION_RECEIVED"] as const;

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
  // Lane transfers: the credits they consumed no longer claim their money, so the transfer claims it itself, on the source wallet
  // until its deposit is mined and on the destination wallet from the moment the fill may land until it is credited.
  for (const op of listBridgeOps(app.store, { states: LANE_IN_FLIGHT, limit: 1_000 })) {
    if (op.kind !== "lane" || op.mode !== "live") continue;
    if (op.sourceWalletId === w.id && (op.state === "APPROVED" || op.state === "SOURCE_SUBMITTED")) {
      flying.set(op.sourceAsset, (flying.get(op.sourceAsset) ?? 0n) + BigInt(op.amount));
    }
    if (op.destWalletId === w.id && op.state !== "APPROVED" && op.state !== "SOURCE_SUBMITTED") {
      flying.set(op.destAsset, (flying.get(op.destAsset) ?? 0n) + BigInt(op.receivedAmount ?? op.plan.lane?.quote.minOut ?? "0"));
    }
  }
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
