import { z } from "zod";
import { CASH, CHAIN_STABLES, ChainKey } from "./chains.ts";

/**
 * Chain lanes: one basket whose tokens live on several chains, paid from one pot of stablecoins that may land on any of them.
 * A lane is the part of a basket on one chain. A deposit is split over the lanes by their weights; the share of a lane on the
 * chain the money landed on stays there, and so does the basket's stablecoin share (cash); the share of every other lane is owed to
 * it and moved (a "lane transfer") once moving it costs no more than the owner's limit and, on a schedule, the lane is about to need
 * it. Until then it waits and grows with the next deposits, so fixed network fees are paid down instead of being paid on every small
 * deposit.
 *
 * This file is the pure part (contracts, the cost model, the planner); it reads nothing and moves nothing. See docs/CHAIN_LANES.md.
 */

export const StableCoin = z.enum(["USDT", "USDC"]);
export type StableCoin = z.infer<typeof StableCoin>;

export const LaneAsset = z.object({ chain: ChainKey, coin: StableCoin });
export type LaneAsset = z.infer<typeof LaneAsset>;

/** local_swap: USDT and USDC on one chain (a DEX swap); cctp: Circle's burn and mint (USDC only); relay: an intent filled by Relay's solver. */
export const LaneRouteProvider = z.enum(["local_swap", "cctp", "relay"]);
export type LaneRouteProvider = z.infer<typeof LaneRouteProvider>;

/** One way to move stablecoins from one asset to another, priced as a fixed part plus a share of the amount. */
export const LaneRoute = z.object({
  from: LaneAsset,
  to: LaneAsset,
  provider: LaneRouteProvider,
  /** Paid once per transfer, USD: network fees on both chains, a provider's flat fee. */
  fixedUsd: z.number().min(0),
  /** Paid on the amount, basis points: protocol fee, pool fee, the price between the two coins. */
  bps: z.number().min(0),
  /**
   * What the fee limit must leave free beside the cost before the engine signs, USD: where a chain's base fee floats (Ethereum) a
   * transaction is signed with room for twice its network fee, so the smallest transfer is larger than its cost alone says. Absent: none.
   */
  roomUsd: z.number().min(0).optional(),
  /** Typical time until the money can be spent on the destination, seconds. */
  timeSec: z.number().min(0),
  /** Whether this engine can carry it out now; a route that can't is still priced, so the owner sees what it would cost. */
  executable: z.boolean(),
  reason: z.string().nullable(),
  /** measured: from read-only quotes (asOf), at the network fees the caller gave; live: a quote this server just read. */
  basis: z.enum(["measured", "live"]),
  asOf: z.string(),
});
export type LaneRoute = z.infer<typeof LaneRoute>;

export const LaneShare = z.object({ chain: ChainKey, bps: z.number().int().min(1).max(10_000) });
export type LaneShare = z.infer<typeof LaneShare>;

/** Money already owed to a lane and waiting on another chain (from earlier deposits). */
export const LaneOwed = z.object({ from: LaneAsset, toChain: ChainKey, usd: z.number().min(0) });
export type LaneOwed = z.infer<typeof LaneOwed>;

export const LaneTransfer = z.object({
  from: LaneAsset,
  to: LaneAsset,
  /** One route, or a route and a swap into the coin the lane buys with on arrival. */
  providers: z.array(LaneRouteProvider).min(1),
  usd: z.number(),
  costUsd: z.number(),
  costPct: z.number(),
  timeSec: z.number(),
  executable: z.boolean(),
});
export type LaneTransfer = z.infer<typeof LaneTransfer>;

/**
 * Why money waits, for a screen to word. Owed to another lane: `size` (too small to move within the fee limit yet), `fee` (a fresh quote
 * was over the limit), `noRoute`, `nextBuy` and `pot` (the lane doesn't need it yet), `off` (moves between chains, the strategy's or all),
 * `stopped` (emergency stop), `paused` (the strategy isn't active), `cap` and `inTransitCap` (the owner's transfer limits), `approval`,
 * `declined` ("Not now"), `locked` (the vault), `provider` (no quote, or one that wasn't safe to use), `paper` (real money while live
 * trading is off), `wallet` (a lane wallet is off or can't sign), `ready` (moves in the next round). A lane's pot uses `size` (below its
 * smallest buy or minimum batch), `nextBuy`, `paused`, `locked`, `wallet`, `market` (the session is closed), `cooldown` and `gas` (a cheaper network fee is waited for until `at`, ADR 0025).
 * `other`: only `reason` says it.
 */
export const WaitCode = z.enum([
  "size",
  "fee",
  "noRoute",
  "nextBuy",
  "pot",
  "off",
  "stopped",
  "paused",
  "cap",
  "inTransitCap",
  "approval",
  "declined",
  "locked",
  "provider",
  "paper",
  "wallet",
  "ready",
  "market",
  "cooldown",
  "gas",
  "other",
]);
export type WaitCode = z.infer<typeof WaitCode>;

/** One wait in numbers; null where a figure doesn't apply or isn't known. */
export const WaitRecord = z.object({
  code: WaitCode,
  /** What is there, and what it takes: owed money and the smallest transfer, or a pot and what it buys from. */
  haveUsd: z.number().nullable(),
  needUsd: z.number().nullable(),
  /** What moving (or buying with) it would cost now, against the owner's limit. */
  costUsd: z.number().nullable(),
  costPct: z.number().nullable(),
  limitPct: z.number().nullable(),
  /** When it ends or is looked at again: the next buy, the limit's reset, the next quote. Null: no time is known. */
  at: z.string().nullable(),
});
export type WaitRecord = z.infer<typeof WaitRecord>;

export const waitRecord = (code: WaitCode, over: Partial<Omit<WaitRecord, "code">> = {}): WaitRecord => ({
  code,
  haveUsd: null,
  needUsd: null,
  costUsd: null,
  costPct: null,
  limitPct: null,
  at: null,
  ...over,
});

/** One of the owner's switches that stops money from moving between chains, in the order they are said. */
export type LaneSwitch = "crossChain" | "autoLanes" | "killSwitch" | "live" | "vault";

/** The wait code each switch is shown under. */
export const LANE_SWITCH_WAIT: Record<LaneSwitch, WaitCode> = { crossChain: "off", autoLanes: "off", killSwitch: "stopped", live: "paper", vault: "locked" };

interface SwitchSettings {
  crossChain: { enabled: boolean; autoLanes: boolean };
  killSwitch: boolean;
  tradingMode: string;
}

/** The flags a new move between chains needs: cross-chain execution, and for a lane transfer the automatic transfers. Finishing one needs neither. */
export function movesOff(cc: SwitchSettings["crossChain"], lane: boolean): "crossChain" | "autoLanes" | null {
  if (!cc.enabled) return "crossChain";
  return lane && !cc.autoLanes ? "autoLanes" : null;
}

/** What every signature needs: the emergency stop off, live trading on (the server's own switch and the owner's) and an unlocked vault. */
export function signingOff(s: SwitchSettings, now: { allowLive: boolean; vaultUnlocked: boolean }): "killSwitch" | "live" | "vault" | null {
  if (s.killSwitch) return "killSwitch";
  if (!(now.allowLive && s.tradingMode === "live")) return "live";
  return now.vaultUnlocked ? null : "vault";
}

/**
 * Which switch stops a lane transfer from starting, or null: the one reading of the owner's switches that the funder (before a quote and
 * inside the transaction that starts a transfer), the stepper (before every signature), the owner's approval and a transfer's `retry`
 * all go by. On paper nothing is signed, so only the flags and the emergency stop count.
 */
export function laneSwitchOff(s: SwitchSettings, now: { paper: boolean; allowLive: boolean; vaultUnlocked: boolean }): LaneSwitch | null {
  const flag = movesOff(s.crossChain, true);
  if (flag) return flag;
  if (now.paper) return s.killSwitch ? "killSwitch" : null;
  return signingOff(s, now);
}

/**
 * The deposit that ends a wait for size: sent in this coin to this address, enough of it stays with the waiting pot after the strategy's
 * share of deposits and the split over its lanes.
 */
export const TopUp = z.object({
  chain: ChainKey,
  address: z.string(),
  coin: StableCoin,
  /** What the pot is short of, USD. */
  missingUsd: z.number(),
  /** What to send, in the coin (a dollar each). */
  depositUsd: z.number(),
});
export type TopUp = z.infer<typeof TopUp>;

export const LaneWait = z.object({
  from: LaneAsset,
  toChain: ChainKey,
  usd: z.number(),
  /** The smallest amount that moves within the limit on the cheapest route; null when no route ever does. */
  minTransferUsd: z.number().nullable(),
  reason: z.string(),
  /** The same reason as a code and figures. Absent from older servers. */
  wait: WaitRecord.optional(),
});
export type LaneWait = z.infer<typeof LaneWait>;

export const LanePlan = z.object({
  lanes: z.array(z.object({ chain: ChainKey, bps: z.number(), usd: z.number(), local: z.boolean() })),
  transfers: z.array(LaneTransfer),
  waits: z.array(LaneWait),
  /** What the transfers made now cost, USD and % of the deposit. */
  costUsd: z.number(),
  costPct: z.number(),
});
export type LanePlan = z.infer<typeof LanePlan>;

export interface LanePlanInput {
  shares: LaneShare[];
  deposit: LaneAsset & { usd: number };
  owed?: LaneOwed[];
  routes: LaneRoute[];
  /** Most a lane transfer may cost, % of what it moves. */
  maxFeePct: number;
  /** The coin each lane's buys are paid with; a transfer that delivers the other one adds the swap on arrival. */
  preferredCoin?: Partial<Record<ChainKey, StableCoin>>;
  /** Plan only routes this engine can run (execution); false prices every route (a preview of what is possible). */
  executableOnly: boolean;
}

const round = (n: number, digits = 4) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
const same = (a: LaneAsset, b: LaneAsset) => a.chain === b.chain && a.coin === b.coin;

/** What the size rules read of a route or a path. */
export type RouteCost = Pick<LaneRoute, "fixedUsd" | "bps" | "roomUsd">;

export function routeCostUsd(r: Pick<LaneRoute, "fixedUsd" | "bps">, usd: number): number {
  return r.fixedUsd + (usd * r.bps) / 10_000;
}

/**
 * The smallest amount this route moves within `maxFeePct`: its cost, and the room the signature needs (`roomUsd`), are at most that
 * share of it. Null when the share alone is above the limit. The one figure the funder asks a quote from, the strategy's state names
 * and a preview shows.
 */
export function minTransferUsd(r: RouteCost, maxFeePct: number): number | null {
  const room = maxFeePct / 100 - r.bps / 10_000;
  if (room <= 0) return null;
  return (r.fixedUsd + (r.roomUsd ?? 0)) / room;
}

/** Whether `usd` moves on this route within the limit, room for the signature included. */
export function movesWithin(r: RouteCost, usd: number, maxFeePct: number): boolean {
  return routeCostUsd(r, usd) + (r.roomUsd ?? 0) <= (usd * maxFeePct) / 100 + 1e-9;
}

/**
 * The smallest amount that moves within `maxFeePct` on whichever of these routes needs least, up to the next cent (a minimum rounded
 * down could still be over the limit); null when no route ever does.
 */
export function smallestTransferUsd(paths: RouteCost[], maxFeePct: number): number | null {
  const mins = paths.map((p) => minTransferUsd(p, maxFeePct)).filter((m): m is number => m !== null);
  return mins.length ? Math.ceil(Math.min(...mins) * 100 - 1e-9) / 100 : null;
}

interface Path {
  legs: LaneRoute[];
  to: LaneAsset;
  fixedUsd: number;
  bps: number;
  /** The first leg's: only the transfer between chains is signed with room. */
  roomUsd?: number;
  timeSec: number;
  executable: boolean;
}

/**
 * Every way to bring `from` to `toChain`: one route to either coin, plus the swap on arrival when it delivers a coin the lane
 * doesn't buy with. A route that already lands on the wanted coin is never followed by a swap.
 */
export function lanePaths(routes: LaneRoute[], from: LaneAsset, toChain: ChainKey, preferred?: StableCoin): Path[] {
  const out: Path[] = [];
  for (const r of routes) {
    if (!same(r.from, from) || r.to.chain !== toChain || r.to.chain === from.chain) continue;
    const room = r.roomUsd === undefined ? {} : { roomUsd: r.roomUsd };
    const path: Path = { legs: [r], to: r.to, fixedUsd: r.fixedUsd, bps: r.bps, ...room, timeSec: r.timeSec, executable: r.executable };
    if (preferred && r.to.coin !== preferred) {
      const swap = routes.find((s) => s.provider === "local_swap" && same(s.from, r.to) && s.to.chain === toChain && s.to.coin === preferred);
      if (!swap) continue;
      out.push({
        legs: [r, swap],
        to: swap.to,
        fixedUsd: r.fixedUsd + swap.fixedUsd,
        bps: r.bps + swap.bps,
        ...room,
        timeSec: r.timeSec + swap.timeSec,
        executable: r.executable && swap.executable,
      });
    } else out.push(path);
  }
  return out;
}

/** The cheapest path for `usd` (ties: the faster one). */
export function cheapestPath(paths: Path[], usd: number): Path | null {
  let best: Path | null = null;
  for (const p of paths) {
    if (!best) {
      best = p;
      continue;
    }
    const a = routeCostUsd(p, usd);
    const b = routeCostUsd(best, usd);
    if (a < b - 1e-9 || (Math.abs(a - b) <= 1e-9 && p.timeSec < best.timeSec)) best = p;
  }
  return best;
}

/** Why a sum that doesn't move within the limit waits: for its cost, or, with the cost under the limit, for the room a signature needs. */
function sizeReason(usd: number, min: number | null, pct: number, maxFeePct: number): string {
  // Less than the smallest sum shown (a remainder of netting): its share of the cost says nothing.
  if (usd === 0) return "Too little to move";
  if (min === null) return `Moving it costs more than ${maxFeePct}% at any size`;
  const [need, have, share] = [min.toFixed(2), usd.toFixed(2), pct.toFixed(2)];
  return pct > maxFeePct + 1e-9
    ? `Waits until $${need}: moving $${have} costs ${share}%, the bridge fee limit (Settings › Cross-chain) is ${maxFeePct}%`
    : `Waits until $${need}: moving $${have} costs ${share}%, too close to the ${maxFeePct}% bridge fee limit (Settings › Cross-chain) to be signed safely`;
}

/**
 * What is owed to lanes on other chains, per source asset and destination chain: the cheapest route that moves it within the limit,
 * or why it waits (and the amount it waits for). Rows of the same source and destination are one amount, so one fixed fee pays for
 * all of them.
 */
export function planOwed(
  owed: LaneOwed[],
  routes: LaneRoute[],
  maxFeePct: number,
  preferredCoin: Partial<Record<ChainKey, StableCoin>> | undefined,
  executableOnly: boolean,
): { transfers: LaneTransfer[]; waits: LaneWait[] } {
  const merged = new Map<string, LaneOwed>();
  for (const o of owed) {
    if (o.usd <= 0 || o.from.chain === o.toChain) continue;
    const k = `${o.from.chain}:${o.from.coin}>${o.toChain}`;
    const cur = merged.get(k);
    merged.set(k, cur ? { ...cur, usd: cur.usd + o.usd } : { ...o });
  }

  const transfers: LaneTransfer[] = [];
  const waits: LaneWait[] = [];
  for (const o of merged.values()) {
    const usd = round(o.usd);
    const paths = lanePaths(routes, o.from, o.toChain, preferredCoin?.[o.toChain]).filter((p) => !executableOnly || p.executable);
    const best = cheapestPath(paths, usd);
    if (!best) {
      waits.push({
        ...o,
        usd,
        minTransferUsd: null,
        reason: executableOnly ? "No route this engine can run yet" : "No route between these chains",
        wait: waitRecord("noRoute", { haveUsd: usd, limitPct: maxFeePct }),
      });
      continue;
    }
    const cost = routeCostUsd(best, usd);
    const pct = (100 * cost) / usd;
    if (!movesWithin(best, usd, maxFeePct)) {
      // The cheapest route for this amount may not be the one with the smallest minimum: say the smallest the owner can reach.
      const min = smallestTransferUsd(paths, maxFeePct);
      waits.push({
        ...o,
        usd,
        minTransferUsd: min,
        reason: sizeReason(usd, min, pct, maxFeePct),
        wait: waitRecord(min === null ? "noRoute" : "size", {
          haveUsd: usd,
          needUsd: min,
          costUsd: round(cost),
          costPct: usd === 0 ? null : round(pct, 3),
          limitPct: maxFeePct,
        }),
      });
      continue;
    }
    transfers.push({
      from: o.from,
      to: best.to,
      providers: best.legs.map((l) => l.provider),
      usd,
      costUsd: round(cost),
      costPct: round(pct, 3),
      timeSec: best.timeSec,
      executable: best.executable,
    });
  }
  return { transfers, waits };
}

/**
 * Which of these owed amounts would move within the limit, each judged alone, as the transfer of its own it would be (rows are never
 * merged here: real and test money of one source and destination are two transfers). What a lane can count on receiving now: an
 * amount that can't move yet justifies no move of the others.
 */
export function movableOwed<T extends LaneOwed>(owed: T[], routes: LaneRoute[], maxFeePct: number): T[] {
  return owed.filter((o) => planOwed([o], routes, maxFeePct, undefined, true).transfers.length > 0);
}

/**
 * Splits a deposit over the lanes and decides, for every share owed to a lane on another chain, whether to move it now or let it
 * wait. Money owed from earlier deposits on the same asset is moved together with this deposit's share (one fixed fee).
 */
export function planLanes(i: LanePlanInput): LanePlan {
  const total = i.shares.reduce((s, x) => s + x.bps, 0);
  if (total !== 10_000) throw new Error(`Lane shares must add up to 100% (got ${total / 100}%)`);
  if (new Set(i.shares.map((s) => s.chain)).size !== i.shares.length) throw new Error("Each chain once");

  const lanes = i.shares.map((s) => ({
    chain: s.chain,
    bps: s.bps,
    usd: round((i.deposit.usd * s.bps) / 10_000),
    local: s.chain === i.deposit.chain,
  }));

  // What each lane is owed from each source asset: this deposit's shares plus what waits from before.
  const owed: LaneOwed[] = [...(i.owed ?? [])];
  for (const l of lanes) if (!l.local) owed.push({ from: { chain: i.deposit.chain, coin: i.deposit.coin }, toChain: l.chain, usd: l.usd });
  const { transfers, waits } = planOwed(owed, i.routes, i.maxFeePct, i.preferredCoin, i.executableOnly);

  const costUsd = round(transfers.reduce((s, t) => s + t.costUsd, 0));
  return { lanes, transfers, waits, costUsd, costPct: i.deposit.usd > 0 ? round((100 * costUsd) / i.deposit.usd, 3) : 0 };
}

// ---------- preview ----------

export const LANE_PREVIEW_SIZES = [2, 10, 100, 1_000] as const;

export const LanePreviewRequest = z
  .strictObject({
    /** The basket's weight on each chain (its tokens' weights summed per chain), 100% in all. */
    shares: z.array(LaneShare).min(1).max(10),
    /** The deposit to split: where it lands, in which coin, how much. */
    deposit: z.strictObject({ chain: ChainKey, coin: StableCoin, usd: z.number().positive().max(1_000_000) }),
    /** Most a lane transfer may cost, % of what it moves. Default: Settings > Cross-chain, maxBridgeFeePct. */
    maxFeePct: z.number().min(0.01).max(5).optional(),
    /** The coin each lane buys with (for example USDC for stocks on Solana). */
    preferredCoin: z.partialRecord(ChainKey, StableCoin).optional(),
    /** Deposit sizes the scenarios compare, USD. */
    sizesUsd: z.array(z.number().positive().max(1_000_000)).min(1).max(6).optional(),
  })
  .describe("Split a deposit over a basket's chains and price moving each share there. Read-only.");
export type LanePreviewRequest = z.infer<typeof LanePreviewRequest>;

export const LaneScenario = z.object({
  deposit: LaneAsset,
  usd: z.number(),
  /** What moving the other lanes' shares costs now (waiting shares cost nothing yet). */
  costUsd: z.number(),
  costPct: z.number(),
  /** Of the deposit, what moves now and what waits for later deposits. */
  movedUsd: z.number(),
  waitingUsd: z.number(),
  /**
   * The cost once waiting shares are moved at their minimum, % of the deposit: what a stream of deposits this size pays over
   * time. Null when some share can never move within the limit.
   */
  steadyCostPct: z.number().nullable(),
  /** Every transfer it needs can run on this engine now: the ones it makes, and the ones its waiting shares will make later. */
  executable: z.boolean(),
});
export type LaneScenario = z.infer<typeof LaneScenario>;

export const LanePreview = z.object({
  plan: LanePlan,
  scenarios: z.array(LaneScenario),
  /** Sending each lane's share straight to its chain: no transfer, no fee; one deposit per chain. */
  splitDeposit: z.array(z.object({ chain: ChainKey, usd: z.number() })),
  routes: z.array(LaneRoute),
  maxFeePct: z.number(),
  notes: z.array(z.string()),
});
export type LanePreview = z.infer<typeof LanePreview>;

/** What a stream of such deposits pays per deposit once waiting shares move at their minimum size. */
function steadyCostPct(plan: LanePlan, input: LanePlanInput): number | null {
  let cost = plan.costUsd;
  for (const w of plan.waits) {
    if (w.minTransferUsd === null) return null;
    // A share that waits moves once it reaches its minimum: per dollar it then pays the limit's share at most.
    const paths = lanePaths(input.routes, w.from, w.toChain, input.preferredCoin?.[w.toChain]).filter((p) => !input.executableOnly || p.executable);
    const best = cheapestPath(paths, w.minTransferUsd);
    if (!best) return null;
    cost += (w.usd * routeCostUsd(best, w.minTransferUsd)) / w.minTransferUsd;
  }
  return round((100 * cost) / input.deposit.usd, 3);
}

/**
 * The preview the panel and MCP show: the plan for the deposit asked about, and the same basket fed from every stablecoin on its
 * chains at a few sizes, priced on every known route (also those this engine can't run yet: they say so).
 */
export function previewLanes(req: LanePreviewRequest, routes: LaneRoute[], defaultMaxFeePct: number): LanePreview {
  const maxFeePct = req.maxFeePct ?? defaultMaxFeePct;
  const base = { shares: req.shares, routes, maxFeePct, executableOnly: false, ...(req.preferredCoin && { preferredCoin: req.preferredCoin }) };
  const plan = planLanes({ ...base, deposit: req.deposit });

  const chains = [...new Set([req.deposit.chain, ...req.shares.map((s) => s.chain)])];
  const sizes = req.sizesUsd ?? [...LANE_PREVIEW_SIZES];
  const scenarios: LaneScenario[] = [];
  for (const chain of chains) {
    for (const coin of StableCoin.options) {
      if (!laneCoinAddress(chain, coin)) continue;
      for (const usd of sizes) {
        const input: LanePlanInput = { ...base, deposit: { chain, coin, usd } };
        const p = planLanes(input);
        const movedUsd = round(p.transfers.reduce((s, t) => s + t.usd, 0));
        scenarios.push({
          deposit: { chain, coin },
          usd,
          costUsd: p.costUsd,
          costPct: p.costPct,
          movedUsd,
          waitingUsd: round(p.waits.reduce((s, w) => s + w.usd, 0)),
          steadyCostPct: steadyCostPct(p, input),
          executable:
            p.transfers.every((t) => t.executable) &&
            p.waits.every((w) => lanePaths(routes, w.from, w.toChain, req.preferredCoin?.[w.toChain]).some((x) => x.executable)),
        });
      }
    }
  }

  const notes: string[] = [];
  if (routes.some((r) => r.from.chain !== r.to.chain && !r.executable))
    notes.push("Some routes are priced but can't run on this engine yet: lane transfers are a preview until they can.");
  return {
    plan,
    scenarios,
    splitDeposit: req.shares.map((s) => ({ chain: s.chain, usd: round((req.deposit.usd * s.bps) / 10_000) })),
    routes,
    maxFeePct,
    notes,
  };
}

/** The stablecoin addresses of a chain by coin, from CHAIN_STABLES. */
export function laneCoinAddress(chain: ChainKey, coin: StableCoin): string | null {
  return CHAIN_STABLES[chain].find((s) => s.symbol === coin)?.address ?? null;
}

// ---------- baskets across chains ----------

/** What the lane functions read of a basket item; BasketItem (api.ts, which imports this file) has more. */
export interface LaneBasketItem {
  token: string;
  weightBps: number;
  chain?: ChainKey | undefined;
}
export interface LaneBasket<I extends LaneBasketItem = LaneBasketItem> {
  chain: ChainKey;
  items: I[];
}

/** The chain a basket item is bought on: its own, else the basket's. The stablecoin share counts as the home chain's, which keeps the home chain a lane. */
export function itemChain(item: Pick<LaneBasketItem, "token" | "chain">, basket: Pick<LaneBasket, "chain">): ChainKey {
  return item.token === CASH ? basket.chain : (item.chain ?? basket.chain);
}

/** The chains a basket touches: its home chain first (always, it holds the stablecoin share and the primary wallet), then the others in order. */
export function basketChains(basket: LaneBasket): ChainKey[] {
  const out: ChainKey[] = [basket.chain];
  for (const item of basket.items) {
    const chain = itemChain(item, basket);
    if (!out.includes(chain)) out.push(chain);
  }
  return out;
}

/** Whether the basket has a token on a chain other than its home chain. */
export function isMultiChain(basket: LaneBasket): boolean {
  return basket.items.some((i) => itemChain(i, basket) !== basket.chain);
}

/**
 * The weight of the tokens on each chain the basket's items are on, summed; chains with no weight are left out. The stablecoin share
 * is no lane's: it stays on the chain a deposit landed on (`cashBps`), so these add up to 100% less that share.
 */
export function laneShares(basket: LaneBasket): LaneShare[] {
  const bps = new Map<ChainKey, number>();
  for (const item of basket.items) {
    if (item.token === CASH) continue;
    bps.set(itemChain(item, basket), (bps.get(itemChain(item, basket)) ?? 0) + item.weightBps);
  }
  return basketChains(basket)
    .filter((chain) => bps.has(chain))
    .map((chain) => ({ chain, bps: bps.get(chain)! }));
}

/** The basket's stablecoin share, bps: kept as stablecoins on whichever lane a deposit lands, never moved to another chain. */
export function cashBps(basket: Pick<LaneBasket, "items">): number {
  return basket.items.reduce((sum, item) => (item.token === CASH ? sum + item.weightBps : sum), 0);
}

/**
 * The basket as one lane sees it: only the tokens on `chain`, their weights scaled back to 100% (what the rounding leaves goes to the
 * largest item), and no item naming a chain: on its own chain every token is just the basket's. The stablecoin share is not in it: a
 * deposit sets it aside where it lands. Everything else of the basket is kept.
 */
export function subBasket<I extends LaneBasketItem, B extends LaneBasket<I>>(basket: B, chain: ChainKey): B {
  const mine = basket.items.filter((i) => i.token !== CASH && itemChain(i, basket) === chain);
  const total = mine.reduce((sum, i) => sum + i.weightBps, 0);
  const scaled = mine.map((i) => Math.floor((i.weightBps * 10_000) / total));
  if (mine.length > 0) {
    let largest = 0;
    for (let k = 1; k < mine.length; k++) if (mine[k]!.weightBps > mine[largest]!.weightBps) largest = k;
    scaled[largest] = scaled[largest]! + (10_000 - scaled.reduce((sum, w) => sum + w, 0));
  }
  const items = mine.map(({ chain: _own, ...item }, k) => ({ ...item, weightBps: scaled[k]! }));
  return { ...basket, chain, items } as unknown as B;
}

/**
 * A deposit's amount over the lanes, in base units, parts adding up to it exactly: every other lane's part is rounded down, the
 * lane the money landed on takes what is left (so rounding never costs the owner a unit, and the part that buys at once is the
 * largest). A deposit on a chain the basket has no weight on gives the left-over to its largest lane. Parts of 0 are left out.
 */
export function splitDeposit(amount: bigint, shares: LaneShare[], depositChain: ChainKey): { chain: ChainKey; amount: bigint }[] {
  if (amount < 0n) throw new Error("A deposit can't be negative");
  const total = shares.reduce((sum, x) => sum + x.bps, 0);
  if (total !== 10_000) throw new Error(`Lane shares must add up to 100% (got ${total / 100}%)`);
  const parts = shares.map((x) => ({ chain: x.chain, bps: x.bps, amount: x.chain === depositChain ? 0n : (amount * BigInt(x.bps)) / 10_000n }));
  const rest = amount - parts.reduce((sum, x) => sum + x.amount, 0n);
  let takes = parts.find((x) => x.chain === depositChain);
  if (!takes) {
    takes = parts[0]!;
    for (const x of parts) if (x.bps > takes.bps) takes = x;
  }
  takes.amount += rest;
  const local = parts.filter((x) => x.chain === depositChain);
  const others = parts.filter((x) => x.chain !== depositChain);
  return [...local, ...others].filter((x) => x.amount > 0n).map(({ chain, amount }) => ({ chain, amount }));
}
