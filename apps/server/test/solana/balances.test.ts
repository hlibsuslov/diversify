import { describe, expect, it } from "vitest";
import { extractDeposits, openedRent, receivedAmount, WSOL_MINT, type ParsedTransaction } from "../../src/chains/solana/balances.ts";
import { addr, JUP, parsedTx, sig, TOKEN_PROGRAM, USDC } from "./helpers.ts";

const WALLET = addr(1);
const SENDER = addr(2);
const SENDER_ATA = addr(3);
const WALLET_ATA = addr(4);
const OTHER_ATA = addr(5);
const asTx = (f: Parameters<typeof parsedTx>[0]) => parsedTx(f) as unknown as ParsedTransaction;
const sol = (n: number) => n * 1_000_000_000;

describe("extractDeposits", () => {
  it("reports an incoming native transfer with the first signer as sender", () => {
    const tx = asTx({ slot: 100, signers: [SENDER], others: [WALLET, addr(9)], pre: [sol(5), sol(1), 1], post: [sol(5) - sol(2) - 5000, sol(3), 1] });
    expect(extractDeposits(sig(1), tx, WALLET)).toEqual([
      { txHash: sig(1), logIndex: -1, asset: "native", amount: BigInt(sol(2)), from: SENDER, height: 100n, timestamp: 1_700_000_000_000 },
    ]);
  });

  it("reports a token transfer into an existing token account, where the wallet itself is not in the transaction", () => {
    const tx = asTx({
      slot: 101,
      signers: [SENDER],
      others: [SENDER_ATA, WALLET_ATA, TOKEN_PROGRAM],
      pre: [sol(1), 2039280, 2039280, 1],
      post: [sol(1) - 5000, 2039280, 2039280, 1],
      preTokens: [
        { accountIndex: 1, mint: USDC, owner: SENDER, amount: 500 },
        { accountIndex: 2, mint: USDC, owner: WALLET, amount: 100 },
      ],
      postTokens: [
        { accountIndex: 1, mint: USDC, owner: SENDER, amount: 400 },
        { accountIndex: 2, mint: USDC, owner: WALLET, amount: 200 },
      ],
    });
    const deposits = extractDeposits(sig(2), tx, WALLET);
    expect(deposits).toEqual([{ txHash: sig(2), logIndex: 2, asset: USDC, amount: 100n, from: SENDER, height: 101n, timestamp: 1_700_000_000_000 }]);
  });

  it("counts a token account opened in the same transaction from zero", () => {
    const tx = asTx({
      slot: 102,
      signers: [SENDER],
      others: [SENDER_ATA, WALLET_ATA, WALLET],
      pre: [sol(1), 2039280, 0, sol(0)],
      post: [sol(1) - 2044280, 2039280, 2039280, sol(0)],
      preTokens: [{ accountIndex: 1, mint: JUP, owner: SENDER, amount: 1000 }],
      postTokens: [
        { accountIndex: 1, mint: JUP, owner: SENDER, amount: 700 },
        { accountIndex: 2, mint: JUP, owner: WALLET, amount: 300 },
      ],
    });
    expect(extractDeposits(sig(3), tx, WALLET).map((d) => [d.asset, d.amount, d.logIndex])).toEqual([[JUP, 300n, 2]]);
  });

  it("returns native and several token deposits of one transaction in a stable order", () => {
    const tx = asTx({
      slot: 103,
      signers: [SENDER],
      others: [WALLET, WALLET_ATA, OTHER_ATA],
      pre: [sol(9), 0, 1, 1],
      post: [sol(8), 5, 1, 1],
      postTokens: [
        { accountIndex: 3, mint: JUP, owner: WALLET, amount: 40 },
        { accountIndex: 2, mint: USDC, owner: WALLET, amount: 30 },
      ],
    });
    expect(extractDeposits(sig(4), tx, WALLET).map((d) => [d.logIndex, d.asset, d.amount])).toEqual([
      [-1, "native", 5n],
      [2, USDC, 30n],
      [3, JUP, 40n],
    ]);
  });

  it("skips transactions the wallet signed: its own swaps and forwards", () => {
    // A swap delivers JUP and returns unwrapped SOL to the wallet, which is exactly what must not count as a deposit.
    const swap = asTx({
      slot: 104,
      signers: [WALLET],
      others: [WALLET_ATA, addr(7)],
      pre: [sol(2), 2039280, 1],
      post: [sol(2) - 10000, 2039280, 1],
      preTokens: [{ accountIndex: 1, mint: JUP, owner: WALLET, amount: 0 }],
      postTokens: [{ accountIndex: 1, mint: JUP, owner: WALLET, amount: 5_000_000 }],
    });
    expect(extractDeposits(sig(5), swap, WALLET)).toEqual([]);

    // Same when the wallet is a co-signer rather than the fee payer.
    const cosigned = asTx({ slot: 105, signers: [SENDER, WALLET], others: [], pre: [sol(1), sol(1)], post: [sol(1), sol(2)] });
    expect(extractDeposits(sig(6), cosigned, WALLET)).toEqual([]);
  });

  it("counts nothing when the wallet closes its own empty token accounts: the rent that comes back is not a deposit (ADR 0026)", () => {
    const rent = 754_475;
    const close = {
      slot: 106,
      others: [WALLET_ATA, OTHER_ATA, TOKEN_PROGRAM],
      pre: [sol(1), rent, rent, 1],
      post: [sol(1) + 2 * rent - 5000, 0, 0, 1],
      fee: 5000,
    };
    expect(extractDeposits(sig(9), asTx({ ...close, signers: [WALLET] }), WALLET)).toEqual([]);
    // What keeps it out is the signature: the same lamports in a transaction somebody else signed are a deposit.
    const fromOutside = asTx({ slot: 107, signers: [SENDER], others: [WALLET], pre: [sol(5), sol(1)], post: [sol(5) - 2 * rent - 5000, sol(1) + 2 * rent] });
    expect(extractDeposits(sig(10), fromOutside, WALLET).map((d) => [d.asset, d.amount])).toEqual([["native", BigInt(2 * rent)]]);
  });

  it("ignores failed transactions, debits, other owners' accounts and missing metadata", () => {
    expect(
      extractDeposits(
        sig(7),
        asTx({ slot: 1, signers: [SENDER], others: [WALLET], pre: [sol(1), 0], post: [sol(1), 5], err: { InstructionError: [0, "Custom"] } }),
        WALLET,
      ),
    ).toEqual([]);
    expect(extractDeposits(sig(8), asTx({ slot: 1, signers: [SENDER], others: [WALLET], pre: [sol(1), 9], post: [sol(1), 4] }), WALLET)).toEqual([]);
    const notOurs = asTx({
      slot: 1,
      signers: [SENDER],
      others: [OTHER_ATA],
      pre: [1, 1],
      post: [1, 1],
      postTokens: [{ accountIndex: 1, mint: USDC, owner: addr(8), amount: 50 }],
    });
    expect(extractDeposits(sig(9), notOurs, WALLET)).toEqual([]);
    const noMeta = { ...asTx({ slot: 1, signers: [SENDER], others: [], pre: [], post: [] }), meta: null };
    expect(extractDeposits(sig(10), noMeta, WALLET)).toEqual([]);
  });

  it("treats an unknown block time as null and tolerates a closed token account", () => {
    const tx = asTx({
      slot: 7,
      blockTime: null,
      signers: [SENDER],
      others: [WALLET_ATA],
      pre: [1, 1],
      post: [1, 1],
      preTokens: [{ accountIndex: 1, mint: USDC, owner: WALLET, amount: 10 }],
      postTokens: [],
    });
    expect(extractDeposits(sig(11), tx, WALLET)).toEqual([]);
    const credit = asTx({ slot: 7, blockTime: null, signers: [SENDER], others: [WALLET], pre: [1, 1], post: [1, 2] });
    expect(extractDeposits(sig(12), credit, WALLET)[0]?.timestamp).toBeNull();
  });

  it("is deterministic: the same transaction always yields the same deposit ids", () => {
    const tx = asTx({ slot: 9, signers: [SENDER], others: [WALLET], pre: [1, 1], post: [1, 8] });
    expect(extractDeposits(sig(13), tx, WALLET)).toEqual(extractDeposits(sig(13), tx, WALLET));
  });
});

describe("openedRent", () => {
  const RENT = 2_039_280;
  const [THEIRS, NEW_ATA, WSOL_ATA] = [addr(20), addr(21), addr(22)];
  const send = (dust: number) =>
    asTx({
      slot: 102,
      signers: [WALLET],
      others: [WALLET_ATA, NEW_ATA, WSOL_ATA, OTHER_ATA],
      pre: [sol(1), RENT, dust, 0, RENT],
      post: [sol(1) - 5_000 - (RENT - dust) - RENT, RENT, RENT, RENT + 700, RENT],
      preTokens: [
        { accountIndex: 1, mint: USDC, owner: WALLET, amount: 500 },
        { accountIndex: 4, mint: JUP, owner: THEIRS, amount: 9 },
      ],
      postTokens: [
        { accountIndex: 1, mint: USDC, owner: WALLET, amount: 400 },
        { accountIndex: 2, mint: USDC, owner: THEIRS, amount: 100 },
        { accountIndex: 3, mint: WSOL_MINT, owner: THEIRS, amount: 700 },
        { accountIndex: 4, mint: JUP, owner: THEIRS, amount: 10 },
      ],
    }).meta!;

  it("the coin put into an account that was not there: not one that was, nor the wrapped SOL that was sent into it", () => {
    expect([USDC, WSOL_MINT, JUP].map((mint) => openedRent(send(0), THEIRS, mint))).toEqual([BigInt(RENT), BigInt(RENT), 0n]);
    expect(openedRent(send(0), WALLET, USDC)).toBe(0n);
  });

  it("coin that lay at its address before came off the price", () => {
    expect(openedRent(send(1_000), THEIRS, USDC)).toBe(BigInt(RENT - 1_000));
  });
});

describe("receivedAmount", () => {
  const swapMeta = parsedTx({
    slot: 1,
    signers: [WALLET],
    others: [WALLET_ATA],
    pre: [sol(2), 2039280],
    post: [sol(2) - 7000, 2039280],
    preTokens: [{ accountIndex: 1, mint: JUP, owner: WALLET, amount: 100 }],
    postTokens: [{ accountIndex: 1, mint: JUP, owner: WALLET, amount: 1100 }],
  }).meta;

  it("measures the token balance change of the owner", () => {
    expect(receivedAmount(swapMeta, WALLET, JUP, 0, 5000n)).toBe(1000n);
    expect(receivedAmount(swapMeta, WALLET, USDC, 0, 5000n)).toBe(0n);
    expect(receivedAmount(swapMeta, addr(50), JUP, null, 0n)).toBe(0n);
  });

  it("adds the fee back to a native balance the owner paid it from, and never goes negative", () => {
    const unwrap = parsedTx({ slot: 1, signers: [WALLET], others: [], pre: [sol(1)], post: [sol(1) + 90_000 - 5000] }).meta;
    expect(receivedAmount(unwrap, WALLET, "native", 0, 5000n)).toBe(90_000n);
    const spend = parsedTx({ slot: 1, signers: [WALLET], others: [], pre: [sol(1)], post: [sol(1) - 1_000_000] }).meta;
    expect(receivedAmount(spend, WALLET, "native", 0, 5000n)).toBe(0n);
  });
});
