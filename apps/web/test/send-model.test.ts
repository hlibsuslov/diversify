import { CHAIN_STABLES, NATIVE, type Balance, type Execution, type Strategy, type WithdrawEstimate } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import {
  addressFromText,
  addressProblem,
  entryText,
  investedFirst,
  lacksChecksum,
  notInvested,
  linkChainId,
  looksLikeAddress,
  otherFamily,
  receivedOf,
  remainingAfter,
  rowStatus,
  sendableOf,
  sendMood,
  typed,
} from "../src/features/wallets/send-model.ts";
import { addressGroups } from "../src/lib/address-check.ts";

const eth: Balance = { asset: NATIVE, symbol: "ETH", decimals: 18, amount: "1284000000000000000", usdValue: 4381.65 };
const usdc: Balance = { asset: "0xusdc", symbol: "USDC", decimals: 6, amount: "1850400000", usdValue: 1850.4 };
const ethEstimate: WithdrawEstimate = {
  asset: NATIVE,
  balance: eth.amount,
  fee: "42000000000000",
  feeUsd: 0.14,
  max: "1283874000000000000",
  reserve: "126000000000000",
};

describe("typed amounts", () => {
  it("parses a decimal and values it at the balance's price", () => {
    const p = typed(usdc, "925.2");
    expect(p.amount).toBe(925_200_000n);
    expect(p.usd).toBeCloseTo(925.2, 5);
  });

  it("marks an amount that does not parse as -1 so the row refuses it", () => {
    expect(typed(usdc, "abc").amount).toBe(-1n);
  });
});

describe("entryText", () => {
  it("a share follows what can be sent, a typed amount stays as typed", () => {
    expect(entryText(eth, { preset: 50, text: "" }, ethEstimate)).toBe("0.641937");
    expect(entryText(eth, { preset: null, text: "0.5" }, ethEstimate)).toBe("0.5");
    expect(entryText(eth, undefined, undefined)).toBe("");
  });

  it("without an estimate a share is taken of the whole balance", () => {
    expect(entryText(usdc, { preset: 100, text: "" }, undefined)).toBe("1850.4");
  });
});

describe("rowStatus", () => {
  it("tells why an amount cannot go on", () => {
    expect(rowStatus(usdc, typed(usdc, ""), "", undefined)).toBe("empty");
    expect(rowStatus(usdc, typed(usdc, "x"), "x", undefined)).toBe("invalid");
    expect(rowStatus(usdc, typed(usdc, "0"), "0", undefined)).toBe("invalid");
    expect(rowStatus(usdc, typed(usdc, "2000"), "2000", undefined)).toBe("above");
    expect(rowStatus(usdc, typed(usdc, "10"), "10", undefined)).toBe("ready");
  });

  it("the chain's coin can't go when the fee takes all of it", () => {
    expect(rowStatus(eth, typed(eth, "0.1"), "0.1", { ...ethEstimate, max: "0" })).toBe("fee");
  });
});

describe("the free balance (ADR 0006)", () => {
  it("presets go no further than what is free; typing above it takes strategies' money (live) or is refused (paper)", () => {
    expect(sendableOf(usdc, undefined, 1_000_000_000n)).toBe(1_000_000_000n);
    expect(sendableOf(usdc, undefined, 9_000_000_000n)).toBe(1_850_400_000n);
    expect(entryText(usdc, { preset: 100, text: "" }, undefined, 500_000_000n)).toBe("500");
    expect(rowStatus(usdc, typed(usdc, "500"), "500", undefined, 500_000_000n, true)).toBe("ready");
    expect(rowStatus(usdc, typed(usdc, "600"), "600", undefined, 500_000_000n, true)).toBe("committed");
    expect(rowStatus(usdc, typed(usdc, "600"), "600", undefined, 500_000_000n, false)).toBe("notFree");
    expect(rowStatus(usdc, typed(usdc, "600"), "600", undefined)).toBe("ready");
  });
});

describe("what arrives and what stays", () => {
  it("a native amount the fee doesn't fit beside is received as the balance minus the fee", () => {
    const all = typed(eth, "1.284");
    expect(receivedOf(all, ethEstimate)).toBe(1_283_874_000_000_000_000n);
    expect(receivedOf(typed(eth, "0.5"), ethEstimate)).toBe(500_000_000_000_000_000n);
    expect(receivedOf(typed(usdc, "10"), undefined)).toBe(10_000_000n);
  });

  it("the left-over is what is not sent; the coin also loses the fees, and an emptied token drops out", () => {
    const plan = [typed(usdc, "1850.4"), typed(eth, "1")];
    const left = remainingAfter([eth, usdc], plan, (p) => p.amount, 42_000_000_000_000n);
    expect(left.map((r) => r.balance.symbol)).toEqual(["ETH"]);
    expect(left[0]?.amount).toBe(1_284_000_000_000_000_000n - 1_000_000_000_000_000_000n - 42_000_000_000_000n);
  });
});

describe("addresses", () => {
  const evm = "0x5aD3b8E1a2C4f6081b3d5E7f90a1B2c34B6c3E1f";
  const sol = "9wB4kQz7HnXq2bV8s5iDhZtEqLmPnR3uYfCjA6gKvTxW";

  it("knows an address by its chain's shape", () => {
    expect(looksLikeAddress("ethereum", evm)).toBe(true);
    expect(looksLikeAddress("ethereum", sol)).toBe(false);
    expect(looksLikeAddress("solana", sol)).toBe(true);
    expect(looksLikeAddress("solana", evm)).toBe(false);
  });

  it("takes the address out of a pasted or scanned payment link", () => {
    expect(addressFromText("ethereum", `  ${evm}\n`)).toBe(evm);
    expect(addressFromText("ethereum", `ethereum:${evm}@1?value=1e18`)).toBe(evm);
    expect(addressFromText("solana", `solana:${sol}?amount=1`)).toBe(sol);
    expect(addressFromText("ethereum", "hello")).toBeNull();
    expect(addressFromText("ethereum", `solana:${sol}`)).toBeNull();
  });
});

describe("the typed recipient's local check", () => {
  // EIP-55's own example, its all-lowercase form, and the same address with one letter's case flipped.
  const good = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
  const lower = good.toLowerCase();
  const typo = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD";
  const wsol = "So11111111111111111111111111111111111111112";
  const eth = { chain: "ethereum" as const, address: "0x8617E340B3D01FA5F11F306F4090FD50E238070D" };
  const solana = { chain: "solana" as const, address: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" };

  it("accepts a checksummed address and one without a checksum, flagging the latter", () => {
    expect(addressProblem(eth, good)).toBeNull();
    expect(lacksChecksum("ethereum", good)).toBe(false);
    expect(addressProblem(eth, lower)).toBeNull();
    expect(lacksChecksum("ethereum", lower)).toBe(true);
  });

  it("refuses a checksum that fails, never correcting it", () => {
    expect(addressProblem(eth, typo)).toBe("checksum");
  });

  it("names the other network family instead of a bare format error", () => {
    expect(addressProblem(eth, wsol)).toBe("network");
    expect(otherFamily("ethereum", wsol)).toBe("Solana");
    expect(addressProblem(solana, good)).toBe("network");
    expect(otherFamily("solana", good)).toBe("EVM");
    expect(addressProblem(eth, "not-an-address")).toBe("format");
    expect(addressProblem(eth, "")).toBeNull();
  });

  it("refuses a Solana string of the right letters but the wrong length in bytes", () => {
    expect(addressProblem(solana, wsol)).toBeNull();
    expect(addressProblem(solana, "1111111111111111111111111111111111")).toBe("format");
  });

  it("refuses the sending wallet itself, in any case", () => {
    expect(addressProblem(eth, eth.address.toLowerCase())).toBe("self");
  });

  it("reads the chain id a payment link names", () => {
    expect(linkChainId(`ethereum:${good}@56?value=1`)).toBe(56);
    expect(linkChainId(`ethereum:pay-${good}@1`)).toBe(1);
    expect(linkChainId(`ethereum:${good}`)).toBeNull();
    expect(linkChainId(good)).toBeNull();
  });

  it("groups an address for comparing without changing a character", () => {
    expect(addressGroups(good)).toEqual(["0x", "5aAe", "b605", "3F3E", "94C9", "b9A0", "9f33", "6694", "35E7", "Ef1B", "eAed"]);
    expect(addressGroups(wsol).join("")).toBe(wsol);
  });
});

describe("sendMood", () => {
  const at = (status: Execution["status"], phase?: Execution["phase"], updatedAt = "2026-12-27T10:00:00Z") => ({ status, updatedAt, ...(phase && { phase }) });

  it("is the step the engine took last", () => {
    expect(sendMood("queued", [at("pending", "CREATED")])).toBe("look");
    expect(sendMood("queued", [at("simulated"), at("quoted", "VALIDATING", "2026-12-27T10:00:05Z")])).toBe("check");
    expect(sendMood("awaiting", [at("submitted", "CONFIRMING")])).toBe("confirm");
  });

  it("waits while nothing can be done: gas, the vault, a node, a hold", () => {
    for (const phase of ["WAITING_FOR_GAS", "WAITING_FOR_VAULT", "WAITING_FOR_RPC", "HELD"] as const)
      expect(sendMood("queued", [at("pending", phase)]), phase).toBe("wait");
    expect(sendMood("queued", [at("held", "HELD")])).toBe("wait");
    // Another transfer of the same send goes on.
    expect(sendMood("queued", [at("pending", "WAITING_FOR_GAS"), at("signed", "SIGNED")])).toBe("send");
  });

  it("is how it ended, and examines what is not settled", () => {
    expect(sendMood("confirmed", [at("confirmed")])).toBe("glad");
    expect(sendMood("not_sent", [])).toBe("sad");
    expect(sendMood("unknown", [at("failed")])).toBe("check");
  });
});

describe("notInvested", () => {
  const USDC = CHAIN_STABLES.ethereum[0]!.address;
  const USDT = CHAIN_STABLES.ethereum[1]!.address;
  const SOL_USDC = CHAIN_STABLES.solana[0]!.address;
  const BOUGHT = "0x514910771af9ca656af840dff83e8264ecf986ca";
  const baskets = [{ id: "b", chain: "ethereum" as const, items: [{ token: BOUGHT, weightBps: 10_000 }] }];
  const strategy = (p: Partial<Parameters<typeof notInvested>[0][number]> = {}) => ({
    walletId: "w",
    chain: "ethereum" as const,
    lanes: [],
    lifecycle: "active" as Strategy["lifecycle"],
    triggerAssets: [USDC],
    allocation: { mode: "basket" as const, basketId: "b" },
    ...p,
  });
  const wallet = { id: "w", chain: "ethereum" as const };

  it("names what no strategy of the wallet buys with", () => {
    expect(notInvested([strategy()], baskets, wallet, [USDC, USDT, NATIVE])).toEqual([USDT, NATIVE]);
    expect(notInvested([strategy(), strategy({ triggerAssets: [USDT, NATIVE] })], baskets, wallet, [USDC, USDT, NATIVE])).toEqual([]);
  });

  it("any token covers neither the chain's coin nor a token the basket buys", () => {
    expect(notInvested([strategy({ triggerAssets: ["*"] })], baskets, wallet, [USDT, NATIVE, BOUGHT])).toEqual([NATIVE, BOUGHT]);
  });

  it("a strategy being closed buys nothing, a paused one may go on", () => {
    expect(notInvested([strategy({ lifecycle: "closing" })], baskets, wallet, [USDC])).toEqual([USDC]);
    expect(notInvested([strategy({ lifecycle: "settlement_pending" })], baskets, wallet, [USDC])).toEqual([USDC]);
    expect(notInvested([strategy({ lifecycle: "paused" })], baskets, wallet, [USDC])).toEqual([]);
  });

  it("says nothing about a wallet no strategy uses", () => {
    expect(notInvested([strategy({ walletId: "other" })], baskets, wallet, [USDC])).toBeNull();
  });

  it("a strategy across chains takes only the stablecoins it names, on each of its wallets", () => {
    const lanes = [
      { chain: "ethereum" as const, walletId: "w", address: "a" },
      { chain: "solana" as const, walletId: "s", address: "b" },
    ];
    const across = strategy({ lanes, triggerAssets: [USDC] });
    expect(notInvested([across], baskets, { id: "s", chain: "solana" }, [SOL_USDC, NATIVE])).toEqual([NATIVE]);
    const any = strategy({ lanes, triggerAssets: ["*"] });
    expect(notInvested([any], baskets, wallet, [USDT, BOUGHT])).toEqual([BOUGHT]);
  });
});

describe("investedFirst", () => {
  it("lifts the recipients that buy with all of it and keeps the order otherwise", () => {
    const left: Record<string, string[] | null> = { primary: null, partly: ["native"], first: [], second: [] };
    expect(investedFirst(["primary", "partly", "first", "second"], (d) => left[d] ?? null)).toEqual(["first", "second", "primary", "partly"]);
  });
});
