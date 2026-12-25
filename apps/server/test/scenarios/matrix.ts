import { world, type Chain3, type Coin, type Report, type World } from "./world.ts";

/** One run of the matrix: a basket, a strategy, and the same deposit `deposits` times on one chain in one coin. */
export interface Cell {
  chain: Chain3;
  coin: Coin;
  usd: number;
  tokens: number;
  weights: "equal" | "skewed";
  moves: boolean;
  mode: "per_deposit" | "interval" | "threshold";
  /** How many deposits, a day apart. Default 1. */
  deposits?: number;
  /** Fields of the strategy over the world's defaults. */
  over?: Record<string, unknown>;
}

export interface Row extends Cell, Report {
  /** Rounds of the engine's loops the run took (one buy per wallet a round, as in production without parallel buys). */
  rounds: number;
  /** Quotes the chains were asked for, all of them. */
  quotes: number;
  /** Quotes the provider between chains was asked for. */
  providerQuotes: number;
}

const DAY = 86_400_000;
/** The pot a threshold strategy waits for, USD. */
export const THRESHOLD_USD = 25;
const SCHEDULES = {
  per_deposit: { mode: "per_deposit" },
  // Daily at 12:00 UTC: the world starts on a Monday at 15:00, so the first buy is due the next day.
  interval: { mode: "interval", every: "day", atUtc: "12:00" },
  threshold: { mode: "threshold", minBatchUsd: THRESHOLD_USD },
} as const;

export const cellName = (c: Cell): string =>
  `${c.deposits ?? 1} x $${c.usd} ${c.coin} on ${c.chain}, ${c.tokens} ${c.weights} tokens, moves ${c.moves ? "on" : "off"}, ${c.mode}`;

/**
 * Runs a cell and checks the invariants after every deposit. A strategy on an interval is walked through its day: the deposit at 15:00,
 * the half hour before the buy (when the funder moves what the lanes need), the buy at 12:00.
 */
export async function runCell(c: Cell, also?: (w: World, deposit: number) => Promise<void>): Promise<Row> {
  const w = await world({ tokens: c.tokens, weights: c.weights, moves: c.moves, schedule: SCHEDULES[c.mode], over: c.over });
  try {
    let rounds = 0;
    for (let n = 0; n < (c.deposits ?? 1); n++) {
      const start = Date.now();
      w.deposit(c.chain, c.coin, c.usd);
      rounds += await w.settle();
      if (c.mode === "interval") {
        // 11:35 the next day: inside the funder's 30 minutes before the buy.
        w.wait(start + DAY - 3 * 3_600_000 - 25 * 60_000 - Date.now());
        rounds += await w.settle();
        w.wait(start + DAY - 3 * 3_600_000 + 5_000 - Date.now());
        rounds += await w.settle();
      }
      await w.check();
      await also?.(w, n);
      w.wait(start + DAY - Date.now());
    }
    const report = await w.report();
    return { ...c, ...report, rounds, quotes: w.quotes.solana + w.quotes.bsc + w.quotes.ethereum, providerQuotes: w.provider.asked.length };
  } finally {
    await w.close();
  }
}

export const CHAINS: Chain3[] = ["solana", "bsc", "ethereum"];
export const COINS: Coin[] = ["USDT", "USDC"];
export const DEPOSITS = [2, 10, 50, 100, 1_000];
export const BASKETS = [6, 20, 55];
export const MODES: Cell["mode"][] = ["per_deposit", "interval", "threshold"];

/** Every combination: 3 chains x 2 coins x 5 deposits x 3 baskets x 2 weightings x moves on and off x 3 modes = 1,080 cells. */
export function fullMatrix(): Cell[] {
  const out: Cell[] = [];
  for (const chain of CHAINS)
    for (const coin of COINS)
      for (const usd of DEPOSITS)
        for (const tokens of BASKETS)
          for (const weights of ["equal", "skewed"] as const)
            for (const moves of [true, false]) for (const mode of MODES) out.push({ chain, coin, usd, tokens, weights, moves, mode });
  return out;
}

const money = (n: number) => (n === 0 ? "0" : n < 0.01 ? n.toFixed(4) : n.toFixed(2));
/** A row of the result tables in docs/research/2026-12-24-scenarios.md. */
export function tableRow(r: Row): string {
  const waits = Object.entries(r.waits)
    .map(([code, n]) => (n > 1 ? `${code} x${n}` : code))
    .join(", ");
  const deposit = `$${r.usd}${(r.deposits ?? 1) > 1 ? ` x${r.deposits}` : ""}`;
  const cells = [
    `${r.chain} ${r.coin}`,
    deposit,
    `${r.tokens} ${r.weights}`,
    r.moves ? "on" : "off",
    r.mode,
    `$${money(r.boughtUsd)} (${r.tokensBought}/${r.tokens})`,
    `${r.buys.solana}/${r.buys.bsc}/${r.buys.ethereum}`,
    String(r.transfers),
    String(r.txs),
    `$${money(r.buyFeeUsd + r.moveCostUsd)} (${r.feePct.toFixed(2)}%)`,
    r.seconds === null ? "-" : String(r.seconds),
    `$${money(r.potUsd)} / $${money(r.owedUsd)}`,
    waits || "-",
    r.maxDriftPp.toFixed(1),
  ];
  return `| ${cells.join(" | ")} |`;
}
export const TABLE_HEAD =
  "| lands as | deposit | basket | moves | mode | bought (tokens) | buys sol/bnb/eth | transfers | txs | fees (of deposits) | s | pot / owed | waits | drift pp |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|";
