import type { LookupAddress } from "node:dns";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { RequestOptions } from "node:https";
import type { AddressInfo, LookupFunction, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type ChainKey } from "@diversify/shared";
import { buildServer } from "../../src/api/http.ts";
import { createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { IconService } from "../../src/tokens/icons.ts";
import { safeFetchImage } from "../../src/tokens/safe-fetch.ts";

/**
 * The icon fetcher's network boundary, end to end, without leaving the machine. icons.ts resolves names through
 * node:dns and connects through node:https, with its own DNS guard as the socket's `lookup`. Both modules are
 * replaced for this file only:
 *  - node:dns answers from a table (unknown names fail like NXDOMAIN);
 *  - node:https becomes plain HTTP to a server on 127.0.0.1, but the socket still resolves through the lookup the
 *    code passed, so every refusal below is the code's own. Once its guard lets an address through, the local
 *    server plays that host. The code under test would refuse 127.0.0.1 itself, hence the stand-in.
 */

type Answer = LookupAddress[] | { code: string };
type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;
type Lookup = (hostname: string, options: { all?: boolean }, cb: LookupCallback) => void;
/** One request as icons.ts made it, and the address its socket was allowed to connect to. */
interface Outgoing {
  url: string;
  timeout: number | undefined;
  signal: AbortSignal | undefined;
  headers: Record<string, string>;
  address: string | null;
}

const wire = vi.hoisted(() => {
  /** Host name → answers; each lookup takes the next one and the last one sticks (rebinding). */
  const dns = new Map<string, Answer[]>();
  const resolve: Lookup = (hostname, options, cb) => {
    const queue = dns.get(hostname);
    const answer = queue && (queue.length > 1 ? queue.shift() : queue[0]);
    setImmediate(() => {
      if (!answer || !Array.isArray(answer)) {
        const code = answer?.code ?? "ENOTFOUND";
        return cb(Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code }), "");
      }
      if (options.all) return cb(null, answer);
      cb(null, answer[0]?.address ?? "", answer[0]?.family);
    });
  };
  /**
   * Socket timeouts are not driven by fake timers, so the idle-timeout tests shrink the code's own value instead, and
   * the deadline tests pass their own short deadline.
   */
  return { dns, resolve, port: 0, timeoutScale: 1, requests: [] as Outgoing[] };
});

vi.mock("node:dns", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:dns")>();
  // icons.ts uses the named export only.
  return { ...real, lookup: wire.resolve };
});

vi.mock("node:https", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:https")>();
  const http = await import("node:http");
  const { isIP } = await import("node:net");
  const request = (url: URL, options: RequestOptions, onResponse: (res: IncomingMessage) => void) => {
    const hop: Outgoing = {
      url: url.toString(),
      timeout: options.timeout,
      signal: options.signal,
      headers: { ...(options.headers as Record<string, string>) },
      address: null,
    };
    wire.requests.push(hop);
    // Node connects to an IP literal without any lookup, as it would over https.
    const literal = isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0;
    if (literal) hop.address = url.hostname;
    const guard = (options.lookup as Lookup | undefined) ?? wire.resolve;
    const lookup: Lookup = (hostname, opts, done) =>
      guard(hostname, opts, (err, address, family) => {
        if (err) return done(err, address, family);
        hop.address = Array.isArray(address) ? address.map((a) => a.address).join(" ") : address;
        if (opts.all) return done(null, [{ address: "127.0.0.1", family: 4 }]);
        done(null, "127.0.0.1", 4);
      });
    return http.request(
      {
        host: literal ? "127.0.0.1" : url.hostname,
        port: wire.port,
        path: `${url.pathname}${url.search}`,
        method: options.method,
        headers: { ...options.headers, host: url.host },
        timeout: options.timeout === undefined ? undefined : options.timeout * wire.timeoutScale,
        signal: options.signal,
        lookup: literal ? undefined : (lookup as unknown as LookupFunction),
        // A fresh socket per request: a pooled one would skip the lookup this file is about.
        agent: false,
      },
      onResponse,
    );
  };
  return { ...real, request };
});

// ---------------- the hosts on the other side ----------------

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
/** "host/path" → handler; anything else is a 404. */
const site = new Map<string, Handler>();
/** "host/path" of every request that reached a server. */
const hits: string[] = [];
const sockets = new Set<Socket>();
const server = createServer((req, res) => {
  const key = `${req.headers.host}${req.url}`;
  hits.push(key);
  (site.get(key) ?? ((_req: IncomingMessage, r: ServerResponse) => r.writeHead(404).end()))(req, res);
});
server.on("connection", (s) => {
  sockets.add(s);
  s.on("close", () => sockets.delete(s));
});

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const JPEG = Buffer.from("ffd8ffe000104a46494600010100", "hex");
const GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");
const WEBP = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.from("24000000", "hex"), Buffer.from("WEBPVP8 ", "latin1")]);
const SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("/api/vault")</script></svg>`);
const PUBLIC: LookupAddress = { address: "93.184.216.34", family: 4 };
const v4 = (address: string): LookupAddress => ({ address, family: 4 });
const v6 = (address: string): LookupAddress => ({ address, family: 6 });
const host = (name: string, ...answers: Answer[]) => void wire.dns.set(name, answers);
const image =
  (type: string, body: Buffer = PNG, status = 200): Handler =>
  (_req, res) =>
    res.writeHead(status, { "content-type": type }).end(body);
const redirect =
  (location: string, status = 302): Handler =>
  (_req, res) =>
    res.writeHead(status, { location }).end();
const KIB = 1024;

beforeAll(async () => {
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  wire.port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  for (const s of sockets) s.destroy();
  await new Promise((ok) => server.close(ok));
});
beforeEach(() => {
  wire.dns.clear();
  wire.requests.length = 0;
  wire.timeoutScale = 1;
  site.clear();
  hits.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  for (const s of sockets) s.destroy();
});

// ---------------- safeFetchImage ----------------

describe("safeFetchImage: every resolved address must be public", () => {
  it("fetches an image from a public host, asking for images only and with a bounded timeout and a deadline", async () => {
    host("cdn.test", [PUBLIC]);
    site.set("cdn.test/logo.png", image("image/png"));

    expect(await safeFetchImage("https://cdn.test/logo.png")).toEqual({ type: "image/png", body: PNG });
    expect(wire.requests).toHaveLength(1);
    expect(wire.requests[0]).toMatchObject({ address: PUBLIC.address, headers: { accept: "image/*" } });
    expect(wire.requests[0]!.headers["user-agent"]).toMatch(/^diversify-icons\//);
    expect(wire.requests[0]!.timeout).toBeGreaterThan(0);
    expect(wire.requests[0]!.timeout).toBeLessThanOrEqual(8_000);
    expect(wire.requests[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    v4("127.0.0.1"),
    v4("10.0.0.7"),
    v4("172.16.5.4"),
    v4("192.168.1.1"),
    v4("100.64.0.1"),
    v4("169.254.169.254"),
    v4("0.0.0.0"),
    v6("::1"),
    v6("::"),
    v6("::ffff:127.0.0.1"),
    v6("::ffff:a9fe:a9fe"),
    v6("::ffff:10.0.0.1"),
    v6("::ffff:0:7f00:1"),
    v6("fe80::1"),
    v6("fe80::1%2"),
    v6("fd00::1"),
    v6("ff02::1"),
    v6("64:ff9b::a00:1"),
    v6("2002:7f00:1::1"),
    v6("2001:db8::1"),
  ])("refuses a name that resolves to $address before anything is sent", async (answer) => {
    host("evil.test", [answer]);
    site.set("evil.test/logo.png", image("image/png"));

    await expect(safeFetchImage("https://evil.test/logo.png")).rejects.toThrow("Refusing non-public address for evil.test");
    expect(hits).toEqual([]);
  });

  it("refuses when any one of several answers is private, whatever its position", async () => {
    host("mixed.test", [PUBLIC, v4("10.0.0.1")]);
    host("mixed6.test", [v6("::ffff:127.0.0.1"), PUBLIC]);
    site.set("mixed.test/logo.png", image("image/png"));
    site.set("mixed6.test/logo.png", image("image/png"));

    await expect(safeFetchImage("https://mixed.test/logo.png")).rejects.toThrow(/non-public/);
    await expect(safeFetchImage("https://mixed6.test/logo.png")).rejects.toThrow(/non-public/);
    expect(hits).toEqual([]);
  });

  it("refuses an empty answer and passes resolver failures through", async () => {
    host("empty.test", []);
    host("servfail.test", { code: "ESERVFAIL" });

    await expect(safeFetchImage("https://empty.test/logo.png")).rejects.toThrow(/non-public/);
    await expect(safeFetchImage("https://servfail.test/logo.png")).rejects.toMatchObject({ code: "ESERVFAIL" });
    await expect(safeFetchImage("https://unknown.test/logo.png")).rejects.toMatchObject({ code: "ENOTFOUND" });
    expect(hits).toEqual([]);
  });

  it("checks the address of every connection, so a name rebound to loopback is refused on the next hop", async () => {
    host("rebind.test", [PUBLIC], [v4("127.0.0.1")]);
    site.set("rebind.test/logo.png", redirect("/again.png"));
    site.set("rebind.test/again.png", image("image/png"));

    await expect(safeFetchImage("https://rebind.test/logo.png")).rejects.toThrow(/non-public/);
    expect(hits).toEqual(["rebind.test/logo.png"]);
  });
});

describe("safeFetchImage: redirects", () => {
  beforeEach(() => {
    for (const name of ["a.test", "b.test", "c.test"]) host(name, [PUBLIC]);
  });

  it("follows two redirects, resolving a relative location against the current URL", async () => {
    site.set("a.test/1", redirect("https://b.test/2", 301));
    site.set("b.test/2", redirect("/3"));
    site.set("b.test/3", image("image/webp", WEBP));

    expect(await safeFetchImage("https://a.test/1")).toEqual({ type: "image/webp", body: WEBP });
    expect(hits).toEqual(["a.test/1", "b.test/2", "b.test/3"]);
  });

  it("does not follow a third redirect", async () => {
    site.set("a.test/1", redirect("/2"));
    site.set("a.test/2", redirect("/3", 307));
    site.set("a.test/3", redirect("/4", 308));
    site.set("a.test/4", image("image/png"));

    expect(await safeFetchImage("https://a.test/1")).toBeNull();
    expect(hits).toEqual(["a.test/1", "a.test/2", "a.test/3"]);
  });

  it("refuses a redirect to a name that resolves to a private address", async () => {
    host("metadata.test", [v4("169.254.169.254")]);
    site.set("a.test/1", redirect("https://metadata.test/latest/meta-data/"));
    site.set("metadata.test/latest/meta-data/", image("image/png"));

    await expect(safeFetchImage("https://a.test/1")).rejects.toThrow("Refusing non-public address for metadata.test");
    expect(hits).toEqual(["a.test/1"]);
  });

  it.each(["https://[::ffff:169.254.169.254]/latest/meta-data/", "https://[fd00::1]/logo.png", "https://10.0.0.1/logo.png"])(
    "refuses a redirect to the private literal %s without connecting",
    async (location) => {
      site.set("a.test/1", redirect(location));
      const target = new URL(location);
      site.set(`${target.host}${target.pathname}`, image("image/png"));

      expect(await safeFetchImage("https://a.test/1")).toBeNull();
      expect(wire.requests.map((r) => r.url)).toEqual(["https://a.test/1"]);
      expect(hits).toEqual(["a.test/1"]);
    },
  );

  it("refuses a redirect to plain http or to a URL with credentials", async () => {
    site.set("a.test/1", redirect("http://b.test/logo.png"));
    site.set("a.test/2", redirect("https://user:secret@b.test/logo.png"));
    site.set("b.test/logo.png", image("image/png"));

    expect(await safeFetchImage("https://a.test/1")).toBeNull();
    expect(await safeFetchImage("https://a.test/2")).toBeNull();
    expect(hits).toEqual(["a.test/1", "a.test/2"]);
  });

  it("treats a redirect to something that is not a URL as a failure, without throwing out of the response", async () => {
    site.set("a.test/1", redirect("http://["));
    expect(await safeFetchImage("https://a.test/1")).toBeNull();
    expect(hits).toEqual(["a.test/1"]);
  });

  it("treats a redirect without a location as a failure", async () => {
    site.set("a.test/1", (_req, res) => res.writeHead(302).end());

    expect(await safeFetchImage("https://a.test/1")).toBeNull();
    expect(hits).toEqual(["a.test/1"]);
  });
});

describe("safeFetchImage: only images, only 200", () => {
  beforeEach(() => host("cdn.test", [PUBLIC]));

  it.each([
    "text/html",
    "text/html; charset=utf-8",
    "application/octet-stream",
    "application/json",
    "image/svg",
    "image/svg+xml",
    "image/svg+xml; charset=utf-8",
    "image/x-icon",
    "image/avif",
    "image/bmp",
    "text/xml",
    "",
  ])("refuses content type %j", async (type) => {
    site.set("cdn.test/logo", (_req, res) => res.writeHead(200, type ? { "content-type": type } : {}).end(PNG));

    expect(await safeFetchImage("https://cdn.test/logo")).toBeNull();
    expect(hits).toEqual(["cdn.test/logo"]);
  });

  it.each([
    ["image/png", PNG, "image/png"],
    ["image/jpeg", JPEG, "image/jpeg"],
    ["image/gif", GIF, "image/gif"],
    ["IMAGE/WEBP", WEBP, "image/webp"],
    ["image/png; charset=binary", PNG, "image/png"],
  ])("accepts %j and reports it as %j", async (sent, body, reported) => {
    site.set("cdn.test/logo", image(sent, body));

    expect(await safeFetchImage("https://cdn.test/logo")).toEqual({ type: reported, body });
  });

  it("refuses an SVG with scripts, whatever it is called", async () => {
    site.set("cdn.test/logo.svg", image("image/svg+xml", SVG));
    site.set("cdn.test/logo.png", image("image/png", SVG));
    site.set("cdn.test/logo.jpg", image("image/jpeg", SVG));

    expect(await safeFetchImage("https://cdn.test/logo.svg")).toBeNull();
    expect(await safeFetchImage("https://cdn.test/logo.png")).toBeNull();
    expect(await safeFetchImage("https://cdn.test/logo.jpg")).toBeNull();
  });

  it.each([
    ["a PNG that is really a JPEG", "image/png", JPEG],
    ["a JPEG that is really a PNG", "image/jpeg", PNG],
    ["a GIF that is really a WebP", "image/gif", WEBP],
    ["a PNG that is HTML", "image/png", Buffer.from("<!doctype html><script>alert(1)</script>")],
    ["a PNG with nothing in it", "image/png", Buffer.alloc(0)],
    ["a PNG cut inside its signature", "image/png", PNG.subarray(0, 5)],
  ])("refuses %s: the bytes must be what the content type says", async (_what, type, body) => {
    site.set("cdn.test/logo", image(type, body));

    expect(await safeFetchImage("https://cdn.test/logo")).toBeNull();
  });

  it.each([203, 206, 404, 500])("refuses an image sent with status %i", async (status) => {
    site.set("cdn.test/logo", image("image/png", PNG, status));

    expect(await safeFetchImage("https://cdn.test/logo")).toBeNull();
  });
});

describe("safeFetchImage: size and time limits", () => {
  beforeEach(() => host("cdn.test", [PUBLIC]));

  it("accepts a body of exactly 512 KiB", async () => {
    const body = Buffer.concat([PNG, Buffer.alloc(512 * KIB - PNG.length, 7)]);
    site.set("cdn.test/big.png", image("image/png", body));

    const icon = await safeFetchImage("https://cdn.test/big.png");
    expect(icon?.body.equals(body)).toBe(true);
  });

  it("refuses a body one byte over 512 KiB", async () => {
    site.set("cdn.test/big.png", image("image/png", Buffer.concat([PNG, Buffer.alloc(512 * KIB + 1 - PNG.length, 7)])));

    expect(await safeFetchImage("https://cdn.test/big.png")).toBeNull();
  });

  it("refuses at once a body that announces more than 512 KiB, without reading it", async () => {
    let sent = 0;
    site.set("cdn.test/huge.png", (_req, res) => {
      res.writeHead(200, { "content-type": "image/png", "content-length": String(512 * KIB + 1) });
      res.write(PNG);
      sent = PNG.length;
    });

    expect(await safeFetchImage("https://cdn.test/huge.png")).toBeNull();
    expect(sent).toBe(PNG.length);
  });

  it("hangs up on an endless body instead of draining it", async () => {
    const total = 32 * 1024 * KIB;
    let ended: (outcome: { aborted: boolean; sent: number }) => void;
    const done = new Promise<{ aborted: boolean; sent: number }>((ok) => {
      ended = ok;
    });
    site.set("cdn.test/endless.png", (_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      const chunk = Buffer.alloc(64 * KIB, 1);
      let sent = 0;
      let finished = false;
      res.on("finish", () => {
        finished = true;
        ended({ aborted: false, sent });
      });
      res.on("close", () => finished || ended({ aborted: true, sent }));
      const pump = () => {
        while (sent < total && !res.destroyed) {
          sent += chunk.length;
          if (!res.write(chunk)) return void res.once("drain", pump);
        }
        if (!res.destroyed) res.end();
      };
      pump();
    });

    expect(await safeFetchImage("https://cdn.test/endless.png")).toBeNull();
    const outcome = await done;
    expect(outcome.aborted).toBe(true);
    expect(outcome.sent).toBeLessThan(total);
  });

  it("gives up on a host that accepts the request and never answers", { timeout: 5_000 }, async () => {
    wire.timeoutScale = 0.005; // the code's 6 s becomes 30 ms
    site.set("cdn.test/silent.png", () => undefined);

    await expect(safeFetchImage("https://cdn.test/silent.png")).rejects.toThrow("timeout");
    expect(hits).toEqual(["cdn.test/silent.png"]);
  });

  it("gives up on a body that stops halfway", { timeout: 5_000 }, async () => {
    wire.timeoutScale = 0.005;
    site.set("cdn.test/stalled.png", (_req, res) => {
      res.writeHead(200, { "content-type": "image/png", "content-length": "1000" });
      res.write(PNG);
    });

    await expect(safeFetchImage("https://cdn.test/stalled.png")).rejects.toThrow();
  });

  /** Passed in place of the code's own deadline, so these tests take a fraction of a second. */
  const DEADLINE_MS = 250;
  const timedOut = { name: "AbortError", cause: { name: "TimeoutError" } };

  it("gives up on a host that trickles its answer for longer than the deadline, and hangs up on it", { timeout: 5_000 }, async () => {
    let closed: (early: boolean) => void;
    const hungUp = new Promise<boolean>((ok) => {
      closed = ok;
    });
    site.set("cdn.test/trickle.png", (_req, res) => {
      res.writeHead(200, { "content-type": "image/png" });
      res.on("close", () => closed(!res.writableFinished));
      const started = performance.now();
      // A byte every 10 ms, never idle long enough for the idle timeout, for four times the deadline.
      const drip = setInterval(() => {
        if (res.destroyed) return clearInterval(drip);
        res.write(Buffer.from([0]));
        if (performance.now() - started > 4 * DEADLINE_MS) {
          clearInterval(drip);
          res.end();
        }
      }, 10);
    });

    await expect(safeFetchImage("https://cdn.test/trickle.png", AbortSignal.timeout(DEADLINE_MS))).rejects.toMatchObject(timedOut);
    expect(await hungUp).toBe(true);
  });

  it("counts the deadline across redirects, so hops that are each quick cannot add up to a slow download", { timeout: 5_000 }, async () => {
    // Every hop answers well inside the deadline; the three together take almost twice as long.
    const slow =
      (handler: Handler): Handler =>
      (req, res) =>
        void setTimeout(() => res.destroyed || handler(req, res), 0.6 * DEADLINE_MS);
    site.set("cdn.test/1", slow(redirect("/2")));
    site.set("cdn.test/2", slow(redirect("/3")));
    site.set("cdn.test/3", slow(image("image/png")));
    const deadline = AbortSignal.timeout(DEADLINE_MS);

    await expect(safeFetchImage("https://cdn.test/1", deadline)).rejects.toMatchObject(timedOut);
    for (const hop of wire.requests) expect(hop.signal).toBe(deadline);
  });
});

// ---------------- IconService ----------------

const PEPE = "0x6982508145454ce325ddbe47a25d4ec3d2311933";
const PEPE_CHECKSUM = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const TSLAX_SOL = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const TSLAX_ETH = "0x1111111111111111111111111111111111111111";
const USDC_ETH = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
const USDC_BSC = "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d";
const TW = "raw.githubusercontent.com/trustwallet/assets/master/blockchains";
const DAY = 24 * 3600_000;
/** An image the "network" gives, distinct from PNG so a test can tell a refresh from the cache. */
const NEWER_PNG = Buffer.concat([PNG, Buffer.from([1, 2, 3])]);

describe("IconService", () => {
  let dir: string;
  let store: Store;
  let icons: IconService;
  let problems: string[];

  const seed = (chain: ChainKey, address: string, symbol: string, source: string | null = null, logoUrl: string | null = null) =>
    store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl, source: source ?? "onchain", verified: source !== null, tags: [] });
  const stock = (chain: ChainKey, address: string, provider: "xstocks" | "ondo" | "bstocks", ticker: string) =>
    store.setTokenStock(chain, address, { provider, ticker, isin: null, halted: false, multiplier: null, referencePriceUsd: null, referenceAt: null });
  const cacheFile = (key: string) => join(dir, "icons", `${key}.bin`);
  const meta = (key: string) => JSON.parse(readFileSync(`${cacheFile(key)}.json`, "utf8")) as { url: string; source: string; refreshAfter: number };
  /** `Date` only: the sockets and the file system keep real time, so these tests do not wait for days. */
  const daysLater = (days: number) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + days * DAY + 60_000);
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "diversify-icons-"));
    store = new Store(openDb(":memory:"));
    problems = [];
    icons = new IconService(dir, store, { onError: (m) => problems.push(m) });
    for (const name of ["cdn.test", "raw.githubusercontent.com"]) host(name, [PUBLIC]);
  });
  afterEach(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe("which source is asked first", () => {
    it.each(["xstocks", "ondo"] as const)(
      "asks the issuer (%s), then the curated list, then CoinGecko, then Trust Wallet, and draws the icon when none answers",
      async (issuer) => {
        seed("solana", TSLAX_SOL, "TSLAx", "jupiter", "https://cdn.test/jup.png");
        store.setTokenLogo("solana", TSLAX_SOL, "coingecko", "https://cdn.test/cg.png");
        store.setTokenLogo("solana", TSLAX_SOL, issuer, "https://cdn.test/issuer.png");

        const icon = await icons.get("solana", TSLAX_SOL);

        expect(hits).toEqual(["cdn.test/issuer.png", "cdn.test/jup.png", "cdn.test/cg.png", `${TW}/solana/assets/${TSLAX_SOL}/logo.png`]);
        expect(icon).toMatchObject({ type: "image/svg+xml", generated: true });
      },
    );

    it("stops at the first source that answers, serves it, and remembers which one it was", async () => {
      seed("solana", TSLAX_SOL, "TSLAx", "jupiter", "https://cdn.test/jup.png");
      store.setTokenLogo("solana", TSLAX_SOL, "xstocks", "https://cdn.test/issuer.png"); // 404 here
      site.set("cdn.test/jup.png", image("image/png", PNG));

      expect(await icons.get("solana", TSLAX_SOL)).toEqual({ type: "image/png", body: PNG, generated: false });
      expect(hits).toEqual(["cdn.test/issuer.png", "cdn.test/jup.png"]);
      expect(meta(`solana_${TSLAX_SOL}`)).toMatchObject({ url: "https://cdn.test/jup.png", source: "jupiter" });
    });

    it("ranks the lists one after the other the same way whatever order they were synced in", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/uniswap.png");
      store.setTokenLogo("ethereum", PEPE, "coingecko", "https://cdn.test/cg.png");
      store.setTokenLogo("ethereum", PEPE, "jupiter", "https://cdn.test/jup.png");

      await icons.get("ethereum", PEPE);

      expect(hits.slice(0, 3)).toEqual(["cdn.test/jup.png", "cdn.test/uniswap.png", "cdn.test/cg.png"]);
    });

    it("gives up after six sources in a round, so one token cannot keep a request waiting for a dozen timeouts", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/uniswap.png");
      for (const source of ["xstocks", "ondo", "bstocks", "jupiter", "pancakeswap", "coingecko"])
        store.setTokenLogo("ethereum", PEPE, source, `https://cdn.test/${source}.png`);

      await icons.get("ethereum", PEPE);

      expect(hits).toHaveLength(6);
      expect(hits.slice(0, 3)).toEqual(["cdn.test/bstocks.png", "cdn.test/ondo.png", "cdn.test/xstocks.png"]);
    });

    it("keeps a Solana mint's case, and skips Trust Wallet for an EVM address it cannot checksum", async () => {
      seed("solana", BONK, "BONK");
      seed("bsc", "0xnothex", "NOPE");

      await icons.get("solana", BONK);
      await icons.get("bsc", "0xnothex");

      expect(hits).toEqual([`${TW}/solana/assets/${BONK}/logo.png`]);
    });

    it("asks Trust Wallet for the checksummed address", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap");

      await icons.get("ethereum", PEPE);

      expect(hits).toEqual([`${TW}/ethereum/assets/${PEPE_CHECKSUM}/logo.png`]);
    });

    it.each([
      ["a project's own claim on DexScreener", "dexscreener"],
      ["a token read from the chain", "onchain"],
      ["the simulator", "simulator"],
      ["a source nobody knows", "somebody"],
    ])("never serves a logo that comes from %s", async (_what, source) => {
      seed("ethereum", PEPE, "PEPE", source, "https://cdn.test/self-reported.png");
      site.set("cdn.test/self-reported.png", image("image/png", PNG));

      const icon = await icons.get("ethereum", PEPE);

      expect(hits).not.toContain("cdn.test/self-reported.png");
      expect(icon?.generated).toBe(true);
    });
  });

  describe("what a token may borrow", () => {
    it("takes nothing from another token for the same symbol", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe-eth.png");
      seed("solana", "PepeSoLana1111111111111111111111111111111111", "PEPE", "jupiter");
      seed("bsc", "0x25d887ce7a35172c62febfd67a1856f20faebb00", "pepe");
      site.set("cdn.test/pepe-eth.png", image("image/png", PNG));

      const sol = await icons.get("solana", "PepeSoLana1111111111111111111111111111111111");
      const bsc = await icons.get("bsc", "0x25d887ce7a35172c62febfd67a1856f20faebb00");

      expect(hits).not.toContain("cdn.test/pepe-eth.png");
      expect([sol?.generated, bsc?.generated]).toEqual([true, true]);
    });

    it("shares a logo between the deployments of one asset, as CoinGecko identifies them", async () => {
      seed("ethereum", USDC_ETH, "USDC", "uniswap", "https://cdn.test/usdc.png");
      seed("bsc", USDC_BSC, "USDC", "pancakeswap");
      store.setTokenRanks([
        { chain: "ethereum", address: USDC_ETH, rank: 6, coingeckoId: "usd-coin" },
        { chain: "bsc", address: USDC_BSC, rank: 6, coingeckoId: "usd-coin" },
      ]);
      // A look-alike on the same chain: same symbol, no CoinGecko id.
      seed("bsc", "0x0000000000000000000000000000000000000bad", "USDC", "pancakeswap");
      site.set("cdn.test/usdc.png", image("image/png", PNG));

      expect(await icons.get("bsc", USDC_BSC)).toMatchObject({ type: "image/png", generated: false });
      expect(hits).toEqual([`${TW}/smartchain/assets/0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d/logo.png`, "cdn.test/usdc.png"]);

      hits.length = 0;
      expect((await icons.get("bsc", "0x0000000000000000000000000000000000000bad"))?.generated).toBe(true);
      expect(hits).not.toContain("cdn.test/usdc.png");
    });

    it("shares a stock's logo between one issuer's deployments of it", async () => {
      seed("ethereum", TSLAX_ETH, "TSLAx", "xstocks", "https://cdn.test/tslax.png");
      stock("ethereum", TSLAX_ETH, "xstocks", "TSLA");
      seed("solana", TSLAX_SOL, "TSLAx", "xstocks");
      stock("solana", TSLAX_SOL, "xstocks", "TSLA");
      site.set("cdn.test/tslax.png", image("image/png", PNG));

      expect(await icons.get("solana", TSLAX_SOL)).toMatchObject({ type: "image/png", generated: false });
      expect(hits).toEqual([`${TW}/solana/assets/${TSLAX_SOL}/logo.png`, "cdn.test/tslax.png"]);
    });

    describe("a stock whose own issuer gives no logo", () => {
      const TSLAB = "0x2222222222222222222222222222222222222222";
      const TSLAON = "0x3333333333333333333333333333333333333333";
      beforeEach(() => {
        seed("bsc", TSLAB, "TSLAB", "bstocks");
        stock("bsc", TSLAB, "bstocks", "TSLA");
        seed("solana", TSLAX_SOL, "TSLAx", "xstocks", "https://cdn.test/tslax.png");
        stock("solana", TSLAX_SOL, "xstocks", "TSLA");
        seed("bsc", TSLAON, "TSLAon", "ondo", "https://cdn.test/tslaon.png");
        stock("bsc", TSLAON, "ondo", "TSLA");
      });

      it("borrows another issuer's logo of the same share, Ondo's plain one before xStocks'", async () => {
        site.set("cdn.test/tslax.png", image("image/png", PNG));

        expect(await icons.get("bsc", TSLAB)).toMatchObject({ type: "image/png", generated: false });
        expect(hits.slice(-2)).toEqual(["cdn.test/tslaon.png", "cdn.test/tslax.png"]);
      });

      it("asks its own sources first", async () => {
        store.setTokenLogo("bsc", TSLAB, "pancakeswap", "https://cdn.test/tslab.png");
        site.set("cdn.test/tslab.png", image("image/png", PNG));
        site.set("cdn.test/tslaon.png", image("image/png", PNG));

        await icons.get("bsc", TSLAB);

        expect(hits).toEqual(["cdn.test/tslab.png"]);
      });

      it("takes only what the other issuer itself published, and nothing of another company", async () => {
        const NVDAB = "0x4444444444444444444444444444444444444444";
        seed("bsc", NVDAB, "NVDAB", "bstocks");
        stock("bsc", NVDAB, "bstocks", "NVDA");
        const NVDAON = "0x5555555555555555555555555555555555555555";
        seed("bsc", NVDAON, "NVDAon", "pancakeswap", "https://cdn.test/list.png");
        stock("bsc", NVDAON, "ondo", "NVDA");
        for (const path of ["list", "tslaon", "tslax"]) site.set(`cdn.test/${path}.png`, image("image/png", PNG));

        expect((await icons.get("bsc", NVDAB))?.generated).toBe(true);
        expect(hits.filter((h) => h.startsWith("cdn.test/"))).toEqual([]);
      });
    });

    it("gives a chain's coin the wrapped token's logo, then the chain's own mark; a testnet's coin looks like the mainnet's", async () => {
      seed("ethereum", WETH, "WETH", "uniswap", "https://cdn.test/weth.png");

      await icons.get("ethereum", NATIVE);
      expect(hits).toEqual(["cdn.test/weth.png", `${TW}/ethereum/info/logo.png`]);

      hits.length = 0;
      await icons.get("sepolia", NATIVE);
      expect(hits).toEqual(["cdn.test/weth.png", `${TW}/ethereum/info/logo.png`]);
    });

    it("lends a simulator token the logo of the exact asset it stands in for, and nothing to the others", async () => {
      seed("mock", "0x00000000000000000000000000000000000000b2", "mBTC");
      seed("mock", "0x00000000000000000000000000000000000000e5", "mRUG");
      seed("ethereum", "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599", "WBTC", "uniswap", "https://cdn.test/wbtc.png");
      site.set("cdn.test/wbtc.png", image("image/png", PNG));

      expect(await icons.get("mock", "0x00000000000000000000000000000000000000b2")).toMatchObject({ type: "image/png", generated: false });
      expect((await icons.get("mock", "0x00000000000000000000000000000000000000e5"))?.generated).toBe(true);
    });
  });

  describe("the cache", () => {
    it("moves past a source the fetcher refuses and caches the next one that answers", async () => {
      host("intranet.test", [v4("10.1.2.3")]);
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://intranet.test/logo.png");
      const trustWallet = `${TW}/ethereum/assets/${PEPE_CHECKSUM}/logo.png`;
      site.set(trustWallet, image("image/png", PNG));

      expect(await icons.get("ethereum", PEPE)).toEqual({ type: "image/png", body: PNG, generated: false });
      expect(hits).toEqual([trustWallet]);
      expect(meta(`ethereum_${PEPE}`)).toMatchObject({ url: `https://${trustWallet}`, source: "trustwallet" });
    });

    it("serves a cached icon from disk, also after a restart, without the network", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe.png");
      site.set("cdn.test/pepe.png", image("image/gif", GIF));

      const expected = { type: "image/gif", body: GIF, generated: false };
      expect(await icons.get("ethereum", PEPE)).toEqual(expected);
      expect(await icons.get("ethereum", PEPE)).toEqual(expected);
      expect(await new IconService(dir, store).get("ethereum", PEPE)).toEqual(expected);
      expect(hits).toEqual(["cdn.test/pepe.png"]);
    });

    it("reads the type from the cached bytes, not from what was written beside them", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe.png");
      site.set("cdn.test/pepe.png", image("image/jpeg", JPEG));
      await icons.get("ethereum", PEPE);
      writeFileSync(
        `${cacheFile(`ethereum_${PEPE}`)}.json`,
        JSON.stringify({ type: "text/html", url: "x", source: "uniswap", refreshAfter: Date.now() + DAY }),
      );

      expect(await icons.get("ethereum", PEPE)).toMatchObject({ type: "image/jpeg", body: JPEG });
    });

    it("remembers a miss for a day, draws the icon meanwhile, then asks again", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe.png");
      expect(await icons.get("ethereum", PEPE)).toMatchObject({ type: "image/svg+xml", generated: true });
      const firstRound = hits.length;
      expect(firstRound).toBeGreaterThan(0);

      expect((await icons.get("ethereum", PEPE))?.generated).toBe(true);
      expect(hits).toHaveLength(firstRound);

      site.set("cdn.test/pepe.png", image("image/png", PNG));
      daysLater(1);
      expect(await icons.get("ethereum", PEPE)).toEqual({ type: "image/png", body: PNG, generated: false });
      expect(hits).toHaveLength(firstRound + 1);
    });

    it("downloads once for concurrent requests of the same icon", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe.png");
      site.set("cdn.test/pepe.png", image("image/png", PNG));

      const [a, b] = await Promise.all([icons.get("ethereum", PEPE), icons.get("ethereum", PEPE)]);
      expect(a).toEqual({ type: "image/png", body: PNG, generated: false });
      expect(b).toEqual(a);
      expect(hits).toEqual(["cdn.test/pepe.png"]);
    });

    it("keeps at most four downloads going at once", async () => {
      let running = 0;
      let peak = 0;
      for (let i = 0; i < 10; i++) {
        const address = `0x${String(i + 1).padStart(40, "0")}`;
        seed("ethereum", address, `T${i}`, "uniswap", `https://cdn.test/t${i}.png`);
        site.set(`cdn.test/t${i}.png`, (_req, res) => {
          peak = Math.max(peak, ++running);
          setTimeout(() => {
            running--;
            res.writeHead(200, { "content-type": "image/png" }).end(PNG);
          }, 25);
        });
      }

      const all = await Promise.all(Array.from({ length: 10 }, (_, i) => icons.get("ethereum", `0x${String(i + 1).padStart(40, "0")}`)));

      expect(all.every((icon) => icon?.generated === false)).toBe(true);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(4);
    });

    it("is not asked for a token the catalog does not know, and writes nothing for it", async () => {
      expect(await icons.get("mock", "../../../escape")).toBeNull();
      expect(await icons.get("ethereum", PEPE)).toBeNull();
      expect(hits).toEqual([]);
      expect(existsSync(join(dir, "icons"))).toBe(false);
    });

    it("keeps its files inside the icons directory whatever the asset string", async () => {
      seed("mock", "../../../escape", "ESC");

      expect((await icons.get("mock", "../../../escape"))?.generated).toBe(true);
      expect(readdirSync(dir)).toEqual(["icons"]);
      expect(readdirSync(join(dir, "icons"))).toEqual(["mock_escape.miss"]);
    });

    it("still serves the icon, and says so once, when the cache cannot be written", async () => {
      writeFileSync(join(dir, "icons"), "a file where the directory should be");
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe.png");
      site.set("cdn.test/pepe.png", image("image/png", PNG));

      expect(await icons.get("ethereum", PEPE)).toEqual({ type: "image/png", body: PNG, generated: false });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/not written/);
    });

    it("refetches an SVG that an earlier version cached, and never serves it", async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe.png");
      mkdirSync(join(dir, "icons"));
      writeFileSync(cacheFile(`ethereum_${PEPE}`), SVG);
      writeFileSync(`${cacheFile(`ethereum_${PEPE}`)}.json`, JSON.stringify({ type: "image/svg+xml", url: "https://cdn.test/old.svg" }));
      site.set("cdn.test/pepe.png", image("image/png", PNG));

      expect(await icons.get("ethereum", PEPE)).toEqual({ type: "image/png", body: PNG, generated: false });
      expect(readFileSync(cacheFile(`ethereum_${PEPE}`)).equals(PNG)).toBe(true);
    });
  });

  describe("refreshing after seven days", () => {
    const key = `ethereum_${PEPE}`;
    beforeEach(async () => {
      seed("ethereum", PEPE, "PEPE", "uniswap", "https://cdn.test/pepe.png");
      site.set("cdn.test/pepe.png", image("image/png", PNG));
      await icons.get("ethereum", PEPE);
      hits.length = 0;
    });

    it("serves the old image at once, fetches the new one in the background, and then serves that", async () => {
      site.set("cdn.test/pepe.png", image("image/png", NEWER_PNG));
      daysLater(7);

      expect((await icons.get("ethereum", PEPE))?.body).toEqual(PNG);
      await vi.waitFor(() => expect(readFileSync(cacheFile(key)).equals(NEWER_PNG)).toBe(true));
      expect((await icons.get("ethereum", PEPE))?.body).toEqual(NEWER_PNG);
      expect(hits).toEqual(["cdn.test/pepe.png"]);
    });

    it("does not refresh an entry that is a day short of its time", async () => {
      daysLater(6);

      expect((await icons.get("ethereum", PEPE))?.body).toEqual(PNG);
      expect(hits).toEqual([]);
    });

    it("keeps the old image when the refresh finds nothing, and asks again after a day, not at every request", async () => {
      site.set("cdn.test/pepe.png", (_req, res) => res.writeHead(503).end());
      daysLater(7);

      expect((await icons.get("ethereum", PEPE))?.body).toEqual(PNG);
      await vi.waitFor(() => expect(meta(key).refreshAfter).toBeGreaterThan(Date.now()));
      const round = hits.length;
      expect(round).toBeGreaterThan(0);

      expect((await icons.get("ethereum", PEPE))?.body).toEqual(PNG);
      expect(hits).toHaveLength(round);

      daysLater(1);
      expect((await icons.get("ethereum", PEPE))?.body).toEqual(PNG);
      await vi.waitFor(() => expect(hits.length).toBeGreaterThan(round));
    });

    it("dates an entry that has no refresh time (written by an earlier version) from its file", async () => {
      writeFileSync(`${cacheFile(key)}.json`, JSON.stringify({ type: "image/png", url: "https://cdn.test/pepe.png" }));

      expect((await icons.get("ethereum", PEPE))?.body).toEqual(PNG);
      expect(hits).toEqual([]);
      daysLater(8);
      expect((await icons.get("ethereum", PEPE))?.body).toEqual(PNG);
      await vi.waitFor(() => expect(hits).toEqual(["cdn.test/pepe.png"]));
    });
  });

  describe("the drawn icon", () => {
    it("spells a stock's underlying ticker, a coin's symbol, else the token's symbol", async () => {
      seed("solana", TSLAX_SOL, "bTSLA", "jupiter");
      stock("solana", TSLAX_SOL, "xstocks", "NVDA");
      seed("ethereum", PEPE, "PEPE", "uniswap");
      const text = async (chain: ChainKey, asset: string) => (await icons.get(chain, asset))?.body.toString("utf8").match(/>([^<>]+)<\/text>/)?.[1];

      expect(await text("solana", TSLAX_SOL)).toBe("NV");
      expect(await text("ethereum", NATIVE)).toBe("ET");
      expect(await text("ethereum", PEPE)).toBe("PE");
    });

    it("carries nothing of a hostile symbol into the markup", async () => {
      seed("ethereum", PEPE, `"><script>alert(1)</script>`, "uniswap");

      const svg = (await icons.get("ethereum", PEPE))?.body.toString("utf8") ?? "";

      expect(svg).toContain(">SC</text>");
      expect(svg).not.toMatch(/<script|alert/);
    });
  });
});

// ---------------- the route that serves them ----------------

describe("GET /api/icons/:chain/:address", () => {
  let dir: string;
  let app: Awaited<ReturnType<typeof createApp>>;
  let api: Awaited<ReturnType<typeof buildServer>>;
  const TOKEN = "0x00000000000000000000000000000000000000f6";
  const seed = (symbol: string, source: string, logoUrl: string | null) =>
    app.store.upsertTokenSeed({ chain: "mock", address: TOKEN, symbol, name: symbol, decimals: 18, logoUrl, source, verified: false, tags: [] });
  const get = (url: string) => api.inject({ method: "GET", url });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "diversify-icon-route-"));
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    api = await buildServer(app);
    host("cdn.test", [PUBLIC]);
  });
  afterEach(async () => {
    await api.close();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Everything every icon answer carries, a drawn one and a downloaded one alike. */
  const locked = (res: { headers: Record<string, unknown> }) => {
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    const policy = String(res.headers["content-security-policy"]).split(/;\s*/);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox");
    expect(policy.some((d) => d.startsWith("script-src"))).toBe(false);
    expect(res.headers["x-frame-options"]).toBe("DENY");
  };

  it("serves a downloaded logo with its own type, a week of caching and a policy that allows nothing", async () => {
    seed("LOGO", "uniswap", "https://cdn.test/logo.webp");
    site.set("cdn.test/logo.webp", image("image/webp", WEBP));

    const res = await get(`/api/icons/mock/${TOKEN}`);

    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(WEBP)).toBe(true);
    expect(res.headers["content-type"]).toBe("image/webp");
    expect(res.headers["cache-control"]).toBe("public, max-age=604800");
    locked(res);
  });

  it("draws an SVG for a token with no trusted logo, cached for an hour only, since a real logo may replace it", async () => {
    seed("PEPE", "dexscreener", "https://cdn.test/self-claimed.png");
    site.set("cdn.test/self-claimed.png", image("image/png", PNG));

    const res = await get(`/api/icons/mock/${TOKEN}`);

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.body).toContain(">PE</text>");
    locked(res);
    expect(hits).not.toContain("cdn.test/self-claimed.png");
  });

  it("never lets a hostile symbol, or an SVG a list pointed to, reach the page", async () => {
    seed(`</text><script>fetch("/api/vault")</script>`, "uniswap", "https://cdn.test/logo.svg");
    site.set("cdn.test/logo.svg", image("image/svg+xml", SVG));

    const res = await get(`/api/icons/mock/${TOKEN}`);

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    expect(res.body).not.toMatch(/<script|fetch|api\/vault/);
    locked(res);
  });

  it("serves the coin of a chain, and finds a token whatever the case of its address", async () => {
    seed("MIX", "uniswap", null);

    const coin = await get("/api/icons/mock/native");
    const mixed = await get(`/api/icons/mock/0X${TOKEN.slice(2).toUpperCase()}`);

    expect(coin.statusCode).toBe(200);
    expect(coin.body).toContain(">MO</text>");
    expect(mixed.statusCode).toBe(200);
    expect(mixed.body).toContain(">MI</text>");
  });

  it("answers 404 for a token the catalog does not know, and 400 for a chain it does not run", async () => {
    const unknown = await get(`/api/icons/mock/${TOKEN}`);
    const badChain = await get("/api/icons/nowhere/native");

    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ error: "not_found" });
    expect(unknown.headers["x-content-type-options"]).toBe("nosniff");
    expect(badChain.statusCode).toBe(400);
    expect(hits).toEqual([]);
  });

  it("is the only icon route: the old per-token one is gone", async () => {
    seed("LOGO", "uniswap", null);

    expect((await get(`/api/tokens/mock/${TOKEN}/icon`)).statusCode).toBe(404);
  });
});
