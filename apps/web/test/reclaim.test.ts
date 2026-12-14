import type { TokenAccounts, TokenAccountView } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { closableAccounts, summarizeSelection } from "../src/features/wallets/reclaim.ts";

const account = (n: number, over: Partial<TokenAccountView> = {}): TokenAccountView => ({
  account: `acct${n}`,
  mint: `mint${n}`,
  symbol: null,
  decimals: null,
  program: "token",
  amount: "0",
  isNative: false,
  rentLamports: "2000000",
  rentUsd: 0.4,
  closable: true,
  reason: null,
  note: null,
  ...over,
});

const list = (accounts: TokenAccountView[], over: Partial<TokenAccounts> = {}): TokenAccounts => ({
  walletId: "w1",
  chain: "solana",
  accounts,
  perTransaction: 2,
  feePerTransaction: "5000",
  feePerTransactionUsd: 0.001,
  summary: { accounts: 0, transactions: 0, rentLamports: "0", rentSol: "0", rentUsd: 0, feeLamports: "0", feeUsd: 0 },
  ...over,
});

describe("summarizeSelection", () => {
  const data = list([
    account(1),
    account(2, { rentLamports: "2100000", rentUsd: 0.5 }),
    account(3),
    account(4, { closable: false, reason: "balance", amount: "5" }),
  ]);

  it("adds up the rent and the fee of the picked accounts, one transaction per perTransaction of them", () => {
    expect(summarizeSelection(data, new Set(["acct1", "acct2", "acct3"]))).toEqual({
      count: 3,
      transactions: 2,
      rent: 6_100_000n,
      rentUsd: 1.3,
      fee: 10_000n,
      feeUsd: 0.002,
    });
    expect(summarizeSelection(data, new Set(["acct2"]))).toMatchObject({ count: 1, transactions: 1, rent: 2_100_000n, fee: 5_000n });
  });

  it("counts nothing for an empty pick, and never an account that can't be closed", () => {
    expect(summarizeSelection(data, new Set())).toMatchObject({ count: 0, transactions: 0, rent: 0n, fee: 0n, rentUsd: 0 });
    expect(summarizeSelection(data, new Set(["acct4"]))).toMatchObject({ count: 0, rent: 0n });
    expect(closableAccounts(data).map((a) => a.account)).toEqual(["acct1", "acct2", "acct3"]);
  });

  it("leaves the USD and fee figures unknown when the server could not price them", () => {
    const unpriced = list([account(1, { rentUsd: null })], { feePerTransaction: null, feePerTransactionUsd: null });
    expect(summarizeSelection(unpriced, new Set(["acct1"]))).toMatchObject({ rent: 2_000_000n, rentUsd: null, fee: null, feeUsd: null });
  });
});
