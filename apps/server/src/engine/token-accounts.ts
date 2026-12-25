import { destinationOn, laneCoinAddress, NATIVE, normalizeAsset, StableCoin, TOKEN_ACCOUNT_BLOCK_TEXT, type TokenAccountBlock } from "@diversify/shared";
import type { ChainDriver, TokenAccountInfo } from "../chains/types.ts";
import type { Store, WalletRow } from "../db/store.ts";
import { isClosed } from "./lifecycle.ts";
import { basketKeepsCash, basketTokens } from "./planner.ts";
import { STABLECOINS } from "../chains/coins.ts";

/** What the executor and the API call: a driver that can list and close token accounts. */
export type TokenAccountDriver = ChainDriver &
  Required<Pick<ChainDriver, "listTokenAccounts" | "buildCloseAccounts" | "estimateCloseAccountsFee" | "closeAccountsPerTx">>;

export function supportsClosingAccounts(driver: ChainDriver): driver is TokenAccountDriver {
  return (
    driver.listTokenAccounts !== undefined &&
    driver.buildCloseAccounts !== undefined &&
    driver.estimateCloseAccountsFee !== undefined &&
    driver.closeAccountsPerTx !== undefined
  );
}

export type AssessedTokenAccount =
  | { info: TokenAccountInfo; closable: true; reason: null; note: null }
  | {
      info: TokenAccountInfo;
      closable: false;
      reason: TokenAccountBlock;
      /** The strategy's name or the execution's id behind a "strategy" or "execution" reason. */
      note: string | null;
    };

/** Executions that may still move a token: held (may be released), planned, being prepared, signed or on the network. */
const OPEN = ["held", "pending", "quoted", "simulated", "signed", "submitted"] as const;

/**
 * The tokens of this wallet the engine still needs an account for, and why: what a strategy of the wallet buys (every basket,
 * rotations included), pays with (its trigger tokens) or keeps in stablecoins, what another strategy delivers to this wallet,
 * and what an open buy or transfer moves. Closing such an account would only make the next buy open it again, or make a buy
 * that is under way fail. A strategy that is switched off still counts, since it can be switched on again; a closed one doesn't.
 */
function tokensInUse(store: Store, wallet: WalletRow, exceptExecutionId: string): Map<string, { reason: "strategy" | "execution"; note: string }> {
  const inUse = new Map<string, { reason: "strategy" | "execution"; note: string }>();
  const mine = normalizeAsset(wallet.chain, wallet.address);
  for (const s of store.listStrategies()) {
    if (isClosed(s)) continue;
    // A strategy with lanes has a wallet on each chain of its basket: this wallet may be one of them.
    const owns = s.walletId === wallet.id || store.lanesOf(s).some((l) => l.walletId === wallet.id);
    // A lane delivers on its own chain to its family's address (destinationOn), so a destination may be this wallet on any lane's chain.
    const onChain = s.chain === wallet.chain || store.lanesOf(s).some((l) => l.chain === wallet.chain);
    const to = onChain ? destinationOn(s.destination, s.chain, wallet.chain) : null;
    const delivers = to !== null && normalizeAsset(wallet.chain, to) === mine;
    if (!owns && !delivers) continue;
    const tokens = new Set(basketTokens(store, s, wallet.chain));
    if (basketKeepsCash(store, s) && s.chain === wallet.chain) for (const stable of STABLECOINS[s.chain] ?? []) tokens.add(stable);
    if (owns && s.walletId === wallet.id) for (const t of s.triggerAssets) if (t !== "*" && t !== NATIVE) tokens.add(normalizeAsset(s.chain, t));
    // A lane's wallet takes USDT and USDC.
    if (owns && s.walletId !== wallet.id) for (const coin of StableCoin.options) tokens.add(laneCoinAddress(wallet.chain, coin) ?? NATIVE);
    for (const token of tokens) if (!inUse.has(token)) inUse.set(token, { reason: "strategy", note: s.name });
  }
  for (const e of store.executionsByStatus([...OPEN])) {
    if (e.kind === "close_accounts" || e.id === exceptExecutionId || e.chain !== wallet.chain) continue;
    if (e.walletId !== wallet.id && (e.toAddress === null || normalizeAsset(e.chain, e.toAddress) !== mine)) continue;
    for (const token of [e.assetIn, e.assetOut])
      if (token !== null && token !== NATIVE && !inUse.has(token)) inUse.set(token, { reason: "execution", note: e.id });
  }
  return inUse;
}

/** Says for each account whether it may be closed. `exceptExecutionId`: the close execution asking, which doesn't block itself. */
export function assessTokenAccounts(store: Store, wallet: WalletRow, accounts: readonly TokenAccountInfo[], exceptExecutionId = ""): AssessedTokenAccount[] {
  const inUse = tokensInUse(store, wallet, exceptExecutionId);
  return accounts.map((info) => {
    if (info.block) return { info, closable: false, reason: info.block, note: null };
    const use = inUse.get(info.mint);
    return use ? { info, closable: false, reason: use.reason, note: use.note } : { info, closable: true, reason: null, note: null };
  });
}

export interface ClosableNow {
  closable: TokenAccountInfo[];
  /** Requested accounts that can't be closed any more, with the reason in words. */
  dropped: { account: string; why: string }[];
}

/**
 * Of the accounts asked for, those the wallet may close right now, read from the chain again. An account that isn't among the
 * wallet's own is dropped: the wallet is the only one whose accounts are ever listed, so another wallet's can never get through.
 */
export async function closableNow(
  store: Store,
  driver: TokenAccountDriver,
  wallet: WalletRow,
  requested: readonly string[],
  exceptExecutionId: string,
  /** A further reason to leave an account alone, in words (the engine's own close asks more than the owner's: engine/rent-reclaim.ts). */
  keep?: (info: TokenAccountInfo) => string | null,
): Promise<ClosableNow> {
  const assessed = new Map(
    assessTokenAccounts(store, wallet, await driver.listTokenAccounts(wallet.address), exceptExecutionId).map((a) => [a.info.account, a]),
  );
  const result: ClosableNow = { closable: [], dropped: [] };
  for (const account of new Set(requested)) {
    const a = assessed.get(account);
    if (!a) result.dropped.push({ account, why: "it is not one of this wallet's token accounts (any more)" });
    else if (!a.closable) result.dropped.push({ account, why: TOKEN_ACCOUNT_BLOCK_TEXT[a.reason] });
    else {
      const why = keep?.(a.info) ?? null;
      if (why === null) result.closable.push(a.info);
      else result.dropped.push({ account, why });
    }
  }
  return result;
}
