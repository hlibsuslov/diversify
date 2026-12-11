import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { join } from "node:path";
import { getAddress } from "viem";
import { CHAINS, NATIVE, type ChainKey } from "@diversify/shared";
import pkg from "../../package.json" with { type: "json" };
import type { Store } from "../db/store.ts";

/**
 * Token logos, fetched by the server and cached on disk so the browser never talks to third-party
 * hosts. Logo URLs come from third-party token lists, so every fetch is hardened against SSRF:
 * https only, every resolved IP must be public (checked inside the socket's DNS lookup, which also
 * defeats DNS rebinding), ≤ 2 redirects, ≤ 512 KB, ≤ 10 s in all, image content types only.
 */
const MAX_BYTES = 512 * 1024;
/** Socket idle timeout. */
const TIMEOUT_MS = 6000;
/**
 * One deadline for the whole download: DNS, connect, every redirect hop and the body. The idle timeout alone lets a host
 * that sends a byte every few seconds hold a download, and every request waiting for that icon, open for days.
 */
const DEADLINE_MS = 10_000;
const MISS_TTL_MS = 24 * 3600_000;
const TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"]);

const TRUSTWALLET: Partial<Record<ChainKey, string>> = { ethereum: "ethereum", bsc: "smartchain", solana: "solana" };
const WRAPPED_NATIVE: Partial<Record<ChainKey, string>> = {
  ethereum: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  bsc: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  solana: "So11111111111111111111111111111111111111112",
  sepolia: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  "bsc-testnet": "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  "solana-devnet": "So11111111111111111111111111111111111111112",
};

/** Chain ids for the 1inch token image CDN, and slugs for DexScreener's. */
const ONEINCH_CHAIN_ID: Partial<Record<ChainKey, number>> = { ethereum: 1, bsc: 56 };
const DEXSCREENER_SLUG: Partial<Record<ChainKey, string>> = { ethereum: "ethereum", bsc: "bsc", solana: "solana" };
/** Simulator tokens borrow the logo of the real asset they stand in for. */
const MOCK_TWIN: Record<string, string> = { MUSD: "USDC", MBTC: "WBTC", METH: "WETH", MDOGE: "DOGE" };

export interface Icon {
  type: string;
  body: Buffer;
}

export class IconService {
  private dir: string;
  private store: Store;
  private inflight = new Map<string, Promise<Icon | null>>();

  constructor(dataDir: string, store: Store) {
    this.dir = join(dataDir, "icons");
    this.store = store;
  }

  get(chain: ChainKey, asset: string): Promise<Icon | null> {
    const key = `${chain}_${asset.replace(/[^A-Za-z0-9]/g, "")}`;
    let p = this.inflight.get(key);
    if (!p) {
      p = this.load(chain, asset, key).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  private async load(chain: ChainKey, asset: string, key: string): Promise<Icon | null> {
    const file = join(this.dir, `${key}.bin`);
    const miss = join(this.dir, `${key}.miss`);
    try {
      const meta = JSON.parse(readFileSync(`${file}.json`, "utf8")) as { type: string };
      return { type: meta.type, body: readFileSync(file) };
    } catch {
      /* not cached */
    }
    try {
      if (Date.now() - statSync(miss).mtimeMs < MISS_TTL_MS) return null;
    } catch {
      /* no miss marker */
    }
    for (const url of this.candidates(chain, asset)) {
      const icon = await safeFetchImage(url).catch(() => null);
      if (icon) {
        mkdirSync(this.dir, { recursive: true });
        writeFileSync(file, icon.body);
        writeFileSync(`${file}.json`, JSON.stringify({ type: icon.type, url }));
        return icon;
      }
    }
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(miss, "");
    return null;
  }

  private candidates(chain: ChainKey, asset: string): string[] {
    const urls: string[] = [];
    const tw = TRUSTWALLET[chain];
    if (asset === NATIVE) {
      const wrapped = WRAPPED_NATIVE[chain];
      const logo = wrapped ? this.store.getToken(chain, wrapped)?.logoUrl : null;
      if (logo) urls.push(logo);
      if (tw) urls.push(`https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${tw}/info/logo.png`);
      return urls;
    }
    const token = this.store.getToken(chain, asset);
    if (token?.logoUrl) urls.push(token.logoUrl);
    const evm = CHAINS[chain].kind === "evm";
    if (tw) {
      const id = evm ? checksum(asset) : asset;
      if (id) urls.push(`https://raw.githubusercontent.com/trustwallet/assets/master/blockchains/${tw}/assets/${id}/logo.png`);
    }
    const oneinch = ONEINCH_CHAIN_ID[chain];
    if (oneinch && evm) urls.push(`https://tokens-data.1inch.io/images/${oneinch}/${asset.toLowerCase()}.png`);
    const ds = DEXSCREENER_SLUG[chain];
    if (ds) urls.push(`https://dd.dexscreener.com/ds-data/tokens/${ds}/${evm ? asset.toLowerCase() : asset}.png`);
    // Last resort: the same asset on another chain (bridged tokens, tokenized stocks, simulator stand-ins).
    if (token) urls.push(...this.twinLogos(chain, token.symbol));
    return [...new Set(urls)];
  }

  private twinLogos(chain: ChainKey, symbol: string): string[] {
    const wanted = chain === "mock" ? (MOCK_TWIN[symbol.toUpperCase()] ?? symbol) : symbol;
    return this.store
      .queryTokens({ q: wanted, sort: "liquidity", limit: 20, offset: 0 })
      .items.filter((t) => t.chain !== chain && t.verified && t.logoUrl && t.symbol.toUpperCase() === wanted.toUpperCase())
      .slice(0, 2)
      .map((t) => t.logoUrl as string);
  }
}

function checksum(address: string): string | null {
  try {
    return getAddress(address);
  } catch {
    return null;
  }
}

const NON_PUBLIC = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  NON_PUBLIC.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 96], // unspecified, loopback and the deprecated IPv4-compatible form
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32], // discard-only, IETF protocol assignments (incl. Teredo), documentation
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8], // unique-local, link-local, site-local, multicast
] as const)
  NON_PUBLIC.addSubnet(net, prefix, "ipv6");

/** The eight 16-bit groups of an IPv6 address (a trailing dotted quad is folded in), or null when it doesn't parse. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip;
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const [a, b, c, d] = tail[2]!.split(".").map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((n) => n > 255)) return null;
    text = `${tail[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  const groups = [...head, ...Array<string>(Math.max(fill, 0)).fill("0"), ...rest];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/** The IPv4 address an IPv6 one merely carries (IPv4-mapped, SIIT, NAT64 well-known prefix, 6to4), if any. */
function embeddedIpv4(g: number[]): string | null {
  const quad = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 5) && g[5] === 0xffff) return quad(g[6]!, g[7]!); // ::ffff:a.b.c.d, also written ::ffff:7f00:1
  if (zeros(0, 4) && g[4] === 0xffff && g[5] === 0) return quad(g[6]!, g[7]!); // ::ffff:0:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return quad(g[6]!, g[7]!); // 64:ff9b::a.b.c.d
  if (g[0] === 0x2002) return quad(g[1]!, g[2]!); // 2002:ab:cd::/48 relays to a.b.c.d
  return null;
}

/**
 * True for loopback, private, link-local, CGNAT, multicast and other non-public ranges. IPv6 forms that
 * just wrap an IPv4 address are judged by the IPv4 inside; anything that isn't an IP literal counts as non-public.
 */
export function isPrivateIp(ip: string): boolean {
  const addr = ip
    .replace(/^\[|\]$/g, "")
    .split("%")[0]!
    .toLowerCase();
  const family = isIP(addr);
  if (family === 4) return NON_PUBLIC.check(addr, "ipv4");
  if (family !== 6) return true;
  const groups = ipv6Groups(addr);
  if (!groups) return true;
  const inner = embeddedIpv4(groups);
  return inner !== null ? isPrivateIp(inner) : NON_PUBLIC.check(addr, "ipv6");
}

/** DNS lookup that refuses non-public addresses; used by the socket itself, so no TOCTOU gap. */
function publicLookup(
  hostname: string,
  options: object,
  cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, "");
    const list = addresses as LookupAddress[];
    if (!list.length || list.some((a) => isPrivateIp(a.address)))
      return cb(Object.assign(new Error(`Refusing non-public address for ${hostname}`), { code: "EBLOCKED" }), "");
    if ((options as { all?: boolean }).all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}

/** `deadline` is shared by every hop; when it fires, the request in flight is aborted and its socket destroyed. */
export async function safeFetchImage(url: string, deadline = AbortSignal.timeout(DEADLINE_MS), redirects = 2): Promise<Icon | null> {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.username || u.password) return null;
  // URL keeps the brackets of an IPv6 literal ("[::1]"), and Node connects to a literal without ever calling the DNS guard.
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) !== 0 && isPrivateIp(host)) return null;
  return new Promise((resolve, reject) => {
    const req = request(
      u,
      {
        method: "GET",
        lookup: publicLookup as never,
        timeout: TIMEOUT_MS,
        signal: deadline,
        headers: { accept: "image/*", "user-agent": `diversify-icons/${pkg.version}` },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
          res.resume();
          return resolve(safeFetchImage(new URL(res.headers.location, u).toString(), deadline, redirects - 1));
        }
        const type = (res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        if (status !== 200 || !TYPES.has(type)) {
          res.resume();
          return resolve(null);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES) {
            req.destroy();
            resolve(null);
          } else chunks.push(c);
        });
        res.on("end", () => resolve({ type, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}
