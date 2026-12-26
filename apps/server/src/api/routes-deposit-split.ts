import { type ChainKey, DepositSplit, laneCoinAddress } from "@diversify/shared";
import { z } from "zod";
import type { App } from "../app.ts";
import type { DepositRow, StrategyRow, WalletRow } from "../db/store.ts";
import { HttpError, type ZodApi } from "./request.ts";
import { movesOfDeposit } from "../engine/move-view.ts";
import { takesDeposit, usedByHandSince } from "../engine/planner.ts";
import { depositParts } from "../engine/deposit-split.ts";
import { type MoneyTrail, moneyTrail } from "../engine/money-trail.ts";
import { laneView, nextRunOf } from "../engine/lanes.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { laneStates } from "./strategy-view.ts";

const IdParam = z.object({ id: z.string() });

type Part = DepositSplit["strategies"][number];
type Credits = ReturnType<App["store"]["depositCredits"]>;

/** A strategy that got nothing of the deposit: null when it was never its own. */
function missedShare(app: App, s: StrategyRow, wallet: WalletRow, d: DepositRow, share: number | null): Part | null {
  // Off when it came: crediting on turning it on looks back to the later of its creation and the age limit (creditMissedDeposits).
  // A strategy made after the deposit came was never that deposit's.
  if (s.enabled || isClosed(s) || Date.parse(s.createdAt) > Date.parse(d.detectedAt) || !takesDeposit(app.store, s, wallet, d, d)) return null;
  const since = Math.max(Date.parse(s.createdAt), Date.now() - app.store.getSettings().maxDepositAgeSec * 1000);
  const pickup = !d.simulated && Date.parse(d.detectedAt) >= since && !usedByHandSince(app.store, d);
  return { strategyId: s.id, name: s.name, state: "paused", usd: share, parts: [], pickup, minDepositUsd: s.minDepositUsd };
}

/** Where each part of what the strategy was credited is now. */
async function creditedParts(app: App, s: StrategyRow, d: DepositRow, own: Credits, usd: number | null, trail: MoneyTrail): Promise<Part["parts"]> {
  const coin = (["USDT", "USDC"] as const).find((k) => laneCoinAddress(d.chain, k) === d.asset);
  const lanes = app.store.lanesOf(s);
  const lane = lanes.find((l) => l.walletId === d.walletId);
  const here = lane ? laneView(s, lane) : s;
  const states = lanes.length
    ? await laneStates(
        app,
        s,
        lanes.map((l) => l.chain),
      )
    : [];
  const amount = own.reduce((n, c) => n + BigInt(c.amount), 0n);
  const owedTo = (chain: ChainKey) => states.find((l) => l.chain === chain)?.owed.find((o) => o.from.chain === d.chain && o.from.coin === coin);
  return depositParts(own, {
    chain: d.chain,
    amount,
    // Of what it was credited: turned on late, it may have got less than its share.
    usd: usd === null ? null : Math.round(((usd * Number(amount)) / Number(d.amount)) * 100) / 100,
    dust: s.minDepositUsd !== null && usd !== null && usd < s.minDepositUsd,
    transfer: trail.transfer,
    returned: (batchId) => trail.batch(batchId, d.asset),
    withdrawn: trail.withdrawn,
    heldReason: (chain) => owedTo(chain)?.reason ?? null,
    heldWait: (chain) => owedTo(chain)?.wait ?? null,
    // A paused strategy buys nothing, so it has no next buy to name (nextRunOf reads only the schedule).
    scheduled: {
      reason: app.scheduler.state(here).waitingReason ?? (lane ? (app.scheduler.potWait(here)?.reason ?? null) : null),
      wait: states.find((l) => l.chain === lane?.chain)?.potWait ?? null,
      nextAt: s.enabled ? (nextRunOf(app.store, here)?.toISOString() ?? null) : null,
    },
  });
}

/** What became of a deposit. */
export function registerDepositSplitRoute(r: ZodApi, app: App): void {
  /**
   * What became of a deposit, strategy by strategy: the part bought or waiting for the next buy where it landed, the stablecoin share
   * kept there, each other lane's share held for it, moving or arrived, a deposit set aside as dust; and the strategies that were
   * off when it came, which pick it up when turned on.
   */
  r.get("/api/deposits/:id/split", { schema: { params: IdParam, response: { 200: DepositSplit } } }, async (req) => {
    const d = app.store.getDeposit(req.params.id);
    if (!d) throw new HttpError(404, "not_found", "Deposit not found");
    const wallet = app.store.walletRecord(d.walletId);
    const credits = app.store.depositCredits(d.id);
    const trail = moneyTrail(app.store, [d.id]);
    const usd = await app.scheduler.depositUsd(d);
    const out: DepositSplit["strategies"] = [];
    for (const s of wallet ? app.store.strategiesOnWallet(wallet.id, { records: true }) : []) {
      const own = credits.filter((c) => c.strategyId === s.id);
      const share = usd === null ? null : Math.round(((usd * s.percentBps) / 10_000) * 100) / 100;
      if (own.length === 0) {
        const missed = wallet && missedShare(app, s, wallet, d, share);
        if (missed) out.push(missed);
        continue;
      }
      const parts = await creditedParts(app, s, d, own, usd, trail);
      out.push({ strategyId: s.id, name: s.name, state: "credited", usd: share, parts, pickup: false, minDepositUsd: s.minDepositUsd });
    }
    return { depositId: d.id, strategies: out, moves: movesOfDeposit(app.store, d.id) };
  });
}
