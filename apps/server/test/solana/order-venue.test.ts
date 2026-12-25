import { getAddressEncoder, getBase64EncodedWireTransaction } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ORDER_PROGRAMS } from "../../src/chains/solana/order-guard.ts";
import { JupiterError } from "../../src/chains/solana/jupiter.ts";
import { DirectUnsupportedError, QUOTE_ONLY_WALLET, type SwapQuoteRequest } from "../../src/chains/types.ts";
import { addr, driver, json, mockNetwork, parsedMint, rpcContext, TOKEN_2022, TOKEN_PROGRAM, USDC } from "./helpers.ts";
import { decodeTx, recorded, reencode, type RecordedOrder } from "./order-helpers.ts";

/** Jupiter's /swap/v2/order as an execution venue: when it is chosen, why it is not, and what the driver builds from it. */

const USDC_SOL = recorded.cases.find((c) => c.name === "usdc-sol")!;
const ONDO = recorded.cases.find((c) => c.name === "ondo-asml")!;
const TAKER = recorded.taker;
const LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";

const requestFor = (c: RecordedOrder, over: Partial<SwapQuoteRequest> = {}): SwapQuoteRequest => ({
  assetIn: c.inputNative ? "native" : c.order.inputMint,
  assetOut: c.outputNative ? "native" : c.order.outputMint,
  amountIn: BigInt(c.order.inAmount),
  slippageBps: 100,
  wallet: TAKER,
  ...over,
});

/** What Metis (the pinned route) answers for the same swap, `out` units. */
const metisQuote = (c: RecordedOrder, out: bigint) => ({
  inputMint: c.order.inputMint,
  inAmount: c.order.inAmount,
  outputMint: c.order.outputMint,
  outAmount: out.toString(),
  otherAmountThreshold: ((out * 99n) / 100n).toString(),
  swapMode: "ExactIn",
  slippageBps: 100,
  priceImpactPct: "0.0013",
  routePlan: [
    {
      swapInfo: {
        ammKey: addr(20),
        label: "Raydium",
        inputMint: c.order.inputMint,
        outputMint: c.order.outputMint,
        inAmount: c.order.inAmount,
        outAmount: out.toString(),
      },
    },
  ],
});

const tableAccount = (addresses: readonly string[]) => {
  const bytes = new Uint8Array(56 + 32 * addresses.length);
  addresses.forEach((a, i) => bytes.set(getAddressEncoder().encode(a as never), 56 + 32 * i));
  return {
    lamports: 1,
    owner: LOOKUP_TABLE_PROGRAM,
    data: [Buffer.from(bytes).toString("base64"), "base64"],
    executable: false,
    rentEpoch: 0,
    space: bytes.length,
  };
};

interface World {
  c: RecordedOrder;
  metis?: unknown;
  order?: unknown;
  /** The mint accounts: by default USDC is an SPL Token mint and everything else a Token-2022 one. */
  mint?: (key: string) => unknown;
  tableOwner?: string;
}
/** Network answers: Metis' quote, the recorded order, the mints and the lookup tables on chain. */
function network(w: World) {
  const tables = new Map(Object.entries(recorded.tables).map(([k, v]) => [k, v.addresses]));
  return mockNetwork({
    http: (url) => {
      if (url.includes("/swap/v2/order") && typeof w.order === "function") return w.order();
      if (url.includes("/swap/v1/quote") && typeof w.metis === "function") return w.metis();
      if (url.includes("/swap/v2/order")) return w.order instanceof Response ? w.order : json(w.order ?? w.c.order);
      if (url.includes("/swap/v1/quote")) return w.metis instanceof Response ? w.metis : json(w.metis ?? metisQuote(w.c, BigInt(w.c.order.outAmount) / 2n));
      return undefined;
    },
    rpc: {
      getAccountInfo: (params) => {
        const [key, config] = params as [string, { encoding: string }];
        if (config.encoding === "base64") {
          const addresses = tables.get(key);
          return rpcContext(addresses ? { ...tableAccount(addresses), owner: w.tableOwner ?? LOOKUP_TABLE_PROGRAM } : null);
        }
        return rpcContext(w.mint ? w.mint(key) : parsedMint({ program: key === USDC ? TOKEN_PROGRAM : TOKEN_2022 }));
      },
    },
  });
}

let logs: { level: string; code: string; message: string }[] = [];
const onVenue = (level: string, code: string, message: string) => void logs.push({ level, code, message });
const ON = { jupiterOrder: () => ({ enabled: true, minAdvantageBps: 50 }), onVenue };
const venueDriver = (over = {}) => driver({ ...ON, ...over });

/** The clock a recorded order is quoted at: inside its fill's life. */
const at = (c: RecordedOrder, secondsLeft = 40) => vi.setSystemTime((Number(c.order.expireAt) - secondsLeft) * 1000);

/** The recorded order with its transaction changed by `change` (the wallet's accounts, amounts, programs...). */
const tampered = (c: RecordedOrder, change: Parameters<typeof reencode>[1]) => {
  const tx = decodeTx(c.order.transaction);
  return { ...c.order, transaction: getBase64EncodedWireTransaction({ ...tx, messageBytes: reencode(tx, change).messageBytes }) };
};

beforeEach(() => {
  logs = [];
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("choosing the order venue", () => {
  it("is off by default: Metis only, and /order is never asked", async () => {
    at(USDC_SOL);
    const net = network({ c: USDC_SOL });
    const q = await driver().quote(requestFor(USDC_SOL));
    expect(q.venue).toBeUndefined();
    expect(net.httpCalls.map((c) => new URL(c.url).pathname)).toEqual(["/swap/v1/quote"]);
  });

  it("uses the order when it pays more than Metis by the margin, as the wallet receives it", async () => {
    at(USDC_SOL);
    const net = network({ c: USDC_SOL });
    const q = await venueDriver().quote(requestFor(USDC_SOL));
    expect(q).toMatchObject({
      dex: "jupiter",
      venue: "jupiter-order",
      assetIn: USDC,
      assetOut: "native",
      amountIn: 10_000_000n,
      expectedOut: 174_587_866n,
      // The owner's slippage is the floor the order has to honour; the fill pays the quoted amount exactly.
      minOut: 172_841_987n,
      priceImpactBps: 2,
      liquidityUsd: null,
    });
    expect(q.route).toMatch(/jupiterz \(Jupiter order\)/);
    expect(q.payload).toMatchObject({
      venue: "jupiter-order",
      requestId: USDC_SOL.order.requestId,
      transaction: USDC_SOL.order.transaction,
      opensAccounts: 0,
      loaded: [],
    });
    const order = net.httpCalls.find((c) => c.url.includes("/swap/v2/order"))!;
    expect(Object.fromEntries(new URL(order.url).searchParams)).toEqual({
      inputMint: USDC,
      outputMint: "So11111111111111111111111111111111111111112",
      amount: "10000000",
      taker: TAKER,
      excludeRouters: "metis,dflow,okx",
    });
    expect(logs).toEqual([]);
  });

  it("keeps Metis when the order does not beat it by the margin, and takes it at a margin of zero", async () => {
    at(USDC_SOL);
    network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 174_500_000n) });
    expect((await venueDriver().quote(requestFor(USDC_SOL))).venue).toBeUndefined();
    expect((await venueDriver({ jupiterOrder: () => ({ enabled: true, minAdvantageBps: 0 }) }).quote(requestFor(USDC_SOL))).venue).toBe("jupiter-order");
  });

  it("counts what each leaves after its network fee where the coin can be priced in the output: the maker pays the order's, the wallet a swap's signature", async () => {
    at(USDC_SOL);
    // Metis pays 2,134 lamports more than the order, and costs the wallet a 5,000-lamport signature the order does not.
    network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 174_590_000n) });
    const exact = venueDriver({ jupiterOrder: () => ({ enabled: true, minAdvantageBps: 0 }) });
    expect((await exact.quote(requestFor(USDC_SOL))).venue).toBeUndefined();
    // The output is SOL: one lamport of fee is one unit of output.
    const net = await exact.quote({ ...requestFor(USDC_SOL), outPerNative: 1 });
    expect(net).toMatchObject({ venue: "jupiter-order", expectedOut: 174_587_866n, networkFee: 0n, gasEstimate: null });
    // The margin still has to be beaten: 2,866 lamports are 0.16 bps of the output.
    expect(
      (await venueDriver({ jupiterOrder: () => ({ enabled: true, minAdvantageBps: 1 }) }).quote({ ...requestFor(USDC_SOL), outPerNative: 1 })).venue,
    ).toBeUndefined();
    // A swap of ours is counted at its signature only, whatever it turns out to pay: Metis is not made dearer than it is.
    network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 174_592_867n) });
    expect((await exact.quote({ ...requestFor(USDC_SOL), outPerNative: 1 })).venue).toBeUndefined();
    network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 174_592_865n) });
    expect((await exact.quote({ ...requestFor(USDC_SOL), outPerNative: 1 })).venue).toBe("jupiter-order");
  });

  it("resolves lookup tables for an Ondo fill and prices a token Metis cannot route", async () => {
    at(ONDO);
    const net = network({ c: ONDO, metis: json({ error: "The token is not tradable", errorCode: "TOKEN_NOT_TRADABLE" }, 400) });
    const q = await venueDriver().quote(requestFor(ONDO));
    expect(q).toMatchObject({ venue: "jupiter-order", expectedOut: 7_523_373n, assetOut: ONDO.order.outputMint });
    expect((q.payload as { loaded: string[] }).loaded).toHaveLength(23);
    expect(net.calls("getAccountInfo").filter((c) => (c.params[1] as { encoding: string }).encoding === "base64")).toHaveLength(1);
  });

  it("reads each lookup table once for as long as it is fresh", async () => {
    at(ONDO);
    const net = network({ c: ONDO, metis: json({ error: "x", errorCode: "TOKEN_NOT_TRADABLE" }, 400) });
    const d = venueDriver();
    await d.quote(requestFor(ONDO));
    await d.quote(requestFor(ONDO));
    expect(net.calls("getAccountInfo").filter((c) => (c.params[1] as { encoding: string }).encoding === "base64")).toHaveLength(1);
  });

  it("fails with Metis' own error when neither route exists", async () => {
    at(USDC_SOL);
    network({ c: USDC_SOL, metis: json({ error: "no route", errorCode: "NO_ROUTES_FOUND" }, 400), order: json({ error: "Failed to get quotes" }, 400) });
    const err = await venueDriver()
      .quote(requestFor(USDC_SOL))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JupiterError);
    expect((err as JupiterError).noRoute).toBe(true);
    expect(logs[0]).toMatchObject({ level: "info", code: "venue.order_unavailable" });
  });

  it("keeps the pinned route for a buy that is to be delivered to someone else, and off Solana devnet", async () => {
    at(USDC_SOL);
    const net = network({ c: USDC_SOL });
    const q = await venueDriver().quote(requestFor(USDC_SOL, { directDelivery: true }));
    expect(q.venue).toBeUndefined();
    expect(net.httpCalls.some((c) => c.url.includes("/swap/v2/order"))).toBe(false);
    await expect(venueDriver({ chain: "solana-devnet" }).quote(requestFor(USDC_SOL))).rejects.toThrow(/mainnet only/);
  });

  it("is not asked for a wallet nobody holds: a quote that only measures can never be an order", async () => {
    at(USDC_SOL);
    const net = network({ c: USDC_SOL, order: json({ error: "Winning quote has no transaction" }, 400) });
    const q = await venueDriver().quote(requestFor(USDC_SOL, { wallet: QUOTE_ONLY_WALLET.solana }));
    expect(q.venue).toBeUndefined();
    expect(net.httpCalls.map((c) => new URL(c.url).pathname)).toEqual(["/swap/v1/quote"]);
    expect(logs).toEqual([]);
  });

  describe("is not asked when it cannot win or keeps refusing", () => {
    const orders = (net: ReturnType<typeof network>) => net.httpCalls.filter((c) => c.url.includes("/swap/v2/order")).length;
    const quotes = (net: ReturnType<typeof network>) => net.httpCalls.filter((c) => c.url.includes("/swap/v1/quote")).length;
    const REFUSED = (error: string) => json({ error }, 400);
    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

    it("skips it when the pinned route already pays our own price within its margin, and asks when it pays less or no price is given", async () => {
      at(USDC_SOL);
      const fair = 174_600_000n;
      let net = network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 174_000_000n) });
      expect((await venueDriver().quote(requestFor(USDC_SOL, { fairOut: fair }))).venue).toBeUndefined();
      expect(orders(net)).toBe(0);
      net = network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 173_700_000n) });
      expect((await venueDriver().quote(requestFor(USDC_SOL, { fairOut: fair }))).venue).toBe("jupiter-order");
      expect(orders(net)).toBe(1);
      net = network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 174_000_000n) });
      await venueDriver().quote(requestFor(USDC_SOL));
      expect(orders(net)).toBe(1);
      // The pinned route's quote was refused by a check: any better one will do, whatever our price says.
      net = network({ c: USDC_SOL, metis: metisQuote(USDC_SOL, 174_000_000n) });
      expect((await venueDriver().quote(requestFor(USDC_SOL, { fairOut: fair, venueMarginBps: 0 }))).venue).toBe("jupiter-order");
      expect(orders(net)).toBe(1);
    });

    it("compares with the pinned quote in hand instead of asking for it again, while it is fresh and for the same swap", async () => {
      at(USDC_SOL);
      const net = network({ c: USDC_SOL });
      const d = venueDriver();
      const pinned = await d.quote(requestFor(USDC_SOL, { directDelivery: true }));
      expect((await d.quote(requestFor(USDC_SOL, { pinned }))).venue).toBe("jupiter-order");
      expect(quotes(net)).toBe(1);
      await d.quote(requestFor(USDC_SOL, { pinned: { ...pinned, amountIn: 1n } }));
      expect(quotes(net)).toBe(2);
      later(5_001);
      await d.quote(requestFor(USDC_SOL, { pinned }));
      expect(quotes(net)).toBe(3);
    });

    it("remembers a refusal that no retry changes: the asset it takes, its smallest order", async () => {
      at(USDC_SOL);
      const net = network({ c: USDC_SOL, order: () => REFUSED("Only USDC is available for swapping with Ondo tokens") });
      const d = venueDriver();
      for (let i = 0; i < 3; i++) await d.quote(requestFor(USDC_SOL, { venueMarginBps: 0 }));
      expect(orders(net)).toBe(1);
      later(6 * 3_600_000 + 1);
      await d.quote(requestFor(USDC_SOL));
      expect(orders(net)).toBe(2);

      const small = network({ c: USDC_SOL, order: () => REFUSED("Ondo swaps have a minimum size of $1 USD") });
      const e = venueDriver();
      await e.quote(requestFor(USDC_SOL));
      await e.quote(requestFor(USDC_SOL));
      expect(orders(small)).toBe(1);
      // A larger order may be above it.
      await e.quote(requestFor(USDC_SOL, { amountIn: 10_000_001n })).catch(() => null);
      expect(orders(small)).toBe(2);
    });

    it("leaves out for ten minutes a venue that found no fill twice in a row, but still asks when the pinned route has no answer of its own", async () => {
      at(USDC_SOL);
      const net = network({ c: USDC_SOL, order: () => REFUSED("Failed to get quotes") });
      const d = venueDriver();
      for (let i = 0; i < 4; i++) await d.quote(requestFor(USDC_SOL));
      expect(orders(net)).toBe(2);
      await d.quote(requestFor(USDC_SOL, { venueMarginBps: 0 }));
      expect(orders(net)).toBe(3);
      const none = network({ c: USDC_SOL, metis: () => json({ error: "x", errorCode: "NO_ROUTES_FOUND" }, 400), order: () => REFUSED("Failed to get quotes") });
      await expect(d.quote(requestFor(USDC_SOL))).rejects.toThrow();
      expect(orders(none)).toBe(1);
      later(10 * 60_000 + 1);
      const again = network({ c: USDC_SOL });
      await d.quote(requestFor(USDC_SOL));
      expect(orders(again)).toBe(1);
    });

    it("asks again at once after an outage or a rate limit: those say nothing about the token", async () => {
      at(USDC_SOL);
      const net = network({ c: USDC_SOL, order: () => json({ error: "slow down" }, 429) });
      const d = venueDriver();
      for (let i = 0; i < 3; i++) await d.quote(requestFor(USDC_SOL));
      expect(orders(net)).toBe(3);
    });
  });

  it("names Ondo's smallest order only while the venue is on, on mainnet", () => {
    const ondo = { chain: "solana" as const, stock: { provider: "ondo" } as never };
    expect(venueDriver().minBuy(ondo)).toMatchObject({ usd: 1, venue: "jupiter-order" });
    expect(venueDriver().minBuy({ ...ondo, stock: null })).toBeNull();
    expect(driver().minBuy(ondo)).toBeNull();
  });

  it("validates the request before asking either route", async () => {
    at(USDC_SOL);
    network({ c: USDC_SOL });
    await expect(venueDriver().quote(requestFor(USDC_SOL, { amountIn: 0n }))).rejects.toThrow(/amountIn must be positive/);
  });

  describe("an order that is not used says why, once, and the buy goes through Metis", () => {
    const refused = async (w: World, code: string, text: RegExp, secondsLeft = 40) => {
      logs = [];
      at(w.c, secondsLeft);
      network(w);
      const q = await venueDriver().quote(requestFor(w.c));
      expect(q.venue).toBeUndefined();
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ level: "info", code });
      expect(logs[0]!.message).toMatch(text);
    };

    it("when Jupiter built no transaction (the wallet is unfunded)", async () => {
      await refused(
        { c: USDC_SOL, order: { ...USDC_SOL.order, transaction: "", errorCode: 1, errorMessage: "Insufficient funds" } },
        "venue.order_unbuildable",
        /built no transaction \(Insufficient funds\)/,
      );
      await refused({ c: USDC_SOL, order: { ...USDC_SOL.order, transaction: "", errorCode: 2 } }, "venue.order_unbuildable", /error code 2/);
      await refused({ c: USDC_SOL, order: { ...USDC_SOL.order, transaction: "" } }, "venue.order_unbuildable", /no transaction/);
    });

    it("when the router is not one whose transactions can be verified", async () => {
      await refused({ c: USDC_SOL, order: { ...USDC_SOL.order, router: "okx" } }, "venue.router_unverified", /okx builds transactions/);
    });

    it("when Jupiter answers for another swap", async () => {
      await refused({ c: USDC_SOL, order: { ...USDC_SOL.order, inAmount: "9999999" } }, "venue.order_mismatch", /different swap/);
      await refused({ c: USDC_SOL, order: { ...USDC_SOL.order, taker: addr(5) } }, "venue.order_mismatch", /different swap/);
      await refused(
        { c: USDC_SOL, order: { ...USDC_SOL.order, outAmount: "174587867" } },
        "venue.order_mismatch",
        /pays 174587866 but the order says 174587867/,
      );
    });

    it("when an asset is not a token mint", async () => {
      await refused({ c: ONDO, mint: () => null }, "venue.not_a_mint", /not an SPL token mint/);
    });

    it("when the transaction contradicts what was asked (unsafe) or is a form the guard does not know (unsupported)", async () => {
      const lowered = tampered(USDC_SOL, (m) => {
        const fill = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
        new DataView(fill.data.buffer).setBigUint64(8, 20_000_000n, true);
      });
      await refused({ c: USDC_SOL, order: lowered }, "venue.order_unsafe", /takes 20000000 instead of 10000000/);
      await refused({ c: USDC_SOL }, "venue.order_unsupported", /about to expire/, 5);
    });

    it("when its lookup table cannot be read", async () => {
      await refused({ c: ONDO, tableOwner: addr(7) }, "venue.order_unsupported", /cannot be read/);
    });

    it("not again for the same words within ten minutes, but again after", async () => {
      at(USDC_SOL);
      network({ c: USDC_SOL, order: { ...USDC_SOL.order, router: "okx" } });
      const d = venueDriver();
      await d.quote(requestFor(USDC_SOL));
      await d.quote(requestFor(USDC_SOL));
      expect(logs).toHaveLength(1);
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await d.quote(requestFor(USDC_SOL));
      expect(logs).toHaveLength(2);
    });
  });

  it("reports the read-only quote as executable only when the venue is on and the router is verified", async () => {
    const reply = (router: string) => json({ outAmount: "77647", priceImpactPct: "0.0250", router });
    mockNetwork({ http: () => reply("jupiterz") });
    const ask = (d: ReturnType<typeof driver>) => d.readOnlyQuotes({ assetIn: USDC, assetOut: TAKER, amountIn: 1_000_000n }).then((q) => q[0]!.executable);
    expect(await ask(venueDriver())).toBe(true);
    expect(await ask(driver())).toBe(false);
    mockNetwork({ http: () => reply("okx") });
    expect(await ask(venueDriver())).toBe(false);
    mockNetwork({ http: () => json({ error: "Trading is not available outside of market hours" }) });
    expect(await ask(venueDriver())).toBe(false);
  });
});

describe("building the swap from an order quote", () => {
  const quoted = async (c = USDC_SOL, over: Parameters<typeof venueDriver>[0] = {}) => {
    at(c);
    network({ c });
    const d = venueDriver(over);
    return { d, q: await d.quote(requestFor(c)) };
  };

  it("hands back the transaction Jupiter built, for the wallet, with what was approved", async () => {
    const { d, q } = await quoted();
    const [tx, ...more] = await d.buildSwap(q, TAKER, TAKER);
    expect(more).toEqual([]);
    expect(tx).toMatchObject({ label: "swap", recipient: TAKER });
    expect(tx!.payload).toMatchObject({
      txBase64: USDC_SOL.order.transaction,
      outAsset: "native",
      order: {
        requestId: USDC_SOL.order.requestId,
        loaded: [],
        opensAccounts: 0,
        intent: { wallet: TAKER, amountIn: "10000000", minOut: "172841987", outputNative: true },
      },
    });
  });

  it("does not deliver it to anyone else: that is the forward that follows the buy", async () => {
    const { d, q } = await quoted();
    await expect(d.buildSwap(q, TAKER, addr(5))).rejects.toBeInstanceOf(DirectUnsupportedError);
  });

  it("refuses an order for another wallet, one that is older than twenty seconds, or one that no longer matches its quote", async () => {
    const { d, q } = await quoted();
    await expect(d.buildSwap(q, addr(5), addr(5))).rejects.toThrow(/another wallet/);
    await expect(d.buildSwap({ ...q, amountIn: q.amountIn + 1n }, TAKER, TAKER)).rejects.toThrow(/does not match the quote/);
    await expect(d.buildSwap({ ...q, minOut: q.minOut - 1n }, TAKER, TAKER)).rejects.toThrow(/does not match the quote/);
    vi.setSystemTime(Date.now() + 21_000);
    await expect(d.buildSwap(q, TAKER, TAKER)).rejects.toThrow(/older than 20 seconds/);
    vi.setSystemTime(Date.now() + 10_000);
    await expect(d.buildSwap(q, TAKER, TAKER)).rejects.toThrow(/older than 30 seconds/);
  });

  it("checks the transaction again, and refuses one that changed after the quote", async () => {
    const { d, q } = await quoted();
    const changed = tampered(USDC_SOL, (m) => {
      const fill = m.instructions.find((i) => m.staticAccounts[i.programAddressIndex] === ORDER_PROGRAMS.orderEngine)!;
      new DataView(fill.data.buffer).setBigUint64(16, 1n, true);
    });
    await expect(d.buildSwap({ ...q, payload: { ...(q.payload as object), transaction: changed.transaction } }, TAKER, TAKER)).rejects.toThrow(
      /fails the safety check/,
    );
  });
});
