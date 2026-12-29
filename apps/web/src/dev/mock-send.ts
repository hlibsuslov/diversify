/**
 * Dev-only, `?mock=send-many`: a wallet on Solana and one on BNB Chain hold 20 more tokens each, to look at a send of many assets at once.
 * Six assets share a transaction and the transactions go out together; `,send-serial` sends one asset after another, as the engine of 0.4.0
 * does; `,send-fails` leaves the fourth asset unsent. Nothing is sent anywhere.
 */
import type { Execution, Token, Wallet } from "@diversify/shared";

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

/** Plans each transfer of a send in the order the panel asks for them. */
export function sendPlanner(flags: ReadonlySet<string>): (ex: Execution) => SendPlan {
  let nth = 0;
  let busyUntil = 0;
  return () => {
    const now = Date.now();
    if (now > busyUntil) nth = 0;
    const serial = flags.has("send-serial");
    const start = serial ? Math.max(now, busyUntil) : now + Math.floor(nth / PER_TRANSACTION) * 350;
    const sentIn = start - now + 500;
    const endsIn = sentIn + LANDS_AFTER_MS;
    nth += 1;
    busyUntil = Math.max(busyUntil, now + endsIn);
    return { sentIn, endsIn, fails: flags.has("send-fails") && nth === 4 };
  };
}
