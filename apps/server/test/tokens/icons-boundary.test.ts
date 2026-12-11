import type { LookupAddress } from "node:dns";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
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
import { IconService, safeFetchImage } from "../../src/tokens/icons.ts";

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
    expect(wire.requests[0]!.timeout).toBeLessThanOrEqual(10_000);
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
    site.set("b.test/3", image("image/webp"));

    expect(await safeFetchImage("https://a.test/1")).toEqual({ type: "image/webp", body: PNG });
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

  it("treats a redirect without a location as a failure", async () => {
    site.set("a.test/1", (_req, res) => res.writeHead(302).end());

    expect(await safeFetchImage("https://a.test/1")).toBeNull();
    expect(hits).toEqual(["a.test/1"]);
  });
});

describe("safeFetchImage: only images, only 200", () => {
  beforeEach(() => host("cdn.test", [PUBLIC]));

  it.each(["text/html", "text/html; charset=utf-8", "application/octet-stream", "application/json", "image/svg", "image/x-icon", "text/xml", ""])(
    "refuses content type %j",
    async (type) => {
      site.set("cdn.test/logo", (_req, res) => res.writeHead(200, type ? { "content-type": type } : {}).end(PNG));

      expect(await safeFetchImage("https://cdn.test/logo")).toBeNull();
      expect(hits).toEqual(["cdn.test/logo"]);
    },
  );

  it.each([
    ["image/png", "image/png"],
    ["image/jpeg", "image/jpeg"],
    ["image/gif", "image/gif"],
    ["IMAGE/WEBP", "image/webp"],
    ["image/svg+xml; charset=utf-8", "image/svg+xml"],
  ])("accepts %j and reports it as %j", async (sent, reported) => {
    site.set("cdn.test/logo", image(sent));

    expect(await safeFetchImage("https://cdn.test/logo")).toEqual({ type: reported, body: PNG });
  });

  it.each([203, 206, 404, 500])("refuses an image sent with status %i", async (status) => {
    site.set("cdn.test/logo", image("image/png", PNG, status));

    expect(await safeFetchImage("https://cdn.test/logo")).toBeNull();
  });
});

describe("safeFetchImage: size and time limits", () => {
  beforeEach(() => host("cdn.test", [PUBLIC]));

  it("accepts a body of exactly 512 KiB", async () => {
    const body = Buffer.alloc(512 * KIB, 7);
    site.set("cdn.test/big.png", image("image/png", body));

    const icon = await safeFetchImage("https://cdn.test/big.png");
    expect(icon?.body.equals(body)).toBe(true);
  });

  it("refuses a body one byte over 512 KiB", async () => {
    site.set("cdn.test/big.png", image("image/png", Buffer.alloc(512 * KIB + 1, 7)));

    expect(await safeFetchImage("https://cdn.test/big.png")).toBeNull();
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

const CANDIDATE_HOSTS = ["cdn.test", "raw.githubusercontent.com", "tokens-data.1inch.io", "dd.dexscreener.com"];
const PEPE = "0x6982508145454ce325ddbe47a25d4ec3d2311933";
const PEPE_CHECKSUM = "0x6982508145454Ce325dDbE47a25d4ec3d2311933";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";

describe("IconService", () => {
  let dir: string;
  let store: Store;
  let icons: IconService;

  const seed = (chain: ChainKey, address: string, symbol: string, logoUrl: string | null, verified = true) =>
    store.upsertTokenSeed({ chain, address, symbol, name: symbol, decimals: 18, logoUrl, source: "test", verified, tags: [] });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "diversify-icons-"));
    store = new Store(openDb(":memory:"));
    icons = new IconService(dir, store);
    for (const name of CANDIDATE_HOSTS) host(name, [PUBLIC]);
  });
  afterEach(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("tries the token list's logo, Trust Wallet, 1inch, DexScreener, then the same verified symbol elsewhere", async () => {
    seed("ethereum", PEPE, "PEPE", "https://cdn.test/pepe-eth.png");
    seed("bsc", "0x25d887ce7a35172c62febfd67a1856f20faebb00", "PEPE", "https://cdn.test/pepe-bsc.png");
    seed("solana", "PepeSoLana1111111111111111111111111111111111", "PEPE", "https://cdn.test/pepe-sol.png", false);

    expect(await icons.get("ethereum", PEPE)).toBeNull();
    expect(hits).toEqual([
      "cdn.test/pepe-eth.png",
      `raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/${PEPE_CHECKSUM}/logo.png`,
      `tokens-data.1inch.io/images/1/${PEPE}.png`,
      `dd.dexscreener.com/ds-data/tokens/ethereum/${PEPE}.png`,
      "cdn.test/pepe-bsc.png",
    ]);
  });

  it("keeps a Solana mint's case and skips sources that have no Solana images", async () => {
    expect(await icons.get("solana", BONK)).toBeNull();
    expect(hits).toEqual([
      `raw.githubusercontent.com/trustwallet/assets/master/blockchains/solana/assets/${BONK}/logo.png`,
      `dd.dexscreener.com/ds-data/tokens/solana/${BONK}.png`,
    ]);
  });

  it("skips Trust Wallet for an EVM address it cannot checksum", async () => {
    expect(await icons.get("bsc", "0xnothex")).toBeNull();
    expect(hits).toEqual(["tokens-data.1inch.io/images/56/0xnothex.png", "dd.dexscreener.com/ds-data/tokens/bsc/0xnothex.png"]);
  });

  it("uses the wrapped token's logo, then the chain logo, for the native coin", async () => {
    seed("ethereum", WETH, "WETH", "https://cdn.test/weth.png");

    expect(await icons.get("ethereum", NATIVE)).toBeNull();
    expect(hits).toEqual(["cdn.test/weth.png", "raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/info/logo.png"]);
  });

  it("lends a simulator token the logo of the asset it stands in for", async () => {
    seed("mock", "0x00000000000000000000000000000000000000b2", "mBTC", null, false);
    seed("ethereum", "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599", "WBTC", "https://cdn.test/wbtc.png");
    site.set("cdn.test/wbtc.png", image("image/png"));

    expect(await icons.get("mock", "0x00000000000000000000000000000000000000b2")).toEqual({ type: "image/png", body: PNG });
  });

  it("moves past a candidate the guard refuses and caches the next one that answers", async () => {
    host("intranet.test", [v4("10.1.2.3")]);
    seed("ethereum", PEPE, "PEPE", "https://intranet.test/logo.png");
    const trustWallet = `raw.githubusercontent.com/trustwallet/assets/master/blockchains/ethereum/assets/${PEPE_CHECKSUM}/logo.png`;
    site.set(trustWallet, image("image/png"));

    expect(await icons.get("ethereum", PEPE)).toEqual({ type: "image/png", body: PNG });
    expect(hits).toEqual([trustWallet]);
    const meta = JSON.parse(readFileSync(join(dir, "icons", `ethereum_${PEPE}.bin.json`), "utf8"));
    expect(meta).toEqual({ type: "image/png", url: `https://${trustWallet}` });
  });

  it("serves a cached icon from disk, also after a restart, without the network", async () => {
    seed("ethereum", PEPE, "PEPE", "https://cdn.test/pepe.png");
    site.set("cdn.test/pepe.png", image("image/gif"));

    expect(await icons.get("ethereum", PEPE)).toEqual({ type: "image/gif", body: PNG });
    expect(await icons.get("ethereum", PEPE)).toEqual({ type: "image/gif", body: PNG });
    expect(await new IconService(dir, store).get("ethereum", PEPE)).toEqual({ type: "image/gif", body: PNG });
    expect(hits).toEqual(["cdn.test/pepe.png"]);
  });

  it("remembers a miss for a day, then asks again", async () => {
    seed("ethereum", PEPE, "PEPE", "https://cdn.test/pepe.png");
    expect(await icons.get("ethereum", PEPE)).toBeNull();
    const firstRound = hits.length;
    expect(firstRound).toBeGreaterThan(0);

    expect(await icons.get("ethereum", PEPE)).toBeNull();
    expect(hits).toHaveLength(firstRound);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 24 * 3600_000 + 60_000);
    expect(await icons.get("ethereum", PEPE)).toBeNull();
    expect(hits).toHaveLength(2 * firstRound);
  });

  it("downloads once for concurrent requests of the same icon", async () => {
    seed("ethereum", PEPE, "PEPE", "https://cdn.test/pepe.png");
    site.set("cdn.test/pepe.png", image("image/png"));

    const [a, b] = await Promise.all([icons.get("ethereum", PEPE), icons.get("ethereum", PEPE)]);
    expect(a).toEqual({ type: "image/png", body: PNG });
    expect(b).toEqual(a);
    expect(hits).toEqual(["cdn.test/pepe.png"]);
  });

  it("keeps its files inside the icons directory whatever the asset string", async () => {
    expect(await icons.get("mock", "../../../escape")).toBeNull();
    expect(readdirSync(dir)).toEqual(["icons"]);
    expect(readdirSync(join(dir, "icons"))).toEqual(["mock_escape.miss"]);
  });
});

// ---------------- the route that serves them ----------------

describe("GET /api/tokens/:chain/:address/icon", () => {
  it("serves a fetched SVG as an image under a policy that forbids scripts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-icon-route-"));
    const app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    const api = await buildServer(app);
    try {
      const token = "0x00000000000000000000000000000000000000f6";
      app.store.upsertTokenSeed({
        chain: "mock",
        address: token,
        symbol: "SVGX",
        name: "Scripted logo",
        decimals: 18,
        logoUrl: "https://cdn.test/logo.svg",
        source: "test",
        verified: false,
        tags: [],
      });
      host("cdn.test", [PUBLIC]);
      const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("/api/vault")</script></svg>`);
      site.set("cdn.test/logo.svg", image("image/svg+xml; charset=utf-8", svg));

      const res = await api.inject({ method: "GET", url: `/api/tokens/mock/${token}/icon` });
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.equals(svg)).toBe(true);
      expect(res.headers["content-type"]).toBe("image/svg+xml");
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      const policy = String(res.headers["content-security-policy"]).split(/;\s*/);
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("sandbox");
      expect(policy.some((d) => d.startsWith("script-src"))).toBe(false);
    } finally {
      await api.close();
      app.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
