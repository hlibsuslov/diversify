import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress } from "viem";
import { z } from "zod";
import { CHAINS, NATIVE, type ChainKey, type Token } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { generatedIconSvg } from "./icon-svg.ts";
import { safeFetchImage, sniffImageType, type FetchedImage, type ImageType } from "./safe-fetch.ts";

/**
 * Token icons, resolved and cached by the server so the browser never talks to a third-party host.
 *
 * For one token the logo sources are tried best first, and the first one that downloads wins:
 *   1. the issuer's own metadata (xStocks' API, Ondo's token list),
 *   2. curated token lists (Jupiter's verified list, Uniswap, PancakeSwap),
 *   3. CoinGecko's image for a coin it ranks, and the Trust Wallet assets repository,
 *   then the same asset on another chain (known by CoinGecko id, or issuer + underlying stock),
 *   then, for a stock, the logo another issuer published for its own token of the same share, and last the SVG the server draws.
 * A logo is never looked up by symbol or name: any token can be called USDC or TSLA. Sources outside that list (a project's own
 * claim on DexScreener, a token read from the chain) are not served at all.
 * Downloads go through safeFetchImage, which accepts nothing but raster images.
 */

/** A downloaded logo stays this long before it is fetched again (the old one keeps being served meanwhile). */
const FRESH_MS = 7 * 24 * 3600_000;
/** After finding nothing, or failing to refresh, a token is left alone for this long. */
const MISS_MS = 24 * 3600_000;
/** Downloads in flight at once, so a screen full of new icons does not open a burst of connections. */
const MAX_PARALLEL = 4;
/** Downloads that may wait for a slot; past that a request is answered with the drawn icon and nothing is written (busy, not a miss). */
const MAX_WAITING = 64;

class SlotsBusy extends Error {}

/** Smaller is more trusted. A source that is not listed here is never used for an icon. */
const SOURCE_TIER: Readonly<Record<string, number>> = {
  xstocks: 0,
  ondo: 0,
  bstocks: 0,
  backpack: 0,
  jupiter: 1,
  uniswap: 1,
  pancakeswap: 1,
  coingecko: 2,
  trustwallet: 2,
};

const TRUSTWALLET_BASE = "https://raw.githubusercontent.com/trustwallet/assets/master/blockchains";
/** A coin has no contract: its logo is the wrapped token's, then the chain's own mark. */
const WRAPPED_COIN: Partial<Record<ChainKey, string>> = {
  ethereum: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  bsc: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  solana: "So11111111111111111111111111111111111111112",
};
/** The simulator's tokens stand in for real assets and borrow their logos. Keyed by the simulator's own addresses, not by symbol. */
const SIMULATOR_STAND_IN: Readonly<Record<string, { chain: ChainKey; address: string }>> = {
  "0x00000000000000000000000000000000000000a1": { chain: "ethereum", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" }, // USDC
  "0x00000000000000000000000000000000000000b2": { chain: "ethereum", address: "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599" }, // WBTC
  "0x00000000000000000000000000000000000000c3": { chain: "ethereum", address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2" }, // WETH
  "0x00000000000000000000000000000000000000d4": { chain: "bsc", address: "0xba2ae424d960c26247dd6c32edc70b295c744c43" }, // DOGE
};
/** The same asset on other chains is looked at for this many deployments at most. */
const MAX_TWINS = 4;
/**
 * Issuers whose logos a stock of another issuer may borrow, by source name: the company's mark, without the issuer's name on it.
 * Looked at on 2026-12-29: Ondo's are plain, xStocks' carry a faint X, so Ondo's go first (`ranked` orders a tier by source name).
 */
const LENDING_ISSUERS: ReadonlySet<string> = new Set(["ondo", "xstocks"]);
/** Sources tried in one round, so a token whose logos all fail does not keep a request waiting for a dozen timeouts. */
const MAX_ATTEMPTS = 6;

export type IconType = ImageType | "image/svg+xml";

export interface Icon {
  type: IconType;
  body: Buffer;
  /** True for the SVG the server drew itself because no source had a logo. */
  generated: boolean;
}

interface Candidate {
  tier: number;
  source: string;
  url: string;
}

/** Written next to a cached image. A cache from before refreshAfter existed has none: its file's age decides. */
const CacheMeta = z.object({ url: z.string(), source: z.string(), refreshAfter: z.number() }).partial();

export interface IconServiceOptions {
  /** Told when the cache directory cannot be written; the icon is still served. */
  onError?: (message: string) => void;
}

export class IconService {
  private dir: string;
  private store: Store;
  private onError: (message: string) => void;
  private inflight = new Map<string, Promise<FetchedImage | null>>();
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(dataDir: string, store: Store, opts: IconServiceOptions = {}) {
    this.dir = join(dataDir, "icons");
    this.store = store;
    this.onError = opts.onError ?? (() => undefined);
  }

  /**
   * The icon for a token or a chain's coin; null when the token is not in the catalog (nothing is fetched or written for it).
   * Served from the cache when there is an entry, even an old one: an entry past its time is refreshed in the background.
   * Never null for a known token: the last resort is the drawn SVG.
   */
  async get(chain: ChainKey, asset: string): Promise<Icon | null> {
    const ticker = this.tickerOf(chain, asset);
    if (ticker === null) return null;
    const drawn = (): Icon => ({ type: "image/svg+xml", body: generatedIconSvg(ticker), generated: true });
    const key = `${chain}_${asset.replace(/[^A-Za-z0-9]/g, "")}`;

    const cached = this.readCache(key);
    if (cached) {
      if (cached.refreshDue) void this.download(chain, asset, key, true);
      return { ...cached.image, generated: false };
    }
    if (this.missIsFresh(key)) return drawn();
    const image = await this.download(chain, asset, key, false);
    return image ? { ...image, generated: false } : drawn();
  }

  /** What the drawn fallback spells: the chain's coin symbol, a stock's underlying ticker, else the token's symbol. */
  private tickerOf(chain: ChainKey, asset: string): string | null {
    if (asset === NATIVE) return CHAINS[chain].nativeSymbol;
    const token = this.store.getToken(chain, asset);
    return token ? (token.stock?.ticker ?? token.symbol) : null;
  }

  /** One download per icon at a time: a request that arrives while one is running shares its outcome. */
  private download(chain: ChainKey, asset: string, key: string, refreshing: boolean): Promise<FetchedImage | null> {
    let p = this.inflight.get(key);
    if (!p) {
      p = this.fetchAndCache(chain, asset, key, refreshing)
        .catch((err: unknown) => {
          this.onError(`Icon for ${chain} ${asset} not cached: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        })
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private async fetchAndCache(chain: ChainKey, asset: string, key: string, refreshing: boolean): Promise<FetchedImage | null> {
    for (const candidate of this.candidates(chain, asset).slice(0, MAX_ATTEMPTS)) {
      let image: FetchedImage | null;
      try {
        image = await this.slot(() => safeFetchImage(candidate.url));
      } catch (err) {
        // Too many downloads waiting: answer with the drawn icon now and remember nothing, so a later request tries again.
        if (err instanceof SlotsBusy) return null;
        image = null;
      }
      if (!image) continue;
      this.writeCache(key, image, candidate);
      return image;
    }
    // Nothing downloaded. A refresh that fails keeps the old image and tries again tomorrow; a first look is remembered as a miss.
    if (refreshing) this.touchCache(key);
    else this.writeMiss(key);
    return null;
  }

  /** Every source worth trying for this token, most trusted first. */
  private candidates(chain: ChainKey, asset: string): Candidate[] {
    if (asset === NATIVE) {
      const home = CHAINS[chain].mainnet ?? chain;
      const wrapped = WRAPPED_COIN[home];
      const mark = CHAINS[home].slugs?.trustwallet;
      return ranked([...(wrapped ? this.listed(home, wrapped) : []), ...(mark ? [trustWallet(`${mark}/info/logo.png`)] : [])]);
    }
    const own = [...this.listed(chain, asset), ...this.trustWalletFor(chain, asset)];
    const token = this.store.getToken(chain, asset);
    const twins: { chain: ChainKey; address: string }[] = token ? this.store.sameAssetElsewhere(token) : [];
    const standIn = chain === "mock" ? SIMULATOR_STAND_IN[asset] : undefined;
    if (standIn) twins.push(standIn);
    const elsewhere = twins.slice(0, MAX_TWINS).flatMap((t) => this.listed(t.chain, t.address));
    // The same URL can come from two sources; it is downloaded once, at the position where it first appears.
    return [...new Map([...ranked(own), ...ranked(elsewhere), ...ranked(token ? this.lent(token) : [])].map((c) => [c.url, c] as const)).values()];
  }

  /** The logos sources have given for a token, minus the sources that are not trusted for it. */
  private listed(chain: ChainKey, address: string): Candidate[] {
    return this.store.tokenLogos(chain, address).flatMap(({ source, url }) => {
      const tier = SOURCE_TIER[source];
      return tier === undefined ? [] : [{ tier, source, url }];
    });
  }

  /**
   * For a stock, the logos other issuers published for their own tokens of the same share. sameShare compares ISINs where both are known, else
   * the share's ticker as the issuers' lists give it (bStocks, Ondo and Backpack have no ISIN), with foreign xStocks tickers told apart.
   */
  private lent(token: Token): Candidate[] {
    return this.store.sameShare(token).flatMap((t) => {
      const issuer = t.stock?.provider;
      if (!issuer || issuer === token.stock?.provider || !LENDING_ISSUERS.has(issuer)) return [];
      return this.listed(t.chain, t.address).filter((c) => c.source === issuer);
    });
  }

  private trustWalletFor(chain: ChainKey, address: string): Candidate[] {
    const dir = CHAINS[chain].slugs?.trustwallet;
    if (!dir) return [];
    const id = CHAINS[chain].kind === "evm" ? checksum(address) : address;
    return id ? [trustWallet(`${dir}/assets/${id}/logo.png`)] : [];
  }

  // ---------------- the cache: <data dir>/icons/<chain>_<asset>.bin, .bin.json and .miss ----------------

  /** The cached image, read back from its own bytes: what the file shows decides the type, not what was once written beside it. */
  private readCache(key: string): { image: FetchedImage; refreshDue: boolean } | null {
    const file = join(this.dir, `${key}.bin`);
    try {
      const body = readFileSync(file);
      const type = sniffImageType(body);
      if (!type) return null; // not an image we serve: an SVG cached by a version that accepted them, or a damaged file
      let refreshAfter: number | undefined;
      try {
        refreshAfter = CacheMeta.parse(JSON.parse(readFileSync(`${file}.json`, "utf8"))).refreshAfter;
      } catch {
        return null; // no readable metadata: the write that made the image never finished
      }
      refreshAfter ??= statSync(`${file}.json`).mtimeMs + FRESH_MS;
      return { image: { type, body }, refreshDue: Date.now() >= refreshAfter };
    } catch {
      return null;
    }
  }

  private writeCache(key: string, image: FetchedImage, from: Candidate): void {
    const file = join(this.dir, `${key}.bin`);
    this.tryWrite(() => {
      mkdirSync(this.dir, { recursive: true });
      writeAtomic(file, image.body);
      writeAtomic(`${file}.json`, JSON.stringify({ url: from.url, source: from.source, refreshAfter: Date.now() + FRESH_MS }));
      rmSync(join(this.dir, `${key}.miss`), { force: true });
    });
  }

  /** A refresh found nothing new: ask again after the miss period, not at every request. */
  private touchCache(key: string): void {
    const meta = join(this.dir, `${key}.bin.json`);
    this.tryWrite(() => {
      const known = CacheMeta.safeParse(JSON.parse(readFileSync(meta, "utf8")));
      writeAtomic(meta, JSON.stringify({ ...(known.success ? known.data : {}), refreshAfter: Date.now() + MISS_MS }));
    });
  }

  private writeMiss(key: string): void {
    this.tryWrite(() => {
      mkdirSync(this.dir, { recursive: true });
      writeAtomic(join(this.dir, `${key}.miss`), String(Date.now() + MISS_MS));
    });
  }

  private missIsFresh(key: string): boolean {
    try {
      return Number(readFileSync(join(this.dir, `${key}.miss`), "utf8")) > Date.now();
    } catch {
      return false;
    }
  }

  /** The cache is an optimisation: when it cannot be written (full disk, read-only mount) the icon is still served, and the owner is told. */
  private tryWrite(write: () => void): void {
    try {
      write();
    } catch (err) {
      this.onError(`Icon cache not written: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Runs `fn` once one of the download slots is free. A finished download hands its slot straight to the next one waiting. */
  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active < MAX_PARALLEL) this.active++;
    else if (this.waiting.length >= MAX_WAITING) throw new SlotsBusy("Too many icon downloads waiting");
    else await new Promise<void>((ready) => this.waiting.push(ready));
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
}

const trustWallet = (path: string): Candidate => ({ tier: SOURCE_TIER.trustwallet ?? 2, source: "trustwallet", url: `${TRUSTWALLET_BASE}/${path}` });

/** Best tier first; within a tier by source name, so the order never depends on which list was synced first. */
function ranked(candidates: Candidate[]): Candidate[] {
  return [...candidates].sort((a, b) => a.tier - b.tier || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

function checksum(address: string): string | null {
  try {
    return getAddress(address);
  } catch {
    return null;
  }
}

/** A reader never sees half a file: the new bytes appear under the name in one step. */
function writeAtomic(path: string, data: string | Buffer): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, data);
  renameSync(temp, path);
}
