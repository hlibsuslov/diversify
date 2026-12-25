import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChainKey, TokenQuery } from "@diversify/shared";
import type { ChainRegistry } from "../../src/chains/registry.ts";
import { readMintControls } from "../../src/chains/solana/mint-controls.ts";
import type { MintControls, SwapQuote } from "../../src/chains/types.ts";
import { openDb } from "../../src/db/db.ts";
import { EventBus } from "../../src/db/events.ts";
import { Store } from "../../src/db/store.ts";
import { checkQuote } from "../../src/engine/buy-checks.ts";
import { asIssuerControl, isTrustedIssuer, riskFrom, TokenCatalog } from "../../src/tokens/catalog.ts";
import { BACKPACK_AUTHORITY, BACKPACK_COINGECKO_ID, backpackSeeds, fetchBackpackStocks } from "../../src/tokens/providers/backpack.ts";
import { listedContracts, type ListedContract } from "../../src/tokens/providers/coingecko.ts";
import { errorCollector, json, mockFetch } from "./mockFetch.ts";

/**
 * Backpack Securities' tokens on Solana (ADR 0027), against what CoinGecko and the chain answered on 2026-12-25: a mint is a stock
 * only when both say so, a pause halts it, and its multiplier is its count of shares.
 */

type Account = { owner: string; data: unknown };
const fixture = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/backpack", name), "utf8")) as Record<string, unknown>;
const COINS = fixture("coingecko-list-2026-12-25.json").coins as { id: string; symbol: string; name: string; platforms: Record<string, string> }[];
const MINTS = fixture("mints-2026-12-25.json").mints as Record<string, Account>;
const QUOTES = fixture("quotes-2026-12-25.json").tokens as Record<string, { mint: string; buys: { usd: number; outAmount: string }[] }>;

const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const STRANGER = "4HAAPwMQuawnhU2dDRQD9UXLKBEebd4riv5ATUZUcRTa";
const TSLA = "TSLAqBbv4CNCnzWFeB7LmydAyEiNMJtve7DYKLpdK4S";
const SNDK = QUOTES.SNDK!.mint;
const CYPH = QUOTES.CYPH!.mint;
const SPCX = QUOTES.SPCX!.mint;
/** Made-up mints: a look-alike and a token only Jupiter knows. */
const FAKE = "FakeTSLA11111111111111111111111111111111111";
const TAGGED = "JupTagged1111111111111111111111111111111111";
const FAST = { minIntervalMs: 0, retryDelayMs: 0, maxRetries: 0 };
/** CoinGecko's coin list has over 20,000 rows; a short one is taken for cut. */
const OTHERS = Array.from({ length: 10_000 }, (_, i) => ({ id: `coin-${i}`, symbol: "c", name: "c", platforms: {} }));

const controls = (accounts: Record<string, Account>, mints: readonly string[]): Map<string, MintControls> =>
  new Map(
    mints.flatMap((m): [string, MintControls][] => {
      const read = accounts[m] ? readMintControls(accounts[m].data, accounts[m].owner === TOKEN_2022) : null;
      return read ? [[m, read]] : [];
    }),
  );
/** TSLA's mint as the chain has it, with something changed. */
function mintLike(change: (info: Record<string, unknown>, ext: Map<string, Record<string, unknown>>) => void, owner = TOKEN_2022): Account {
  const data = structuredClone(MINTS[TSLA]!.data) as {
    parsed: { info: Record<string, unknown> & { extensions: { extension: string; state: Record<string, unknown> }[] } };
  };
  change(data.parsed.info, new Map(data.parsed.info.extensions.map((e) => [e.extension, e.state])));
  return { owner, data };
}
const listed = (symbol: string, address: string, id = `${symbol.toLowerCase()}-backpack-securities`): ListedContract => ({
  coingeckoId: id,
  symbol,
  name: `${symbol} (Backpack Securities)`,
  address,
});
const coin = (symbol: string, address: string, id = `${symbol}-backpack-securities`) => ({
  id,
  symbol,
  name: `${symbol} (Backpack Securities)`,
  platforms: { solana: address },
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("which mints are Backpack's", () => {
  it("CoinGecko's list of 2026-12-25 names 78 contracts, and not the exchange's own coins", () => {
    const contracts = listedContracts(COINS, "solana", BACKPACK_COINGECKO_ID);
    expect(contracts).toHaveLength(78);
    expect(contracts.map((c) => c.coingeckoId)).not.toContain("backpack");
    expect(contracts.find((c) => c.address === TSLA)).toEqual({
      coingeckoId: "tesla-backpack-securities",
      symbol: "tsla",
      name: "Tesla (Backpack Securities)",
      address: TSLA,
    });
  });

  it("the five mints read on chain that day are stocks: six decimals, the bare ticker, the mint's multiplier as shares", () => {
    const contracts = listedContracts(COINS, "solana", BACKPACK_COINGECKO_ID).filter((c) => MINTS[c.address]);
    const { seeds, refused } = backpackSeeds(contracts, controls(MINTS, Object.keys(MINTS)));
    expect(refused).toEqual([]);
    expect(seeds.map((s) => [s.symbol, s.stock.multiplier]).sort()).toEqual([
      ["CYPH", 0.10000000113426362],
      ["MU", 1.0003215694894014],
      ["SNDK", 8.000000688083366],
      ["SPCX", 1],
      ["TSLA", 1],
    ]);
    expect(seeds.find((s) => s.address === TSLA)).toEqual({
      chain: "solana",
      address: TSLA,
      symbol: "TSLA",
      name: "Tesla (Backpack Securities)",
      decimals: 6,
      logoUrl: null,
      source: "backpack",
      verified: true,
      tags: ["stock", "backpack"],
      stock: { provider: "backpack", ticker: "TSLA", isin: null, halted: false, multiplier: 1 },
    });
    for (const m of controls(MINTS, Object.keys(MINTS)).values())
      expect([m.freezeAuthority, m.permanentDelegate, m.pauseAuthority, m.paused]).toEqual([BACKPACK_AUTHORITY, BACKPACK_AUTHORITY, BACKPACK_AUTHORITY, false]);
  });

  it.each([
    ["another key may freeze it", mintLike((info) => (info.freezeAuthority = STRANGER)), /freeze authority/],
    ["nobody may freeze it", mintLike((info) => (info.freezeAuthority = null)), /freeze authority/],
    ["another key may move or burn it", mintLike((_, ext) => (ext.get("permanentDelegate")!.delegate = STRANGER)), /another key/],
    ["another key may pause it", mintLike((_, ext) => (ext.get("pausableConfig")!.authority = STRANGER)), /another key/],
    ["a classic mint that names the issuer's key", mintLike(() => undefined, CLASSIC), /freeze authority/],
    ["the mint calls itself something else", mintLike((_, ext) => (ext.get("tokenMetadata")!.symbol = "TSLAX")), /calls itself TSLAX/],
    ["no account at that address", undefined, /not a token mint/],
  ])("a look-alike CoinGecko lists under the same ticker is refused: %s", (_, account, why) => {
    const { seeds, refused } = backpackSeeds([listed("TSLA", FAKE)], controls(account ? { [FAKE]: account } : {}, [FAKE]));
    expect(seeds).toEqual([]);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatch(why);
  });

  it("the issuer's key alone lists nothing: a mint CoinGecko doesn't name under the issuer's id is never read", async () => {
    // Anyone can create a mint and name this key as its authority: FAKE is TSLA's mint byte for byte.
    const accounts = { ...MINTS, [FAKE]: MINTS[TSLA]! };
    mockFetch(() => json([...OTHERS, coin("tsla", TSLA), coin("tsla", FAKE, "tesla-by-backpack"), coin("tsla", FAKE, "backpack")]));
    const asked: string[] = [];
    const seeds = await fetchBackpackStocks({
      coingecko: FAST,
      readMints: async (mints) => {
        asked.push(...mints);
        return controls(accounts, mints);
      },
    });
    expect(asked).toEqual([TSLA]);
    expect(seeds.map((s) => s.address)).toEqual([TSLA]);
  });

  it("a ticker that is not a US one is refused", () => {
    const { seeds, refused } = backpackSeeds(
      [listed("00700", FAKE)],
      controls({ [FAKE]: mintLike((_, ext) => (ext.get("tokenMetadata")!.symbol = "00700")) }, [FAKE]),
    );
    expect([seeds, refused.length]).toEqual([[], 1]);
  });

  it("with CoinGecko down, cut, or the chain unreadable there is no list at all, and it says why", async () => {
    const readMints = async (mints: readonly string[]) => controls(MINTS, mints);
    for (const [answer, why] of [
      [() => json({}, 503), /503/],
      [() => json([coin("tsla", TSLA)]), /only 1 coins/],
    ] as const) {
      mockFetch(answer);
      const { errors, onError } = errorCollector();
      expect(await fetchBackpackStocks({ coingecko: FAST, readMints, onError })).toEqual([]);
      expect(errors.join()).toMatch(why);
    }
    mockFetch(() => json([...OTHERS, coin("tsla", TSLA)]));
    const { errors, onError } = errorCollector();
    const down = async () => Promise.reject(new Error("rpc down"));
    expect(await fetchBackpackStocks({ coingecko: FAST, readMints: down, onError })).toEqual([]);
    expect(errors.join()).toMatch(/could not be read on Solana: rpc down/);
  });
});

describe("in the catalog", () => {
  let store: Store;
  let catalog: TokenCatalog;
  let accounts: Record<string, Account>;
  let coins: unknown[] | null;
  let rpcDown: boolean;
  /** The share's price by the xStocks API, by its symbol there; missing: it has none. */
  let sharePrice: Record<string, number>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T15:00:00Z")); // a Wednesday, 10:00 in New York
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    store = new Store(openDb(":memory:"));
    accounts = { ...MINTS };
    coins = COINS.filter((c) => MINTS[c.platforms.solana ?? ""]);
    rpcDown = false;
    sharePrice = {};
    const read = async (mints: readonly string[]) => {
      if (rpcDown) throw new Error("rpc down");
      return controls(accounts, mints);
    };
    const driver = {
      getMintControls: read,
      getDecimals: async (a: readonly string[]) => new Map([...(await read(a))].map(([m, c]) => [m, c.decimals])),
      getUiMultiplier: async (a: string) => (await read([a])).get(a)?.multiplier ?? null,
    };
    const chains = { enabled: (c: ChainKey) => c === "solana", get: () => driver } as unknown as ChainRegistry;
    catalog = new TokenCatalog(store, chains, new EventBus(store), { coingecko: FAST });
    mockFetch((url) => {
      if (url.includes("/coins/list")) return coins ? json([...OTHERS, ...coins]) : json({}, 503);
      const symbol = /assets\/([^/]+)\/price-data/.exec(url)?.[1];
      return symbol && sharePrice[symbol] !== undefined ? json({ quote: sharePrice[symbol] }) : json({}, 404);
    });
  });

  const sync = () => catalog.syncStocks(["backpack"]);
  const at = (mint: string) => store.getToken("solana", mint);
  const warnings = () =>
    (store.db.prepare("SELECT message FROM events WHERE level = 'warn' AND type LIKE 'tokens.%'").all() as { message: string }[]).map((r) => r.message);
  /** Changes one extension of a mint as the chain has it. */
  const edit = (mint: string, extension: string, patch: Record<string, unknown>) => {
    const data = structuredClone(accounts[mint]!.data) as { parsed: { info: { extensions: { extension: string; state: Record<string, unknown> }[] } } };
    Object.assign(data.parsed.info.extensions.find((e) => e.extension === extension)!.state, patch);
    accounts[mint] = { owner: TOKEN_2022, data };
  };
  const setPaused = (mint: string, paused: boolean) => edit(mint, "pausableConfig", { paused });
  const setMultiplier = (mint: string, current: number, next = current, atSeconds = 0) =>
    edit(mint, "scaledUiAmountConfig", { multiplier: String(current), newMultiplier: String(next), newMultiplierEffectiveTimestamp: atSeconds });
  const quote = (mint: string, expectedOut: bigint): SwapQuote => ({
    dex: "jupiter",
    assetIn: "usdc",
    assetOut: mint,
    amountIn: 10_000_000n,
    expectedOut,
    minOut: expectedOut,
    priceImpactBps: 20,
    route: "USDC → stock",
    liquidityUsd: 2_000_000,
    gasEstimate: null,
    payload: null,
    quotedAt: Date.now(),
  });
  const prices = { limitValueUsd: async () => null, lastValueUsd: async () => null, inConflict: () => false } as never;
  /** The executor's checks of a $10 buy, as it runs them between the quote and the signature. */
  const check = (mint: string, out: bigint, maxPremiumPct: number | null = 2) =>
    checkQuote(
      { prices, catalog },
      { chain: "solana", quote: quote(mint, out), usdIn: 10, token: at(mint)!, strategy: null, maxImpactBps: 300, minLiquidityUsd: null, maxPremiumPct },
    );

  it("the five become stocks of an issuer that is listed and not trusted", async () => {
    expect(await sync()).toBe(5);
    expect(at(TSLA)).toMatchObject({
      symbol: "TSLA",
      assetClass: "stock",
      decimals: 6,
      verified: true,
      sources: ["backpack"],
      stock: { provider: "backpack", ticker: "TSLA", halted: false, multiplier: 1 },
    });
    expect(isTrustedIssuer(at(TSLA)!)).toBe(false);
    expect(catalog.sources().find((s) => s.id === "backpack")).toMatchObject({ label: "Backpack", state: "healthy", consecutiveFailures: 0 });
    // Its controls keep their full weight: a freeze and a permanent delegate are dangers, as for any issuer nobody vouched for.
    const flags = [
      { code: "freeze_authority", severity: "danger" as const, message: "" },
      { code: "permanent_delegate", severity: "danger" as const, message: "" },
      { code: "pausable", severity: "warn" as const, message: "" },
    ];
    expect(riskFrom(flags).level).toBe("high");
    expect(riskFrom(flags.map(asIssuerControl)).level).toBe("low"); // what a trusted issuer's token reads as
  });

  it("is outside the trusted universe even when CoinGecko ranks it (SpaceX was 802nd on 2026-12-25)", async () => {
    await sync();
    store.setTokenRanks([{ chain: "solana", address: SPCX, rank: 802, coingeckoId: "spacex-backpack-securities" }]);
    const symbols = (q: object) => store.queryTokens(TokenQuery.parse({ chain: "solana", ...q })).items.map((t) => t.symbol);
    expect(symbols({ trusted: true })).toEqual([]);
    expect(symbols({ untrusted: true }).sort()).toEqual(["CYPH", "MU", "SNDK", "SPCX", "TSLA"]);
    expect(symbols({ issuer: "backpack" })).toHaveLength(5);
  });

  it("Jupiter's tag lists nothing: a verified mint tagged backpack, under the issuer's key, stays what it was", async () => {
    accounts[TAGGED] = mintLike((_, ext) => (ext.get("tokenMetadata")!.symbol = "NFLX"));
    store.upsertTokenSeed({
      chain: "solana",
      address: TAGGED,
      symbol: "NFLX",
      name: "Netflix - Backpack Securities",
      decimals: 6,
      logoUrl: null,
      source: "jupiter",
      verified: true,
      tags: ["verified", "backpack"],
    });
    const before = at(TAGGED);
    await sync();
    expect(at(TAGGED)).toEqual(before);
    expect(at(TAGGED)?.stock).toBeNull();
  });

  it("a look-alike with a listed ticker is refused and told once; a token known as another issuer's is not taken over", async () => {
    accounts[FAKE] = mintLike((info) => (info.freezeAuthority = STRANGER));
    // TSLAx is xStocks' token: a list that names its address as Backpack's changes nothing about it.
    const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
    accounts[TSLAX] = mintLike((_, ext) => (ext.get("tokenMetadata")!.symbol = "AMZN"));
    store.upsertTokenSeed({
      chain: "solana",
      address: TSLAX,
      symbol: "TSLAx",
      name: "Tesla xStock",
      decimals: 8,
      logoUrl: null,
      source: "xstocks",
      verified: true,
      tags: [],
    });
    store.setTokenStock("solana", TSLAX, {
      provider: "xstocks",
      ticker: "TSLA",
      isin: null,
      halted: false,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
    const xstock = at(TSLAX);
    coins = [...coins!, coin("nvda", FAKE, "nvidia-backpack-securities"), coin("amzn", TSLAX, "amazon-backpack-securities")];
    await sync();
    await sync();
    expect(at(FAKE)).toBeNull();
    expect(at(TSLAX)).toEqual(xstock);
    expect(store.stockTokens().filter((t) => t.stock!.provider === "backpack")).toHaveLength(5);
    expect(warnings().filter((w) => /NVDA at FakeTSLA.*freeze authority/.test(w))).toHaveLength(1);
    expect(warnings().join()).toMatch(/AMZN at XsDoV.*already TSLAx of xstocks/);
  });

  it("losing CoinGecko or the chain deletes nothing that is known and lists nothing new", async () => {
    await sync();
    const known = store.stockTokens();
    const NEW = "NewMint111111111111111111111111111111111111";
    accounts[NEW] = mintLike((_, ext) => (ext.get("tokenMetadata")!.symbol = "DKNG"));
    for (const outage of [() => (coins = null), () => (rpcDown = true)]) {
      const listedNow = coins;
      outage();
      for (let i = 0; i < 3; i++) {
        vi.setSystemTime(Date.now() + 25 * 3_600_000);
        expect(await sync()).toBe(0);
      }
      expect(store.stockTokens()).toEqual(known);
      expect(at(NEW)).toBeNull();
      expect(catalog.sources().find((s) => s.id === "backpack")?.consecutiveFailures).toBeGreaterThan(0);
      coins = [...listedNow!, coin("dkng", NEW, "draftkings-backpack-securities")];
      rpcDown = false;
    }
    // A CoinGecko answer that lost most of them is a cut list, not a delisting.
    coins = coins!.slice(0, 1);
    await sync();
    expect(store.stockTokens().filter((t) => t.stock!.unlistedSince)).toEqual([]);
    expect(catalog.sources().find((s) => s.id === "backpack")?.lastError).toMatch(/only 1 of 5 known tokens/);
    // Both back: the new one is listed.
    coins = [...COINS.filter((c) => MINTS[c.platforms.solana ?? ""]), coin("dkng", NEW, "draftkings-backpack-securities")];
    expect(await sync()).toBe(1);
    expect(at(NEW)?.stock).toMatchObject({ provider: "backpack", ticker: "DKNG" });
  });

  it("a paused mint is halted at the sync, and trading again when the pause is lifted", async () => {
    setPaused(SNDK, true);
    await sync();
    expect([at(SNDK)?.stock?.halted, at(TSLA)?.stock?.halted]).toEqual([true, false]);
    setPaused(SNDK, false);
    await sync();
    expect(at(SNDK)?.stock?.halted).toBe(false);
  });

  it("a pause after the sync holds the buy back before it is signed, and is stored; an unreadable mint leaves what is known", async () => {
    await sync();
    sharePrice = { TSLAx: 392 };
    expect(await check(TSLA, 25_502n)).toMatchObject({ ok: true });
    setPaused(TSLA, true);
    expect(await check(TSLA, 25_502n)).toMatchObject({ ok: false, code: "halted", check: "issuer_halt" });
    expect(await check(TSLA, 25_502n, null)).toMatchObject({ ok: false, code: "halted" }); // a manual buy, without a premium limit, too
    expect(at(TSLA)?.stock?.halted).toBe(true);
    expect(warnings().join()).toMatch(/TSLA on Solana: its issuer paused transfers/);
    rpcDown = true;
    expect(await catalog.issuerHalt(at(TSLA)!)).toBe(true);
    rpcDown = false;
    setPaused(TSLA, false);
    expect(await catalog.issuerHalt(at(TSLA)!)).toBe(false);
    expect(at(TSLA)?.stock?.halted).toBe(false);
  });

  it("SNDK is eight shares and CYPH a tenth of one: the quotes of 2026-12-25 are at the share price, not 8 times over or 10 times under", async () => {
    await sync();
    // $10 bought 0.014272 SNDK and 7.426841 CYPH (Jupiter, 2026-12-25); CoinGecko had SNDK at $87.36 a share that hour.
    sharePrice = { SNDKx: 87.36, CYPHx: 13.46 };
    const sndk = BigInt(QUOTES.SNDK!.buys[0]!.outAmount);
    const cyph = BigInt(QUOTES.CYPH!.buys[0]!.outAmount);
    expect((await catalog.stockReference("solana", SNDK))?.unitsPerToken).toBe(8.000000688083366);
    expect((await catalog.stockReference("solana", CYPH))?.unitsPerToken).toBe(0.10000000113426362);
    const bought = await check(SNDK, sndk);
    expect(bought).toMatchObject({ ok: true, reference: { priceUsd: 87.36, unitsPerToken: 8.000000688083366 } });
    expect(Math.abs((bought as { reference: { premiumPct: number } }).reference.premiumPct)).toBeLessThan(0.5);
    expect(await check(CYPH, cyph)).toMatchObject({ ok: true, reference: { unitsPerToken: 0.10000000113426362 } });
    // What the panel shows the units and the premium by.
    expect([at(SNDK)?.stock?.multiplier, at(CYPH)?.stock?.multiplier]).toEqual([8.000000688083366, 0.10000000113426362]);
    // An overpriced CYPH is not let through as a tenth of a share would be if it counted as one: 20% over is refused.
    expect(await check(CYPH, (cyph * 100n) / 120n)).toMatchObject({ ok: false, code: "premium" });
  });

  it("a multiplier that changes between the quote and the signature stops the buy: the count of shares is unsure", async () => {
    await sync();
    sharePrice = { SNDKx: 87.36 };
    const out = BigInt(QUOTES.SNDK!.buys[0]!.outAmount);
    expect(await check(SNDK, out)).toMatchObject({ ok: true });
    // Quoted at eight shares a token; a 2:1 split applies before the buy is signed.
    setMultiplier(SNDK, 16, 16, Math.floor(Date.now() / 1000));
    expect(await check(SNDK, out)).toMatchObject({ ok: false, code: "corporate_action", check: "corporate_action" });
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    sharePrice = { SNDKx: 43.68 };
    expect(await check(SNDK, out)).toMatchObject({ ok: true, reference: { unitsPerToken: 16 } });
    // One the mint announces waits from two hours before it applies.
    setMultiplier(SNDK, 16, 16.1, Math.floor(Date.now() / 1000) + 3_600);
    expect(await check(SNDK, out)).toMatchObject({ ok: false, code: "corporate_action" });
  });

  it("an unreadable multiplier counts as one share, never as the eight known: the buy reads overpriced and waits", async () => {
    await sync();
    sharePrice = { SNDKx: 87.36 };
    const out = BigInt(QUOTES.SNDK!.buys[0]!.outAmount);
    expect(await check(SNDK, out)).toMatchObject({ ok: true });
    const driver = (catalog as unknown as { chains: ChainRegistry }).chains.get("solana") as { getUiMultiplier: unknown };
    driver.getUiMultiplier = async () => Promise.reject(new Error("rpc down"));
    expect(await check(SNDK, out)).toMatchObject({ ok: false, code: "premium" });
  });

  it("no share price from any source is no way around the premium check", async () => {
    await sync();
    sharePrice = {}; // xStocks has no CYPHx, and Pyth has no key here
    expect(await check(CYPH, 7_426_841n)).toMatchObject({ ok: false, code: "no_reference_price", check: "reference_price" });
    expect(
      catalog.references
        .status()
        .filter((s) => s.configured)
        .map((s) => s.id),
    ).toEqual(["xstocks"]);
  });
});
