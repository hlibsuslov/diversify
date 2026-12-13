import { afterEach, describe, expect, it, vi } from "vitest";
import { addr, driver, mockNetwork, RpcError, rpcContext, TOKEN_2022, TOKEN_PROGRAM, USDC } from "./helpers.ts";

/**
 * getWalletBalances: every token account the wallet owns, under both token programs, in three reads (the coin, SPL Token,
 * Token-2022). A read that fails, or an answer it can't read, fails the whole call: it is never taken for a zero.
 */

const OWNER = addr(1);
const XSTOCK = addr(30); // a Token-2022 mint (xStocks)

const account = (pubkey: string, mint: string, amount: string, program: string) => ({
  pubkey,
  account: {
    data: {
      parsed: { info: { mint, owner: OWNER, tokenAmount: { amount, decimals: 6, uiAmount: 1, uiAmountString: "1" } }, type: "account" },
      program: program === TOKEN_2022 ? "spl-token-2022" : "spl-token",
      space: 165,
    },
    executable: false,
    lamports: 2039280,
    owner: program,
    rentEpoch: 0,
  },
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SolanaDriver.getWalletBalances", () => {
  it("reads the coin and every token account of both programs, summing accounts of the same mint", async () => {
    const net = mockNetwork({
      rpc: {
        getBalance: () => rpcContext(20_000_000), // 0.02 SOL
        getTokenAccountsByOwner: ([, filter]) => {
          const program = (filter as { programId: string }).programId;
          return program === TOKEN_PROGRAM
            ? rpcContext([account(addr(4), USDC, "3000000", TOKEN_PROGRAM), account(addr(5), USDC, "800000", TOKEN_PROGRAM)]) // an ATA and another account
            : rpcContext([account(addr(6), XSTOCK, "12345", TOKEN_2022)]);
        },
      },
    });
    const held = await driver().getWalletBalances(OWNER);
    expect(Object.fromEntries(held)).toEqual({ native: 20_000_000n, [USDC]: 3_800_000n, [XSTOCK]: 12_345n });
    expect(net.calls("getTokenAccountsByOwner").map((c) => c.params[1])).toEqual([{ programId: TOKEN_PROGRAM }, { programId: TOKEN_2022 }]);
  });

  it("fails as a whole when one program's read fails: no partial list that would hide a balance", async () => {
    mockNetwork({
      rpc: {
        getBalance: () => rpcContext(20_000_000),
        getTokenAccountsByOwner: ([, filter]) =>
          (filter as { programId: string }).programId === TOKEN_PROGRAM ? new RpcError(-32020, "rate limited") : rpcContext([]),
      },
    });
    await expect(driver().getWalletBalances(OWNER)).rejects.toThrow();
  });

  it("fails on an answer it can't read instead of counting it as zero", async () => {
    mockNetwork({
      rpc: {
        getBalance: () => rpcContext(1),
        getTokenAccountsByOwner: () =>
          rpcContext([{ pubkey: addr(4), account: { data: ["AAAA", "base64"], executable: false, lamports: 1, owner: TOKEN_PROGRAM, rentEpoch: 0 } }]),
      },
    });
    await expect(driver().getWalletBalances(OWNER)).rejects.toThrow();
  });
});
