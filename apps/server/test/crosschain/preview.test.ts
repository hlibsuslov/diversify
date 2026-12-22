import { DEFAULT_CROSS_CHAIN, type ChainKey, type StockProvider, type Tradability, type WalletResiduals } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import type { BridgeAdapter } from "../../src/engine/bridge-cctp.ts";
import { PreviewError, previewCrossChain, type PreviewDeps } from "../../src/engine/crosschain.ts";

// Gathering the inputs of a comparison: which tokens are the same underlying, what each chain's fees are, what the owner's own
// wallets hold free. The planner's choices are in planner.test.ts.

const NOW = new Date("2026-12-14T12:00:00.000Z");
const NVDAX_SOL = "NvdaXSolMint1111111111111111111111111111111";
const NVDAON_SOL = "NvdaOnSolMint111111111111111111111111111111";
const NVDAX_ETH = "0x1000000000000000000000000000000000000001";
const stock = (provider: StockProvider) => ({ provider, ticker: "NVDA", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null });

let store: Store;
afterEach(() => store.db.close());

function seed(): Store {
  store = new Store(openDb(":memory:"));
  const add = (chain: ChainKey, address: string, symbol: string, provider: StockProvider) => {
    store.upsertTokenSeed({ chain, address, symbol, name: `${symbol} token`, decimals: 8, logoUrl: null, source: "test", verified: true, tags: [] });
    store.setTokenStock(chain, address, stock(provider));
  };
  add("solana", NVDAX_SOL, "NVDAx", "xstocks");
  add("solana", NVDAON_SOL, "NVDAon", "ondo");
  add("ethereum", NVDAX_ETH, "NVDAx", "xstocks");
  store.upsertTokenSeed({
    chain: "ethereum",
    address: "0x2000000000000000000000000000000000000002",
    symbol: "PEPE",
    name: "Pepe",
    decimals: 18,
    logoUrl: null,
    source: "test",
    verified: true,
    tags: [],
  });
  return store;
}

const assessment = (chain: ChainKey, token: string, roundTripPct: number): Tradability => ({
  chain,
  token,
  symbol: null,
  quoteAsset: "usdc",
  checkedAt: NOW.toISOString(),
  status: "TRADABLE",
  maxTradableUsd: 100,
  sizes: [
    {
      usd: 100,
      amountIn: "100000000",
      status: "TRADABLE",
      reason: null,
      buy: { source: "x", router: null, executable: true, amountOut: "1", priceImpactBps: 10, error: null },
      sell: null,
      alternatives: [],
      roundTripCostPct: roundTripPct,
      referenceDeviationPct: null,
    },
  ],
});

function adapter(over: Partial<BridgeAdapter> = {}): BridgeAdapter {
  return {
    id: "cctp-v2",
    assetOn: () => "usdc",
    support: (from: ChainKey, to: ChainKey) =>
      from === "ethereum" && to === "solana"
        ? { supported: true, executable: false, reason: "Not executable yet: the Solana destination leg of CCTP is plan-only here" }
        : { supported: false, executable: false, reason: "no route" },
    quote: async () => ({ feeBps: 0, maxFee: 0n, minFinalityThreshold: 2000, timeSec: { min: 900, max: 1500 } }),
    ...over,
  } as unknown as BridgeAdapter;
}

const residualsOf =
  (rows: Record<string, { asset: string; decimals: number; balance: string; free: string; usdValue: number | null }[]>): PreviewDeps["residuals"] =>
  async (w) =>
    ({
      walletId: w.id,
      checkedAt: NOW.toISOString(),
      assets: (rows[w.id] ?? []).map((r) => ({ symbol: null, claimedByPots: "0", inFlight: "0", strategies: [], ...r })),
    }) as unknown as WalletResiduals;

function deps(over: Partial<PreviewDeps> = {}): PreviewDeps {
  return {
    store,
    chains: { enabled: () => true, get: () => ({ estimateSwapFee: async () => 1_000_000_000_000_000n, estimateApprovalFee: undefined }) as never },
    prices: { valueUsd: async (_c, _a, v) => Number(v) / 1e18 },
    adapter: adapter(),
    residuals: residualsOf({}),
    now: () => NOW,
    ...over,
  };
}

describe("which tokens a comparison covers", () => {
  it("takes every listed representation of the underlying, and marks only the named token as the one asked for", async () => {
    seed();
    store.setKv(`tradability:solana:${NVDAX_SOL}`, assessment("solana", NVDAX_SOL, 1));
    store.setKv(`tradability:ethereum:${NVDAX_ETH}`, assessment("ethereum", NVDAX_ETH, 3));
    const p = await previewCrossChain(deps(), { sourceChain: "ethereum", amountUsd: 100, target: { chain: "solana", token: NVDAX_SOL } });
    expect(p.target.underlying).toBe("NVDA");
    expect(p.target.representations.map((r) => `${r.chain}:${r.symbol}`).sort()).toEqual(["ethereum:NVDAx", "solana:NVDAon", "solana:NVDAx"]);
    // The named token is on another chain: bridging to it, or the same share from another issuer here, or waiting. The Ondo token on Solana isn't offered.
    expect(p.options.map((o) => o.kind)).toEqual(["alternative_representation", "bridge_then_buy", "accumulate"]);
    expect(p.options[1]).toMatchObject({ kind: "bridge_then_buy", chain: "solana", token: { address: NVDAX_SOL } });
    expect(p.options[0]).toMatchObject({ kind: "alternative_representation", feasible: true, chain: "ethereum" });
  });

  it("with only the underlying named, every representation counts as asked for", async () => {
    seed();
    const p = await previewCrossChain(deps(), { sourceChain: "solana", amountUsd: 100, target: { underlying: "nvda" } });
    expect(p.target.underlying).toBe("NVDA");
    expect(p.options.filter((o) => o.kind === "local_buy")).toHaveLength(2); // both Solana tokens, each its own instrument
    expect(p.options.filter((o) => o.kind === "alternative_representation")).toHaveLength(0);
  });

  it("a token that is not a share is only itself", async () => {
    seed();
    const p = await previewCrossChain(deps(), {
      sourceChain: "ethereum",
      amountUsd: 100,
      target: { chain: "ethereum", token: "0x2000000000000000000000000000000000000002" },
    });
    expect(p.target.underlying).toBeNull();
    expect(p.target.representations).toHaveLength(1);
  });

  it("a coin's symbol is not the company whose name contains it", async () => {
    seed();
    const add = (address: string, symbol: string, name: string) =>
      store.upsertTokenSeed({ chain: "ethereum", address, symbol, name, decimals: 18, logoUrl: null, source: "test", verified: true, tags: [] });
    const [uni, oled] = ["0x4000000000000000000000000000000000000004", "0x5000000000000000000000000000000000000005"];
    add(uni, "UNI", "Uniswap");
    add(oled, "OLEDx", "Universal Display xStock");
    const stock = { provider: "xstocks" as const, ticker: "OLED", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null };
    store.setTokenStock("ethereum", oled, stock);
    const ask = (underlying: string) => previewCrossChain(deps(), { sourceChain: "ethereum", amountUsd: 5, target: { underlying } });
    expect((await ask("Uni")).target.underlying).toBe("OLED");
    store.setTokenRanks([{ chain: "ethereum", address: uni, rank: 29, coingeckoId: "uniswap" }]);
    await expect(ask("Uni")).rejects.toMatchObject({ code: "not_found" });
  });

  it("names what's wrong: an unknown token, an unknown share, a wallet on another chain", async () => {
    seed();
    await expect(
      previewCrossChain(deps(), { sourceChain: "ethereum", amountUsd: 1, target: { chain: "ethereum", token: "0x3000000000000000000000000000000000000003" } }),
    ).rejects.toMatchObject({ code: "not_in_catalog" });
    await expect(previewCrossChain(deps(), { sourceChain: "ethereum", amountUsd: 1, target: { underlying: "ZZZZ" } })).rejects.toBeInstanceOf(PreviewError);
    store.insertWallet({ id: "w-sol", chain: "solana", address: "A".repeat(44), label: "Sol", role: "deposit", secret: null });
    await expect(previewCrossChain(deps(), { sourceChain: "ethereum", amountUsd: 1, target: { underlying: "NVDA" }, walletId: "w-sol" })).rejects.toMatchObject(
      { code: "wallet_chain" },
    );
  });
});

describe("what the comparison reads", () => {
  it("prices every chain's network fees, and Circle's fee only for pairs that are supported", async () => {
    seed();
    const quotes: string[] = [];
    const p = await previewCrossChain(
      deps({
        adapter: adapter({
          quote: async (req) => {
            quotes.push(`${req.from}>${req.to}:${req.amount}:${req.speed}`);
            return { feeBps: 1, maxFee: 0n, minFinalityThreshold: 1000, timeSec: { min: 20, max: 120 } };
          },
        }),
      }),
      { sourceChain: "ethereum", amountUsd: 100, target: { chain: "solana", token: NVDAX_SOL }, speed: "fast" },
    );
    expect(quotes).toEqual(["ethereum>solana:100000000:fast"]);
    const bridge = p.options.find((o) => o.kind === "bridge_then_buy")!;
    expect(bridge.costs.find((c) => c.code === "bridge_protocol_fee")!.usd).toBeCloseTo(0.01, 4);
    expect(bridge.costs.find((c) => c.code === "bridge_destination_fee")!.usd).toBeCloseTo(0.001, 6); // 0.001 of the chain's coin at $1
    expect(bridge.needs).toEqual([`get_tradability solana ${NVDAX_SOL}`]);
  });

  it("keeps going when Circle can't be reached, and says so on that route", async () => {
    seed();
    const p = await previewCrossChain(
      deps({
        adapter: adapter({
          quote: async () => {
            throw new Error("Circle's attestation service is unreachable");
          },
        }),
      }),
      { sourceChain: "ethereum", amountUsd: 100, target: { chain: "solana", token: NVDAX_SOL } },
    );
    const bridge = p.options.find((o) => o.kind === "bridge_then_buy")!;
    expect(bridge.feasible).toBe(false);
    expect(bridge.blockers.join(" ")).toMatch(/unreachable/);
    expect(p.options.some((o) => o.kind === "accumulate")).toBe(true);
  });

  it("reads the paying wallet's free stablecoin, never what a pot claims", async () => {
    seed();
    store.insertWallet({ id: "w-eth", chain: "ethereum", address: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf", label: "Main", role: "deposit", secret: null });
    store.setKv(`tradability:ethereum:${NVDAX_ETH}`, assessment("ethereum", NVDAX_ETH, 3));
    const usdc = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
    // 100 USDC on the wallet, 80 of them claimed by pots: 20 are free.
    const p = await previewCrossChain(
      deps({ residuals: residualsOf({ "w-eth": [{ asset: usdc, decimals: 6, balance: "100000000", free: "20000000", usdValue: 100 }] }) }),
      {
        sourceChain: "ethereum",
        amountUsd: 50,
        target: { chain: "ethereum", token: NVDAX_ETH },
        walletId: "w-eth",
      },
    );
    expect(p.freeStableUsd).toBe(20);
    expect(p.options.find((o) => o.kind === "local_buy")).toMatchObject({ feasible: false });
    expect(p.options.find((o) => o.kind === "local_buy")!.blockers.join(" ")).toMatch(/only \$20\.00 of free stablecoin/);
  });

  it("finds the free part of a wanted token on the owner's wallets on other chains, ignoring what is claimed", async () => {
    seed();
    store.insertWallet({ id: "w-sol", chain: "solana", address: "B".repeat(44), label: "Solana main", role: "deposit", secret: null });
    store.setKv(`tradability:ethereum:${NVDAX_ETH}`, assessment("ethereum", NVDAX_ETH, 3));
    const p = await previewCrossChain(
      deps({
        residuals: residualsOf({
          // 10 tokens at $30 each: 4 free, 6 claimed by a strategy's pot -> $120 free of $300.
          "w-sol": [{ asset: NVDAX_SOL, decimals: 8, balance: "1000000000", free: "400000000", usdValue: 300 }],
        }),
      }),
      { sourceChain: "ethereum", amountUsd: 100, target: { chain: "solana", token: NVDAX_SOL } },
    );
    const held = p.options.find((o) => o.kind === "existing_balance")!;
    expect(held).toMatchObject({ feasible: true, executable: true, totalCostUsd: 0, chain: "solana" });
    expect(held.steps[0]).toMatch(/\$120\.00 of NVDAx is free in Solana main/);
  });

  it("skips what can't be read and says which wallet, instead of failing the comparison", async () => {
    seed();
    store.insertWallet({ id: "w-sol", chain: "solana", address: "B".repeat(44), label: "Solana main", role: "deposit", secret: null });
    const p = await previewCrossChain(
      deps({
        residuals: async () => {
          throw new Error("RPC unreachable");
        },
      }),
      { sourceChain: "ethereum", amountUsd: 100, target: { chain: "solana", token: NVDAX_SOL } },
    );
    expect(p.notes.join(" ")).toMatch(/Solana main: holdings couldn't be read \(RPC unreachable\)/);
  });

  it("refuses a disabled source chain, and treats a disabled destination chain as a blocker on that route", async () => {
    seed();
    await expect(
      previewCrossChain(deps({ chains: { enabled: () => false, get: () => ({}) as never } }), {
        sourceChain: "ethereum",
        amountUsd: 1,
        target: { underlying: "NVDA" },
      }),
    ).rejects.toMatchObject({
      code: "chain_disabled",
    });
    const p = await previewCrossChain(
      deps({ chains: { enabled: (c: ChainKey) => c !== "solana", get: () => ({ estimateSwapFee: async () => 1n }) as never } }),
      { sourceChain: "ethereum", amountUsd: 100, target: { chain: "solana", token: NVDAX_SOL } },
    );
    expect(p.options.find((o) => o.kind === "bridge_then_buy")!.blockers.join(" ")).toMatch(/Solana is disabled on this server/);
  });

  it("uses the owner's bounds from settings", async () => {
    seed();
    store.updateSettings({ crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: true, minGainPct: 7 } });
    const p = await previewCrossChain(deps(), { sourceChain: "ethereum", amountUsd: 100, target: { underlying: "NVDA" } });
    expect(p.settings).toEqual({ enabled: true, maxBridgeFeePct: 0.5, minGainPct: 7, autoLanes: true, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
  });
});

describe("the comparison when what it reads fails or is odd", () => {
  it("leaves a fee unknown, and the route not feasible, when the chain's estimate or the price fails", async () => {
    seed();
    store.setKv(`tradability:ethereum:${NVDAX_ETH}`, assessment("ethereum", NVDAX_ETH, 3));
    const target = { chain: "ethereum" as const, token: NVDAX_ETH };
    const swapFails = await previewCrossChain(
      deps({
        chains: {
          enabled: () => true,
          get: () => ({ estimateSwapFee: async () => Promise.reject(new Error("rpc")), estimateApprovalFee: async () => 1n }) as never,
        },
      }),
      { sourceChain: "ethereum", amountUsd: 100, target },
    );
    expect(swapFails.options.find((o) => o.kind === "local_buy")!.blockers.join(" ")).toMatch(/network fee of Ethereum can't be estimated/);
    const approvalFails = await previewCrossChain(
      deps({
        chains: {
          enabled: () => true,
          get: () => ({ estimateSwapFee: async () => 1n, estimateApprovalFee: async () => Promise.reject(new Error("rpc")) }) as never,
        },
      }),
      { sourceChain: "ethereum", amountUsd: 100, target },
    );
    expect(approvalFails.options.find((o) => o.kind === "local_buy")!.feasible).toBe(false);
    const noPrice = await previewCrossChain(deps({ prices: { valueUsd: async () => Promise.reject(new Error("no price")) } }), {
      sourceChain: "ethereum",
      amountUsd: 100,
      target,
    });
    expect(noPrice.options.find((o) => o.kind === "local_buy")!.feasible).toBe(false);
  });

  it("prices an approval where the chain sends one, and takes a thrown string from the bridge as its message", async () => {
    seed();
    const p = await previewCrossChain(
      deps({
        chains: {
          enabled: () => true,
          get: () => ({ estimateSwapFee: async () => 1_000_000_000_000_000n, estimateApprovalFee: async () => 500_000_000_000_000n }) as never,
        },
        adapter: adapter({
          quote: async () => {
            throw "plain string";
          },
        }),
      }),
      { sourceChain: "ethereum", amountUsd: 100, target: { chain: "solana", token: NVDAX_SOL } },
    );
    expect(p.options.find((o) => o.kind === "bridge_then_buy")!.blockers.join(" ")).toMatch(/plain string/);
  });

  it("counts a missing row as nothing free, and tells which reads failed", async () => {
    seed();
    store.insertWallet({ id: "w-eth", chain: "ethereum", address: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf", label: "Main", role: "deposit", secret: null });
    store.setKv(`tradability:ethereum:${NVDAX_ETH}`, assessment("ethereum", NVDAX_ETH, 3));
    const target = { chain: "ethereum" as const, token: NVDAX_ETH };
    const none = await previewCrossChain(deps({ residuals: residualsOf({}) }), { sourceChain: "ethereum", amountUsd: 10, target, walletId: "w-eth" });
    expect(none.freeStableUsd).toBe(0);
    const overdrawn = await previewCrossChain(
      deps({
        residuals: residualsOf({
          "w-eth": [{ asset: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6, balance: "5000000", free: "-1000000", usdValue: 5 }],
        }),
      }),
      { sourceChain: "ethereum", amountUsd: 10, target, walletId: "w-eth" },
    );
    expect(overdrawn.freeStableUsd).toBe(0);
    const failing = await previewCrossChain(
      deps({
        residuals: async () => {
          throw new Error("balances unavailable");
        },
      }),
      { sourceChain: "ethereum", amountUsd: 10, target, walletId: "w-eth" },
    );
    expect(failing.freeStableUsd).toBeNull();
    expect(failing.notes.join(" ")).toMatch(/free balance couldn't be read \(balances unavailable\)/);
    const stringy = await previewCrossChain(
      deps({
        residuals: async () => {
          throw "boom";
        },
      }),
      { sourceChain: "ethereum", amountUsd: 10, target, walletId: "w-eth" },
    );
    expect(stringy.notes.join(" ")).toMatch(/\(error\)/);
  });

  it("ignores holdings it can't value, empty ones, other tokens, and wallets on chains that are off", async () => {
    seed();
    store.insertWallet({ id: "w-sol", chain: "solana", address: "B".repeat(44), label: "Sol", role: "deposit", secret: null });
    store.insertWallet({ id: "w-eth2", chain: "ethereum", address: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf", label: "Eth", role: "deposit", secret: null });
    const rows = (over: object) => [{ asset: NVDAX_SOL, decimals: 8, balance: "100", free: "100", usdValue: 100, ...over }];
    for (const odd of [{ usdValue: null }, { free: "0" }, { balance: "0" }, { asset: "SomeOtherMint" }]) {
      const p = await previewCrossChain(deps({ residuals: residualsOf({ "w-sol": rows(odd) }) }), {
        sourceChain: "ethereum",
        amountUsd: 100,
        target: { chain: "solana", token: NVDAX_SOL },
      });
      expect(
        p.options.some((o) => o.kind === "existing_balance"),
        JSON.stringify(odd),
      ).toBe(false);
    }
    const off = await previewCrossChain(
      deps({
        chains: { enabled: (c: ChainKey) => c === "ethereum", get: () => ({ estimateSwapFee: async () => 1n }) as never },
        residuals: residualsOf({ "w-sol": rows({}) }),
      }),
      {
        sourceChain: "ethereum",
        amountUsd: 100,
        target: { chain: "solana", token: NVDAX_SOL },
      },
    );
    expect(off.options.some((o) => o.kind === "existing_balance")).toBe(false);
  });

  it("adds the named token when its share's list doesn't hold it, and only counts shares by their own ticker", async () => {
    seed();
    store.upsertTokenSeed({
      chain: "bsc",
      address: "0x3000000000000000000000000000000000000003",
      symbol: "XYZ",
      name: "Other Co",
      decimals: 18,
      logoUrl: null,
      source: "test",
      verified: true,
      tags: [],
    });
    store.setTokenStock("bsc", "0x3000000000000000000000000000000000000003", { ...stock("bstocks"), ticker: "ABC" });
    const p = await previewCrossChain(deps(), {
      sourceChain: "bsc",
      amountUsd: 10,
      target: { chain: "bsc", token: "0x3000000000000000000000000000000000000003" },
    });
    expect(p.target.underlying).toBe("ABC");
    expect(p.target.representations.map((r) => r.symbol)).toEqual(["XYZ"]);
    // A symbol search that only matches by ticker of another share is not the same underlying.
    const none = await previewCrossChain(deps(), { sourceChain: "bsc", amountUsd: 10, target: { underlying: "XYZ" } }).catch((e: unknown) => e);
    expect(none).toBeInstanceOf(PreviewError);
  });
});
