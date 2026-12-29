/**
 * Dev-only, `?mock=send-many`: a wallet on Solana and one on BNB Chain hold 20 more tokens each, to look at a send of many assets at once.
 * Six assets share a transaction and the transactions go out together; `,send-serial` sends one asset after another, as the engine of 0.4.0
 * does; `,send-fails` leaves the fourth asset unsent. Nothing is sent anywhere.
 */
import {
  CHAINS,
  explorerUrl,
  NATIVE,
  type ChainKey,
  type Execution,
  type SendGroup,
  type SendGroupAsset,
  type SendGroupEstimate,
  type SendGroupEstimateItem,
  type SendGroupEstimateRequest,
  type SendGroupRequest,
  type SendItemState,
  type SendRefusal,
  type Token,
  type Wallet,
} from "@diversify/shared";

interface Balance {
  asset: string;
  symbol: string;
  decimals: number;
  amount: string;
  usdValue: number | null;
}

/** When a transfer reaches the network and when it ends, in ms from now. */
export interface SendPlan {
  sentIn: number;
  endsIn: number;
  /** Assets of one Solana transaction share it. */
  hash: string;
  fails: boolean;
}

/** "Solana deposits" and "BSC deposits". */
const WALLETS = ["w_sol1", "w_bsc1"];
const MORE_TOKENS = 20;
const PER_TRANSACTION = 6;
const LANDS_AFTER_MS = 2_600;

export function fillSendWallets(db: { wallets: Wallet[]; tokens: Token[]; balances: Record<string, Balance[]> }): void {
  for (const wallet of db.wallets.filter((w) => WALLETS.includes(w.id))) {
    const held = db.balances[wallet.id];
    if (!held) continue;
    const more = db.tokens.filter((t) => t.chain === wallet.chain && !held.some((b) => b.asset === t.address || b.symbol === t.symbol)).slice(0, MORE_TOKENS);
    for (const [i, t] of more.entries())
      held.push({
        asset: t.address,
        symbol: t.symbol,
        decimals: t.decimals,
        amount: (BigInt(12_345 + i * 7_919) * 10n ** BigInt(Math.max(0, t.decimals - 4))).toString(),
        usdValue: 3.2 + ((i * 37) % 70) / 10,
      });
  }
}

/** Plans each transfer of a send in the order it is asked for. */
export function sendPlanner(flags: ReadonlySet<string>, newHash: () => string): (chain: ChainKey) => SendPlan {
  let nth = 0;
  let busyUntil = 0;
  let hash = "";
  return (chain) => {
    const now = Date.now();
    if (now > busyUntil) nth = 0;
    const serial = flags.has("send-serial");
    const perTransaction = !serial && chain === "solana" ? PER_TRANSACTION : 1;
    if (nth % perTransaction === 0) hash = newHash();
    const start = serial ? Math.max(now, busyUntil) : now + Math.floor(nth / perTransaction) * (chain === "solana" ? 350 : 60);
    const sentIn = start - now + 500;
    const endsIn = sentIn + LANDS_AFTER_MS;
    nth += 1;
    busyUntil = Math.max(busyUntil, now + endsIn);
    return { sentIn, endsIn, hash, fails: flags.has("send-fails") && nth === 4 };
  };
}

// ---------- One request for the whole send (docs/design/send-many.md) ----------

/** What the group routes need of the mock's world. */
export interface SendWorld {
  mode: () => "paper" | "live";
  balances: (w: Wallet) => Balance[];
  /** Free of it, base units, less the coin's own fee. */
  freeOf: (w: Wallet, asset: string) => bigint;
  feeOf: (w: Wallet, asset: string) => { fee: bigint; reserve: bigint };
  isKnown: (w: Wallet, to: string) => boolean;
  queue: (w: Wallet, to: string, asset: string, amount: bigint) => Execution;
}

interface Group {
  request: SendGroupRequest;
  wallet: Wallet;
  asked: SendGroupEstimateItem[];
  executions: Map<string, Execution>;
  startedAt: string;
}

const ITEM_STATE: Partial<Record<Execution["status"], SendItemState>> = {
  signed: "preparing",
  submitted: "sent",
  confirmed: "confirmed",
  failed: "failed",
  cancelled: "failed",
};

const refusalOf = (amount: bigint, free: bigint, held: bigint, spend: boolean): SendRefusal | null => {
  if (amount === 0n) return { code: "nothing_to_send", message: "Nothing of it is free", passwordHelps: false };
  if (amount > held) return { code: "not_available", message: "The wallet holds less than that", passwordHelps: false };
  if (amount > free && !spend) return { code: "committed_funds", message: "Part of it is credited to strategies", passwordHelps: true };
  return null;
};

function estimate(world: SendWorld, w: Wallet, request: SendGroupEstimateRequest, spend = false): SendGroupEstimate {
  const items = request.items.map(({ asset, amount: asked }): SendGroupEstimateItem => {
    const row = world.balances(w).find((b) => b.asset === asset);
    const held = BigInt(row?.amount ?? "0");
    const free = world.freeOf(w, asset);
    const amount = asked === "max" ? free : BigInt(asked);
    return {
      asset,
      symbol: row?.symbol ?? "?",
      decimals: row?.decimals ?? 0,
      amount: amount.toString(),
      amountUsd: row?.usdValue != null && held > 0n ? (row.usdValue * Number(amount)) / Number(held) : null,
      receives: amount.toString(),
      free: free.toString(),
      committed: (held > free ? held - free : 0n).toString(),
      refusal: refusalOf(amount, free, held, spend),
      warnings: [],
    };
  });
  const ready = items.filter((i) => !i.refusal);
  const chain = CHAINS[w.chain];
  const solana = w.chain === "solana";
  const sum = (key: "fee" | "reserve") => ready.reduce((n, i) => n + world.feeOf(w, i.asset)[key], 0n);
  const coin = BigInt(world.balances(w).find((b) => b.asset === NATIVE)?.amount ?? "0");
  const sentCoin = BigInt(ready.find((i) => i.asset === NATIVE)?.amount ?? "0");
  const left = coin - sentCoin - sum("fee");
  const transactions = solana ? Math.ceil(ready.length / PER_TRANSACTION) : ready.length;
  return {
    walletId: w.id,
    chain: w.chain,
    to: request.to,
    mode: world.mode(),
    newAddress: !world.isKnown(w, request.to),
    items,
    ready: ready.length,
    fee: {
      symbol: chain.nativeSymbol,
      decimals: chain.nativeDecimals,
      expected: sum("fee").toString(),
      expectedUsd: null,
      reserved: sum("reserve").toString(),
      rent: "0",
      accountsToOpen: 0,
    },
    transactions,
    seconds: transactions === 0 ? 0 : 3 + Math.ceil(transactions / 4),
    coinLeft: (left > 0n ? left : 0n).toString(),
  };
}

function status(world: SendWorld, g: Group): SendGroup {
  const items = g.asked.map((i): SendGroupAsset => {
    const ex = g.executions.get(i.asset);
    const state: SendItemState = ex ? (ITEM_STATE[ex.status] ?? "waiting") : "refused";
    return {
      asset: i.asset,
      symbol: i.symbol,
      decimals: i.decimals,
      amount: ex?.amountIn ?? i.amount,
      received: state === "confirmed" ? (ex?.amountIn ?? null) : null,
      state,
      hash: ex?.txHash ?? null,
      explorerUrl: ex?.txHash ? explorerUrl(g.wallet.chain, "tx", ex.txHash) : null,
      error: ex ? ex.error : (i.refusal?.message ?? null),
      refusal: ex ? null : (i.refusal?.code ?? null),
      executionId: ex?.id ?? null,
      canRetry: state === "failed",
    };
  });
  const count = (state: SendItemState) => items.filter((i) => i.state === state).length;
  const confirmed = count("confirmed");
  const open = count("waiting") + count("preparing") + count("sent");
  const hashes = [...new Set(items.flatMap((i) => (i.hash ? [i.hash] : [])))];
  const paid = items.filter((i) => i.state === "confirmed").reduce((n, i) => n + world.feeOf(g.wallet, i.asset).fee, 0n);
  return {
    groupId: g.request.groupId,
    walletId: g.wallet.id,
    chain: g.wallet.chain,
    to: g.request.to,
    mode: world.mode(),
    state: open > 0 ? "sending" : confirmed === items.length ? "done" : confirmed > 0 ? "partial" : "failed",
    counts: {
      total: items.length,
      waiting: count("waiting"),
      preparing: count("preparing"),
      sent: count("sent"),
      confirmed,
      failed: count("failed"),
      unknown: count("unknown"),
      refused: count("refused"),
    },
    items,
    transactions: hashes.map((hash) => {
      const inside = items.filter((i) => i.hash === hash);
      return {
        hash,
        explorerUrl: explorerUrl(g.wallet.chain, "tx", hash),
        state: inside.every((i) => i.state === "confirmed") ? "confirmed" : "sent",
        assets: inside.map((i) => i.asset),
        sentAt: g.startedAt,
      };
    }),
    feePaid: paid.toString(),
    feePaidUsd: null,
    startedAt: g.startedAt,
    finishedAt: open > 0 ? null : new Date().toISOString(),
  };
}

export function sendGroups(world: SendWorld) {
  const groups = new Map<string, Group>();

  return {
    estimate: (w: Wallet, request: SendGroupEstimateRequest) => estimate(world, w, request),
    /** The first answer; the same `groupId` again returns the group and queues nothing. Null: every asset was refused. */
    send(w: Wallet, request: SendGroupRequest): SendGroup | { refusal: SendRefusal } {
      const before = groups.get(request.groupId);
      if (before) return status(world, before);
      const asked = estimate(world, w, request, request.spendCommitted !== undefined).items;
      const ready = asked.filter((i) => !i.refusal);
      const first = asked.find((i) => i.refusal)?.refusal;
      if (ready.length === 0 && first) return { refusal: first };
      const group: Group = { request, wallet: w, asked, executions: new Map(), startedAt: new Date().toISOString() };
      groups.set(request.groupId, group);
      // The coin goes last.
      for (const i of ready.toSorted((a, b) => Number(a.asset === NATIVE) - Number(b.asset === NATIVE)))
        group.executions.set(i.asset, world.queue(w, request.to, i.asset, BigInt(i.amount)));
      return status(world, group);
    },
    status: (groupId: string): SendGroup | undefined => {
      const group = groups.get(groupId);
      return group && status(world, group);
    },
    /** The group an execution belongs to, as it stands after a change. */
    of: (ex: Execution): SendGroup | undefined => {
      for (const g of groups.values()) if ([...g.executions.values()].includes(ex)) return status(world, g);
      return undefined;
    },
  };
}
