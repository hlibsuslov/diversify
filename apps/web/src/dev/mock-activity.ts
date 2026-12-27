/**
 * Dev-only: coherent batches for the Activity page (deposit -> batch -> buys -> forwards) and the two
 * activity endpoints over them. The shared rules (batch health, delivery state) are the server's own.
 */
import {
  batchFees,
  batchHealth,
  batchProgress,
  batchTiming,
  CHAINS,
  legDelivery,
  NATIVE,
  type ActivityFeedItem,
  type ActivityFeedPage,
  type ActivityMove,
  type ActivityTrace,
  type AddressBookEntry,
  type BatchSummary,
  type BridgeOp,
  type BatchTiming,
  type Basket,
  type ChainKey,
  type Deposit,
  type Execution,
  type StepTiming,
  type Strategy,
  type TraceSource,
  type Wallet,
} from "@diversify/shared";
import { hex, iso, T } from "./mock-data";
import { AAPLX, mockMoveView, MOVE_ID, moveScene, SPCXB } from "./mock-move";
import { showcaseBatches } from "./mock-showcase";

const SOL_USDT_ASSET = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const BSC_USDT_ASSET = "0x55d398326f99059ff775485246999027b3197955";

const MIN = 60_000;

interface Deps {
  db: {
    bridges: BridgeOp[];
    wallets: Wallet[];
    strategies: Strategy[];
    baskets: Basket[];
    addressBook: AddressBookEntry[];
    deposits: Deposit[];
    executions: Execution[];
  };
  info: (chain: ChainKey, asset: string) => { symbol: string; decimals: number; price: number };
  /** ?mock=errors: the same failures on several buys and chains, to see them grouped. */
  errors?: boolean;
  flags?: ReadonlySet<string>;
}

interface Credit {
  id: string;
  kind: TraceSource["kind"];
  asset: string;
  amount: string;
  usdValue: number;
  depositId: string | null;
  returnedFrom: string | null;
  reason: string | null;
  at: string;
  moveId?: string | undefined;
}
interface MockBatch {
  id: string;
  strategyId: string;
  basketId: string | null;
  totalUsd: number;
  createdAt: string;
  credits: Credit[];
  plan: { legs: { asset: string; shareBps: number; targetWeightBps: number }[]; gasTopUp: string | null; feeEstimateUsd: number };
}

type SourceSpec =
  | { kind: "deposit"; asset: string; usd: number; share?: number }
  | { kind: "wallet"; asset: string; usd: number; moveId?: string }
  | { kind: "returned"; asset: string; usd: number; from: string; reason: string };
interface LegSpec {
  out: string;
  usd: number;
  /** The swap paid the strategy's address itself: no forward child. */
  direct?: boolean;
  /** Direct buy whose received amount couldn't be measured: shown as the guaranteed minimum. */
  unmeasured?: boolean;
  status?: Execution["status"];
  error?: string;
  /** Status of the transfer after a confirmed buy (default confirmed). */
  forward?: Execution["status"];
  forwardError?: string;
  /** The coin's fee reserve kept this much of the bought amount: the transfer sent the rest. */
  forwardKept?: number;
  /** A buy the engine tries again in this many minutes (a retry, a rate limit), or that waits for the market until then. */
  retryInMin?: number;
  notBeforeInMin?: number;
}

export interface BatchSpec {
  id: string;
  strategyId: string;
  minsAgo: number;
  sources: SourceSpec[];
  legs: LegSpec[];
  gasTopUp?: { usd: number };
  /** A lane's batch: bought on its chain, by that lane's wallet. */
  lane?: ChainKey;
}

/** Minutes since a clock time of the move scene's day. */
const minsSince = (clock: string) =>
  Math.max(1, (Date.now() - Date.parse(`${new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10)}T${clock}Z`)) / MIN);

export function createActivityMock({ db, info, errors = false, flags = new Set() }: Deps) {
  const batches: MockBatch[] = [];
  /** The engine's own timing of a waiting buy, which the public execution doesn't carry: what batchProgress reads on the server. */
  const waits = new Map<string, { retryAt: string | null; notBefore: string | null }>();
  let counter = 0;
  const units = (human: number, decimals: number) => (BigInt(Math.round(human * 1e6)) * 10n ** BigInt(Math.max(0, decimals - 6))).toString();
  const txHash = (chain: ChainKey) => (chain === "solana" ? `5${hex(87)}` : `0x${hex(64)}`);
  const address = (chain: ChainKey) => (chain === "solana" ? `9${hex(42)}` : `0x${hex(40)}`);
  const strategyOf = (id: string) => db.strategies.find((s) => s.id === id);
  const walletOf = (id: string) => db.wallets.find((w) => w.id === id);

  function execution(p: Partial<Execution> & Pick<Execution, "kind" | "status" | "chain" | "walletId" | "assetIn" | "amountIn" | "createdAt">): Execution {
    return {
      id: `x_act_${++counter}`,
      mode: "paper",
      depositId: null,
      strategyId: null,
      batchId: null,
      parentId: null,
      assetOut: null,
      expectedOut: null,
      minOut: null,
      actualOut: null,
      toAddress: null,
      dex: null,
      route: null,
      priceImpactBps: null,
      usdValue: null,
      txHash: null,
      feeNative: null,
      feeUsd: null,
      error: null,
      attempts: 1,
      updatedAt: p.createdAt,
      ...p,
    };
  }

  function addBatch(opts: BatchSpec) {
    // With ?mock=strategies-N some demo strategies don't exist; their history is simply left out.
    const s = strategyOf(opts.strategyId);
    if (!s) return;
    const chain = opts.lane ?? s.chain;
    const w = walletOf(s.lanes.find((l) => l.chain === chain)?.walletId ?? s.walletId)!;
    const at = iso(opts.minsAgo * MIN);
    const basketId = s.allocation.mode === "basket" ? s.allocation.basketId : (s.allocation.basketIds[0] ?? null);
    const inAsset = opts.sources[0]!.asset;
    const forwardTo = s.destination.mode === "forward" ? s.destination.address : null;

    const credits: Credit[] = opts.sources.map((x, i) => {
      const usd = x.kind === "deposit" ? x.usd * (x.share ?? 1) : x.usd;
      const credit: Credit = {
        id: `c_act_${opts.id}_${i}`,
        kind: x.kind,
        moveId: x.kind === "wallet" ? x.moveId : undefined,
        asset: x.asset,
        amount: units(usd / info(chain, x.asset).price, info(chain, x.asset).decimals),
        usdValue: Math.round(usd * 100) / 100,
        depositId: null,
        returnedFrom: x.kind === "returned" ? x.from : null,
        reason: x.kind === "returned" ? x.reason : null,
        at: iso((opts.minsAgo + 4 - i) * MIN),
      };
      if (x.kind === "deposit") {
        const dep: Deposit = {
          id: `d_act_${opts.id}_${i}`,
          chain,
          walletId: w.id,
          txHash: txHash(chain),
          logIndex: 0,
          asset: x.asset,
          symbol: info(chain, x.asset).symbol,
          decimals: info(chain, x.asset).decimals,
          amount: units(x.usd / info(chain, x.asset).price, info(chain, x.asset).decimals),
          fromAddress: address(chain),
          blockNumber: String(21_500_000 + counter),
          status: "confirmed",
          usdValue: x.usd,
          simulated: false,
          detectedAt: iso((opts.minsAgo + 6 - i) * MIN),
        };
        db.deposits.unshift(dep);
        credit.depositId = dep.id;
      }
      return credit;
    });

    const totalUsd = credits.reduce((n, c) => n + c.usdValue, 0);
    const weightOf = (token: string) => db.baskets.find((b) => b.id === basketId)?.items.find((i) => i.token === token)?.weightBps ?? 0;
    const legTotal = opts.legs.reduce((n, l) => n + l.usd, 0);
    // Like the engine: every asset in the pot is split across the legs, so two assets and one token make two buys.
    const byAsset = new Map<string, number>();
    for (const c of credits) byAsset.set(c.asset, (byAsset.get(c.asset) ?? 0) + c.usdValue);
    const gasFrom = [...byAsset.entries()].filter(([a]) => a !== NATIVE).sort((a, b) => b[1] - a[1])[0]?.[0] ?? inAsset;
    batches.push({
      id: opts.id,
      strategyId: s.id,
      basketId,
      totalUsd: Math.round(totalUsd * 100) / 100,
      createdAt: at,
      credits,
      plan: {
        legs: opts.legs.map((l) => ({ asset: l.out, shareBps: Math.round((l.usd / legTotal) * 10_000), targetWeightBps: weightOf(l.out) })),
        gasTopUp: opts.gasTopUp ? units(opts.gasTopUp.usd / info(chain, gasFrom).price, info(chain, gasFrom).decimals) : null,
        feeEstimateUsd: Math.round(opts.legs.length * byAsset.size * 0.42 * 100) / 100,
      },
    });

    const common = { chain, walletId: w.id, strategyId: s.id, batchId: opts.id, createdAt: at };
    if (opts.gasTopUp) {
      const native = info(chain, NATIVE);
      const from = info(chain, gasFrom);
      db.executions.unshift(
        execution({
          ...common,
          kind: "gas_topup",
          status: "confirmed",
          assetIn: gasFrom,
          assetOut: NATIVE,
          amountIn: units(opts.gasTopUp.usd / from.price, from.decimals),
          usdValue: opts.gasTopUp.usd,
          actualOut: units(opts.gasTopUp.usd / native.price, native.decimals),
          expectedOut: units(opts.gasTopUp.usd / native.price, native.decimals),
          dex: CHAINS[chain].dexes[0] ?? null,
          route: `${from.symbol} > ${native.symbol}`,
          txHash: txHash(chain),
          feeUsd: 0.31,
          priceImpactBps: 8,
        }),
      );
    }
    for (const [asset, assetUsd] of byAsset) {
      const from = info(chain, asset);
      for (const leg of opts.legs) {
        const usd = Math.round(((leg.usd * assetUsd) / totalUsd) * 100) / 100;
        const out = info(chain, leg.out);
        const status = leg.status ?? "confirmed";
        const done = status === "confirmed";
        const received = units((usd * 0.994) / out.price, out.decimals);
        const buy = execution({
          ...common,
          kind: "auto_buy",
          status,
          assetIn: asset,
          assetOut: leg.out,
          amountIn: units(usd / from.price, from.decimals),
          usdValue: usd,
          toAddress: forwardTo,
          expectedOut: received,
          minOut: units((usd * 0.985) / out.price, out.decimals),
          actualOut: done ? received : null,
          dex: CHAINS[chain].dexes[0] ?? null,
          route: `${from.symbol} > ${out.symbol}`,
          priceImpactBps: 14,
          txHash: done || status === "submitted" ? txHash(chain) : null,
          feeUsd: done ? 0.34 : null,
          error: leg.error ?? null,
          attempts: status === "failed" ? 3 : 1,
          ...(forwardTo ? { delivery: leg.direct ? "direct" : "forward" } : {}),
          ...(leg.direct && leg.unmeasured && done ? { actualOut: units((usd * 0.985) / out.price, out.decimals), outMeasured: false } : {}),
        });
        db.executions.unshift(buy);
        if (leg.retryInMin !== undefined || leg.notBeforeInMin !== undefined)
          waits.set(buy.id, {
            retryAt: leg.retryInMin !== undefined ? iso(-leg.retryInMin * MIN) : null,
            notBefore: leg.notBeforeInMin !== undefined ? iso(-leg.notBeforeInMin * MIN) : null,
          });
        if (done && forwardTo && !leg.direct) {
          const fwdStatus = leg.forward ?? "confirmed";
          const kept = leg.forwardKept ?? 0;
          const sent = (BigInt(received) - BigInt(units(kept, out.decimals))).toString();
          db.executions.unshift(
            execution({
              ...common,
              batchId: null,
              createdAt: iso((opts.minsAgo - 1) * MIN),
              kind: "forward",
              status: fwdStatus,
              parentId: buy.id,
              assetIn: leg.out,
              amountIn: sent,
              toAddress: forwardTo,
              usdValue: usd,
              route: `→ ${forwardTo}`,
              actualOut: fwdStatus === "confirmed" ? sent : null,
              txHash: fwdStatus === "confirmed" || fwdStatus === "submitted" ? txHash(chain) : null,
              feeUsd: fwdStatus === "confirmed" ? 0.12 : null,
              error: leg.forwardError ?? null,
              ...(kept ? { note: `Kept ${kept} ${out.symbol} on the wallet for network fees; it follows once the wallet has room` } : {}),
              attempts: fwdStatus === "failed" ? 3 : 1,
            }),
          );
        }
      }
    }
  }

  // ---- scenarios, oldest first so the newest ends up on top ----
  const usdc = T.usdc;
  const s2 = "s_sol";
  addBatch({
    id: "batch_act_returned",
    strategyId: s2,
    minsAgo: 20 * 60,
    sources: [{ kind: "deposit", asset: NATIVE, usd: 60 }],
    legs: [
      { out: T.jup, usd: 40, status: "skipped", error: "Deferred: Price impact 4.80% exceeds the 3.00% limit; returned to the pot" },
      { out: T.bonk, usd: 20 },
    ],
  });
  // Missing when ?mock=strategies-N leaves out s_sol; the batch below is then left out as well.
  const skippedBuy = db.executions.find((e) => e.batchId === "batch_act_returned" && e.status === "skipped");
  addBatch({
    id: "batch_act_wallet",
    strategyId: s2,
    minsAgo: 19 * 60,
    sources: [
      { kind: "returned", asset: NATIVE, usd: 40, from: skippedBuy?.id ?? "", reason: "Price impact 4.80% exceeds the 3.00% limit" },
      { kind: "wallet", asset: NATIVE, usd: 25 },
    ],
    legs: [
      { out: T.jup, usd: 32.5 },
      { out: T.bonk, usd: 19.5 },
      { out: T.wif, usd: 13 },
    ],
  });
  addBatch({
    id: "batch_act_hold",
    strategyId: "s_week",
    minsAgo: 9 * 60,
    sources: [
      { kind: "deposit", asset: NATIVE, usd: 112.4, share: 0.25 },
      { kind: "deposit", asset: usdc, usd: 88, share: 0.25 },
    ],
    legs: [{ out: T.link, usd: 50.1 }],
  });
  addBatch({
    id: "batch_act_partial",
    strategyId: "s_week",
    minsAgo: 4 * 60,
    sources: [{ kind: "deposit", asset: usdc, usd: 150, share: 0.25 }],
    gasTopUp: { usd: 3.2 },
    legs: [
      { out: T.link, usd: 20 },
      { out: T.uni, usd: 14.3, status: "failed", error: "Simulation failed (swap): execution reverted: INSUFFICIENT_OUTPUT_AMOUNT" },
    ],
  });
  if (errors) {
    // Production texts, 2026-12-18: Jupiter's answer for a token with no market on Solana, and a public node's rate limit.
    const noRoute = "Jupiter quote failed (HTTP 400): No routes found";
    addBatch({
      id: "batch_act_errors_sol",
      strategyId: s2,
      minsAgo: 3 * 60,
      sources: [{ kind: "deposit", asset: NATIVE, usd: 90 }],
      legs: [
        { out: T.jup, usd: 30, status: "failed", error: noRoute },
        { out: T.bonk, usd: 30, status: "failed", error: noRoute },
        { out: T.wif, usd: 30, status: "failed", error: "HTTP error (429): Too Many Requests" },
      ],
    });
    addBatch({
      id: "batch_act_errors_bsc",
      strategyId: "s_daily",
      minsAgo: 2 * 60,
      sources: [{ kind: "deposit", asset: NATIVE, usd: 40, share: 0.25 }],
      legs: [{ out: T.cake, usd: 10, status: "failed", error: "KyberSwap route failed (HTTP 400): route not found, code 4008" }],
    });
  }
  addBatch({
    id: "batch_act_delivered",
    strategyId: "s_fwd",
    minsAgo: 70,
    sources: [{ kind: "deposit", asset: usdc, usd: 213.6, share: 0.1 }],
    legs: [
      { out: T.link, usd: 8.54 },
      { out: T.uni, usd: 6.41 },
      { out: T.aave, usd: 6.41 },
    ],
  });
  addBatch({
    id: "batch_act_failed_fwd",
    strategyId: "s_fwd",
    minsAgo: 25,
    sources: [{ kind: "deposit", asset: NATIVE, usd: 342, share: 0.1 }],
    legs: [
      { out: T.link, usd: 13.7 },
      { out: T.uni, usd: 10.3, forward: "failed", forwardError: "On-chain failure (transfer): execution reverted" },
      { out: T.aave, usd: 10.2 },
      { out: NATIVE, usd: 6, forwardKept: 0.0005 },
    ],
  });
  addBatch({
    id: "batch_act_direct",
    strategyId: "s_fwd",
    minsAgo: 3,
    sources: [{ kind: "deposit", asset: usdc, usd: 180, share: 0.1 }],
    legs: [
      { out: T.link, usd: 7.2, direct: true },
      { out: T.uni, usd: 5.4, direct: true, unmeasured: true },
      { out: T.aave, usd: 5.4, direct: true },
    ],
  });
  addBatch({
    id: "batch_act_sending",
    strategyId: "s_fwd",
    minsAgo: 6,
    sources: [{ kind: "deposit", asset: usdc, usd: 150, share: 0.1 }],
    legs: [
      { out: T.link, usd: 6 },
      { out: T.uni, usd: 4.5, forward: "submitted" },
      { out: T.aave, usd: 4.5, forward: "pending" },
    ],
  });

  // Running now: a stock buy waits for the US session while the rest is bought.
  addBatch({
    id: "batch_act_market",
    strategyId: "s_week",
    minsAgo: 12,
    sources: [{ kind: "deposit", asset: usdc, usd: 120, share: 0.25 }],
    legs: [
      { out: T.link, usd: 10 },
      {
        out: T.tsla,
        usd: 10,
        status: "pending",
        error: "Waiting for the US market to open (stock leg): buys from 14:30 UTC",
        notBeforeInMin: 170,
        retryInMin: 170,
      },
      {
        out: T.aapl,
        usd: 10,
        status: "pending",
        error: "Waiting for the US market to open (stock leg): buys from 14:30 UTC",
        notBeforeInMin: 170,
        retryInMin: 170,
      },
    ],
  });
  // Running now on Solana: two bought, one on the chain, one in line.
  addBatch({
    id: "batch_act_running",
    strategyId: s2,
    minsAgo: 4,
    sources: [{ kind: "deposit", asset: NATIVE, usd: 40 }],
    legs: [
      { out: T.jup, usd: 12 },
      { out: T.bonk, usd: 10 },
      { out: T.wif, usd: 10, status: "submitted" },
      { out: T.vx, usd: 8, status: "pending" },
    ],
  });

  if (flags.has("showcase")) for (const spec of showcaseBatches()) addBatch(spec);

  // Withdrawals outside any batch: one to a saved destination (its own mark in the feed), one to an address nobody named.
  function addWithdraw(opts: { walletId: string; to: string; asset: string; usd: number; minsAgo: number }) {
    const w = walletOf(opts.walletId);
    if (!w) return;
    const meta = info(w.chain, opts.asset);
    db.executions.unshift(
      execution({
        kind: "withdraw",
        status: "confirmed",
        mode: "live",
        chain: w.chain,
        walletId: w.id,
        assetIn: opts.asset,
        amountIn: units(opts.usd / meta.price, meta.decimals),
        actualOut: units(opts.usd / meta.price, meta.decimals),
        toAddress: opts.to,
        usdValue: opts.usd,
        route: `→ ${opts.to}`,
        txHash: txHash(w.chain),
        feeUsd: 0.42,
        createdAt: iso(opts.minsAgo * MIN),
      }),
    );
  }
  const exchange = db.addressBook.find((e) => e.id === "a_cex");
  if (exchange) addWithdraw({ walletId: "w_eth1", to: exchange.address, asset: usdc, usd: 120, minsAgo: 45 });
  addWithdraw({ walletId: "w_eth1", to: "0x3c4be2d7e0a91f58c6b1d2e7f94a0b6c58d1e2f3", asset: usdc, usd: 64.5, minsAgo: 26 * 60 });

  // The older seeded executions carry made-up batch ids that mix wallets: they stay plain rows.
  for (const e of db.executions) if (e.batchId !== null && !batches.some((b) => b.id === e.batchId)) e.batchId = null;

  /** Batches started later in this mock session (simulated deposits, run now): one wallet-funded source per asset. */
  function adoptNew() {
    const known = new Set(batches.map((b) => b.id));
    const fresh = new Map<string, Execution[]>();
    for (const e of db.executions) if (e.batchId !== null && !known.has(e.batchId)) fresh.set(e.batchId, [...(fresh.get(e.batchId) ?? []), e]);
    for (const [id, legs] of fresh) {
      const buys = legs.filter((e) => e.kind === "auto_buy");
      const first = buys[0] ?? legs[0]!;
      const strategy = strategyOf(first.strategyId ?? "");
      const at = legs.map((e) => e.createdAt).sort()[0]!;
      const byAsset = new Map<string, { amount: bigint; usd: number }>();
      for (const e of buys)
        byAsset.set(e.assetIn, {
          amount: (byAsset.get(e.assetIn)?.amount ?? 0n) + BigInt(e.amountIn),
          usd: (byAsset.get(e.assetIn)?.usd ?? 0) + (e.usdValue ?? 0),
        });
      const totalUsd = [...byAsset.values()].reduce((n, v) => n + v.usd, 0);
      const tokens = [...new Set(buys.map((e) => e.assetOut ?? ""))];
      batches.push({
        id,
        strategyId: first.strategyId ?? "",
        basketId: strategy ? (strategy.allocation.mode === "basket" ? strategy.allocation.basketId : (strategy.allocation.basketIds[0] ?? null)) : null,
        totalUsd: Math.round(totalUsd * 100) / 100,
        createdAt: at,
        credits: [...byAsset].map(([asset, v], i) => ({
          id: `c_new_${id}_${i}`,
          kind: "wallet" as const,
          asset,
          amount: v.amount.toString(),
          usdValue: Math.round(v.usd * 100) / 100,
          depositId: null,
          returnedFrom: null,
          reason: null,
          at,
        })),
        plan: { legs: tokens.map((asset) => ({ asset, shareBps: Math.round(10_000 / tokens.length), targetWeightBps: 0 })), gasTopUp: null, feeEstimateUsd: 0 },
      });
    }
  }

  // ---------------------------------------------------------------- views

  const batchExecutions = (b: MockBatch) => db.executions.filter((e) => e.batchId === b.id).sort((a, c) => a.createdAt.localeCompare(c.createdAt));
  const forwardOf = (parentId: string) => db.executions.find((e) => e.parentId === parentId && e.kind === "forward") ?? null;
  const labelOf = (chain: ChainKey, addr: string | null) =>
    addr ? (db.addressBook.find((e) => e.chain === chain && e.address.toLowerCase() === addr.toLowerCase())?.label ?? null) : null;

  function deliveryOf(b: MockBatch, leg: Execution) {
    const w = walletOf(strategyOf(b.strategyId)?.walletId ?? "");
    return legDelivery(leg, forwardOf(leg.id), {
      destination: labelOf(leg.chain, leg.toAddress),
      walletLabel: w?.label ?? null,
      walletAddress: w?.address ?? null,
      walletIsVault: w?.keySource === "contract",
    });
  }

  function summary(b: MockBatch): BatchSummary {
    const s = strategyOf(b.strategyId);
    const legs = batchExecutions(b);
    const buys = legs.filter((e) => e.kind === "auto_buy");
    const children = legs.map((e) => forwardOf(e.id)).filter((e): e is Execution => e !== null);
    const grouped = new Map<string, BatchSummary["sources"][number]>();
    for (const c of b.credits) {
      const g = grouped.get(`${c.kind}:${c.asset}`) ?? { kind: c.kind, asset: c.asset, amount: "0", count: 0 };
      grouped.set(`${c.kind}:${c.asset}`, { ...g, amount: (BigInt(g.amount) + BigInt(c.amount)).toString(), count: g.count + 1 });
    }
    const delivery: BatchSummary["delivery"] = {
      mode: "none",
      address: null,
      label: null,
      delivered: 0,
      inTransit: 0,
      waiting: 0,
      failed: 0,
      cancelled: 0,
      kept: 0,
    };
    for (const leg of buys) {
      const d = deliveryOf(b, leg);
      if (delivery.mode === "none" && d.mode !== "none") Object.assign(delivery, { mode: d.mode, address: d.address, label: d.label });
      const key = (
        { delivered: "delivered", in_transit: "inTransit", waiting: "waiting", failed: "failed", cancelled: "cancelled", kept: "kept", none: null } as const
      )[d.state];
      if (key) delivery[key]++;
    }
    const all = [...legs, ...children];
    return {
      id: b.id,
      createdAt: b.createdAt,
      chain: batchExecutions(b)[0]?.chain ?? s?.chain ?? "ethereum",
      strategyId: b.strategyId,
      strategyName: s?.name ?? null,
      simulated: false,
      totalUsd: b.totalUsd,
      health: batchHealth(all),
      sources: [...grouped.values()],
      tokens: [...new Set(buys.map((e) => e.assetOut).filter((a): a is string => a !== null))],
      buys: { total: buys.length, confirmed: buys.filter((e) => e.status === "confirmed").length },
      gasTopUp: legs.some((e) => e.kind === "gas_topup"),
      delivery,
      error: all.find((e) => e.status === "failed" && e.error)?.error ?? all.find((e) => e.status === "skipped" && e.error)?.error ?? null,
      progress: batchProgress({
        createdAt: b.createdAt,
        legs: legs.map((e) => ({ ...e, ...waits.get(e.id) })),
        forwards: children,
      }),
    };
  }

  function trace(b: MockBatch): ActivityTrace {
    const s = strategyOf(b.strategyId);
    const w = walletOf(s?.walletId ?? "");
    const chain = s?.chain ?? "ethereum";
    const legs = batchExecutions(b);
    const forwards = legs.map((e) => forwardOf(e.id)).filter((e): e is Execution => e !== null);
    return {
      batch: {
        id: b.id,
        createdAt: b.createdAt,
        chain,
        strategyId: b.strategyId,
        strategyName: s?.name ?? null,
        walletId: w?.id ?? null,
        walletLabel: w?.label ?? null,
        walletAddress: w?.address ?? null,
        basketId: b.basketId,
        basketName: db.baskets.find((x) => x.id === b.basketId)?.name ?? null,
        simulated: false,
        totalUsd: b.totalUsd,
        plan: { legs: b.plan.legs, gasTopUp: b.plan.gasTopUp, cashKeptUsd: 0, feeEstimateUsd: b.plan.feeEstimateUsd },
      },
      sources: b.credits.map((c) => ({
        id: c.id,
        ...(c.moveId && { moveId: c.moveId }),
        kind: c.kind,
        at: c.at,
        asset: c.asset,
        amount: c.amount,
        usdValue: c.usdValue,
        deposit: db.deposits.find((d) => d.id === c.depositId) ?? null,
        returnedFrom: c.returnedFrom,
        reason: c.reason,
      })),
      legs: legs.map((e) => {
        const out = e.assetOut ? (e.actualOut ?? e.expectedOut) : null;
        const meta = e.assetOut ? info(e.chain, e.assetOut) : null;
        const human = out && meta ? Number(BigInt(out) / 10n ** BigInt(Math.max(0, meta.decimals - 6))) / 1e6 : 0;
        return { execution: e, priceUsd: e.usdValue !== null && human > 0 ? e.usdValue / human : null, delivery: deliveryOf(b, e) };
      }),
      health: batchHealth([...legs, ...forwards]),
      timing: mockTiming(chain, legs, forwards),
      fees: batchFees(legs, forwards),
    };
  }

  function batchFor(id: string): MockBatch | null {
    adoptNew();
    const direct = batches.find((b) => b.id === id);
    if (direct) return direct;
    const e = db.executions.find((x) => x.id === id);
    const root = e?.batchId ? e : e?.parentId ? db.executions.find((x) => x.id === e.parentId) : undefined;
    return batches.find((b) => b.id === root?.batchId) ?? null;
  }

  const scene = moveScene(flags);
  if (scene) {
    addBatch({
      id: "batch_move_aapl",
      strategyId: "s_lanes",
      lane: "solana",
      minsAgo: minsSince("09:01:30"),
      sources: [{ kind: "deposit", asset: SOL_USDT_ASSET, usd: 5, share: 0.5 }],
      legs: [{ out: AAPLX, usd: 2.5 }],
    });
    if (scene === "done")
      addBatch({
        id: "batch_move_spcx",
        strategyId: "s_lanes",
        lane: "bsc",
        minsAgo: minsSince("09:04:55"),
        sources: [{ kind: "wallet", asset: BSC_USDT_ASSET, usd: 2.47, moveId: MOVE_ID }],
        legs: [{ out: SPCXB, usd: 2.47 }],
      });
  }
  const moveOf = (op: BridgeOp): ActivityMove =>
    mockMoveView(
      op,
      op.id === MOVE_ID ? { depositIds: ["d_act_batch_move_aapl_0"], batchIds: scene === "done" ? ["batch_move_spcx"] : [] } : { depositIds: [], batchIds: [] },
    );

  return {
    move: moveOf,
    trace: (id: string): ActivityTrace | null => {
      const b = batchFor(id);
      return b ? trace(b) : null;
    },
    feed(q: URLSearchParams): ActivityFeedPage {
      adoptNew();
      const type = q.get("type") ?? "all";
      const chain = q.get("chain");
      const strategyId = q.get("strategyId");
      const flat = type === "deposit" || type === "move" || type === "forward" || type === "withdraw";
      const inBatch = new Set(batches.map((b) => b.id));
      const absorbed = new Set(batches.flatMap((b) => b.credits.map((c) => c.depositId).filter((d): d is string => d !== null)));
      const items: ActivityFeedItem[] = [];

      if (!flat) {
        for (const b of batches) {
          const s = summary(b);
          if ((chain && s.chain !== chain) || (strategyId && b.strategyId !== strategyId)) continue;
          if (type === "failed" && !batchExecutions(b).some((e) => e.status === "failed" || forwardOf(e.id)?.status === "failed")) continue;
          items.push({ kind: "batch", at: b.createdAt, batch: s });
        }
      }
      if ((type === "all" || type === "deposit") && !strategyId) {
        for (const d of db.deposits)
          if ((!chain || d.chain === chain) && (type === "deposit" || !absorbed.has(d.id))) items.push({ kind: "deposit", at: d.detectedAt, deposit: d });
      }
      if (type === "all" || type === "move" || type === "failed") {
        for (const op of db.bridges) {
          if (op.state === "FAILED" && !op.sourceTxHash && !op.approvedBy) continue;
          if ((chain && op.sourceChain !== chain && op.destChain !== chain) || (strategyId && op.strategyId !== strategyId)) continue;
          if (type === "failed" && !["FAILED", "RECOVERY_REQUIRED", "REQUOTE_REQUIRED"].includes(op.state)) continue;
          const view = moveOf(op);
          items.push({ kind: "move", at: view.steps.find((x) => x.key === "approved")?.at ?? op.createdAt, move: view });
        }
      }
      if (type !== "deposit" && type !== "move") {
        const parentInBatch = (e: Execution) =>
          e.parentId !== null && db.executions.some((p) => p.id === e.parentId && p.batchId !== null && inBatch.has(p.batchId));
        for (const e of db.executions) {
          if ((chain && e.chain !== chain) || (strategyId && e.strategyId !== strategyId)) continue;
          if (type === "forward" || type === "withdraw") {
            if (e.kind !== type) continue;
          } else {
            if ((e.batchId !== null && inBatch.has(e.batchId)) || parentInBatch(e)) continue;
            if (type === "buy" && !["auto_buy", "manual_buy", "gas_topup"].includes(e.kind)) continue;
            if (type === "failed" && e.status !== "failed") continue;
          }
          items.push({ kind: "execution", at: e.createdAt, execution: e });
        }
      }
      items.sort((a, b) => b.at.localeCompare(a.at));
      const limit = Math.min(Number(q.get("limit") ?? 30), 500);
      const offset = Number(q.get("offset") ?? 0);
      return { items: items.slice(offset, offset + limit), total: items.length };
    },
  };
}

/**
 * What the executor would have measured for a batch's confirmed buys and forwards (engine/step-timing.ts): a fixed profile per buy,
 * Solana's shaped like a keyless batch on public RPC (docs/design/buy-speed.md), with a little spread so the medians mean something.
 */
function mockTiming(chain: ChainKey, legs: readonly Execution[], forwards: readonly Execution[]): BatchTiming | null {
  const solana = chain === "solana";
  const buy = (i: number): StepTiming => {
    const p = {
      handoff: 60,
      quote: solana ? 4_600 + (i % 3) * 300 : 1_400,
      pacing: solana ? 2_100 : 0,
      rpcWait: solana ? 1_800 + (i % 2) * 900 : 0,
      simulate: solana ? 900 : 400,
      sign: 30,
      send: solana ? 700 : 300,
      confirm: solana ? 2_400 : 1_200,
      tick: solana ? 4_500 : 3_000,
      retry: solana && i % 4 === 3 ? 6_000 : 0,
      other: 250,
    };
    const total = p.quote + p.simulate + p.sign + p.send + p.confirm + p.tick + p.retry + p.other;
    return { ...p, total };
  };
  const entries = [
    ...legs.filter((e) => e.kind === "auto_buy" && e.status === "confirmed").map((_, i) => ({ kind: "auto_buy", timing: buy(i) })),
    ...forwards
      .filter((e) => e.status === "confirmed")
      .map(() => ({ kind: "forward", timing: { ...buy(0), quote: 300, pacing: 0, rpcWait: 0, retry: 0, total: 4_100 } })),
  ];
  return batchTiming(entries);
}
