import { describe, expect, it } from "vitest";
import { depositAddressReport, depositAddressesText, gasNeed } from "../src/format.ts";
import { createToolContext } from "../src/tools.ts";
import { basketFixture, fakeApi, strategyFixture, textOf, tool, walletFixture } from "./helpers.ts";

const SOL_ADDR = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV";
const MINT_A = "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ";
const MINT_B = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";

const solWallet = { ...walletFixture, id: "ws", chain: "solana", address: SOL_ADDR, label: "Sol deposits", derivationPath: null };
const spare = { ...walletFixture, id: "w2", chain: "bsc", address: "0x2222222222222222222222222222222222222222", label: "Spare" };
const mockWallet = { ...walletFixture, id: "wm", chain: "mock", address: "0x3333333333333333333333333333333333333333", label: "Sim" };
const solBasket = {
  ...basketFixture,
  id: "bs",
  name: "US tech",
  chain: "solana",
  items: [
    { token: MINT_A, weightBps: 5000 },
    { token: MINT_B, weightBps: 4000 },
    { token: "cash", weightBps: 1000 },
  ],
};
const strategies = [
  strategyFixture({ id: "s1", name: "Stocks weekly", enabled: true, walletId: "ws", chain: "solana", allocation: { mode: "basket", basketId: "bs" } }),
  strategyFixture({ id: "s2", name: "Blue chips", enabled: false }),
  strategyFixture({ id: "s3", name: "Sim", enabled: true, walletId: "wm", chain: "mock" }),
];
const gas = (native: string, reserve: string, low: boolean) => ({
  native,
  reserve,
  low,
  runway: 12,
  swapFee: { economy: "5000", standard: null, fast: null },
  swapFeeUsd: { economy: 0.001, standard: null, fast: null },
});

describe("gasNeed", () => {
  it("matches the admin panel rule and never goes below the reserve", () => {
    expect(gasNeed({ solana: true, native: 0n, reserve: 0n, tokens: 2, forwarding: false }).need).toBe(11_000_000n);
    expect(gasNeed({ solana: true, native: 0n, reserve: 0n, tokens: 2, forwarding: true }).need).toBe(17_000_000n);
    expect(gasNeed({ solana: false, native: 4n, reserve: 10n, tokens: 5, forwarding: true })).toEqual({ need: 10n, short: 6n });
  });
});

describe("deposit address report", () => {
  const baskets = [basketFixture, solBasket] as never[];
  const report = depositAddressReport([walletFixture, solWallet, spare, mockWallet] as never[], strategies as never[], baskets, (id) =>
    id === "ws"
      ? { gas: gas("2000000", "1000000", false) }
      : id === "w2"
        ? { error: "rpc timeout" }
        : { gas: gas("10000000000000000", "1000000000000000", false) },
  );

  it("lists each real strategy with address, basket token count (cash excluded) and gas top-up", () => {
    expect(report.strategies.map((s) => s.strategyId)).toEqual(["s1", "s2"]);
    const s1 = report.strategies[0]!;
    expect(s1).toMatchObject({
      name: "Stocks weekly",
      enabled: true,
      invested: true,
      chain: "solana",
      address: SOL_ADDR,
      explorerUrl: expect.stringContaining(SOL_ADDR),
    });
    expect(s1.basket).toMatchObject({ mode: "basket", names: ["US tech"], tokens: 2 });
    // 0.005 fees + 2 x 0.003 accounts = 0.011 SOL needed, 0.002 held.
    expect(s1.gas).toMatchObject({
      symbol: "SOL",
      low: true,
      recommendedTopUp: "9000000",
      recommendedTopUpFormatted: "0.009",
      newTokenAccounts: 2,
      runway: 12,
    });
    expect(report.strategies[1]).toMatchObject({ enabled: false, invested: false, chain: "ethereum" });
    expect(report.strategies[1]!.gas).toMatchObject({ low: false, recommendedTopUp: "0" });
  });

  it("flags deposit wallets with no strategy as not invested and keeps gas errors", () => {
    expect(report.notInvested).toEqual([expect.objectContaining({ walletId: "w2", chain: "bsc", gas: null, gasError: "rpc timeout" })]);
  });

  it("renders compact text an agent can act on", () => {
    const text = depositAddressesText(report);
    expect(text).toContain(`«Stocks weekly» [id s1] ON; solana ${SOL_ADDR} -> basket «US tech» (2 tokens)`);
    // What to send: a strategy left on the old "*" setting says plainly that the native coin is not spent.
    expect(text).toContain("(2 tokens); pays with any token (SOL is kept for fees, never spent);");
    expect(text).toContain(`LOW: send ~0.009 SOL to ${SOL_ADDR} first (fees and 2 new token accounts)`);
    expect(text).toContain("«Blue chips» [id s2] OFF: money sent here is NOT invested until it is enabled");
    expect(text).toContain(
      "«Spare» [wallet w2] bsc 0x2222222222222222222222222222222222222222: NO STRATEGY, money sent here is NOT invested; gas: unavailable («rpc timeout»)",
    );
    expect(text).not.toContain("Sim");
  });
});

describe("a strategy with an address on several networks", () => {
  const eth = { ...walletFixture, id: "we", chain: "ethereum", address: "0x4444444444444444444444444444444444444444", label: "Fed", derivationPath: null };
  const many = strategyFixture({
    id: "s4",
    name: "Fed on BNB",
    enabled: true,
    walletId: "ws",
    chain: "solana",
    allocation: { mode: "basket", basketId: "mix" },
    depositChains: ["bsc"],
    lanes: [solWallet, eth, spare].map((w) => ({ chain: w.chain, walletId: w.id, address: w.address })),
  });
  const mix = {
    ...solBasket,
    id: "mix",
    items: [
      { token: MINT_A, weightBps: 5000 },
      { token: `0x${"c".repeat(40)}`, weightBps: 5000, chain: "ethereum" },
    ],
  };
  const report = depositAddressReport([solWallet, eth, spare] as never, [many] as never, [mix] as never, () => ({
    gas: gas("2000000", "1000000", false) as never,
  }));

  it("names every one of them, and says which only takes deposits", () => {
    expect(report.strategies[0]!.address).toBe(SOL_ADDR);
    expect(report.strategies[0]!.otherAddresses.map((o) => [o.chain, o.address, o.buysHere])).toEqual([
      ["ethereum", eth.address, true],
      ["bsc", spare.address, false],
    ]);
    const text = depositAddressesText(report);
    expect(text).toContain(`also ethereum ${eth.address};`);
    expect(text).toContain(`also bsc ${spare.address} (deposits only: the money moves to where it buys);`);
  });
  it("never calls one of them an address without a strategy", () => {
    expect(report.notInvested).toEqual([]);
  });
  it("counts new token accounts only for what is bought on that network", () => {
    expect(report.strategies[0]!.gas!.newTokenAccounts).toBe(1);
  });
});

describe("get_deposit_addresses tool", () => {
  it("reads wallets, strategies, baskets and gas for key-holding wallets only, and returns the report", async () => {
    const watch = { ...spare, id: "w3", hasKey: false, keySource: "watch", derivationPath: null };
    const { api, calls } = fakeApi({
      "GET /api/wallets": { body: [solWallet, watch] },
      "GET /api/strategies": { body: [strategies[0]] },
      "GET /api/baskets": { body: [solBasket] },
      "GET /api/wallets/ws/gas": { body: gas("50000000", "1000000", false) },
    });
    const result = await tool("get_deposit_addresses").call({}, createToolContext(api));
    expect(result.isError).toBeFalsy();
    expect(calls.filter((c) => c.path.endsWith("/gas")).map((c) => c.path)).toEqual(["/api/wallets/ws/gas"]);
    const data = result.structuredContent as ReturnType<typeof depositAddressReport>;
    expect(data.strategies[0]!.gas).toMatchObject({ low: false, recommendedTopUp: "0" });
    expect(data.notInvested[0]).toMatchObject({ walletId: "w3", gas: null, gasError: null });
    expect(textOf(result)).toContain("gas: 0.05 SOL, about 12 swaps; ok");
    expect(textOf(result)).toContain("gas: not paid from this address");
    expect(tool("get_deposit_addresses").annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
});
