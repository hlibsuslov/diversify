import { describe, expect, it, vi } from "vitest";
import { NoRouteError } from "../src/chains/evm/errors.ts";
import { JupiterClient, JupiterError } from "../src/chains/solana/jupiter.ts";
import { withWaitMeter } from "../src/lib/wait-meter.ts";
import { RpcPool } from "../src/chains/solana/driver.ts";
import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from "@solana/kit";
import { openDb } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";
import { AssetHealth } from "../src/engine/asset-health.ts";
import { backoffMs, classifyFailure } from "../src/engine/failure.ts";

/** Error classes, per-token availability and RPC endpoint health: the rules that keep one failure from becoming a storm. */

describe("classifyFailure", () => {
  it.each([
    [new JupiterError("x", 400, "TOKEN_NOT_TRADABLE"), { class: "asset", code: "not_tradable", retryable: false }],
    [new JupiterError("x", 400, "NO_ROUTES_FOUND"), { class: "asset", code: "no_route", retryable: false }],
    [new JupiterError("x", 400, "COULD_NOT_FIND_ANY_ROUTE"), { class: "asset", code: "no_route", retryable: false }],
    [new JupiterError("x", 400, null), { class: "asset", code: "quote_rejected", retryable: false }],
    [new JupiterError("x", 429, null), { class: "infrastructure", code: "rate_limited", retryable: true }],
    [new JupiterError("x", 500, null), { class: "infrastructure", code: "aggregator_unavailable", retryable: true }],
    [new JupiterError("timeout", null, null), { class: "infrastructure", code: "aggregator_unavailable", retryable: true }],
    [new NoRouteError("no pool"), { class: "asset", code: "no_route", retryable: false }],
    [new Error("fetch failed: ECONNRESET"), { class: "infrastructure", code: "unreachable", retryable: true }],
    [new Error("HTTP error (429): Too Many Requests"), { class: "infrastructure", code: "rate_limited", retryable: true }],
    // The SDK's own HTTP error, read from its fields (its text in production is "Solana error #8100002; Decode this error ...").
    [
      new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers({ "retry-after": "7" }), message: "Too Many Requests", statusCode: 429 }),
      { class: "infrastructure", code: "rate_limited", retryable: true },
    ],
    [
      new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: "Forbidden", statusCode: 403 }),
      { class: "infrastructure", code: "forbidden", retryable: true },
    ],
    [new Error("something odd"), { class: "transient", code: "error", retryable: true }],
  ])("%s", (err, expected) => {
    expect(classifyFailure(err)).toEqual(expected);
  });
});

describe("backoffMs", () => {
  it("doubles from the base, stops at the cap, and spreads by the jitter", () => {
    const mid = () => 0.5;
    expect([1, 2, 3, 4, 10].map((n) => backoffMs(1_000, n, 5_000, 0.2, mid))).toEqual([1_000, 2_000, 4_000, 5_000, 5_000]);
    expect(backoffMs(1_000, 1, 5_000, 0.2, () => 0)).toBe(800);
    expect(backoffMs(1_000, 1, 5_000, 0.2, () => 1)).toBe(1_200);
  });
});

describe("AssetHealth", () => {
  const H = 3_600_000;
  it("sets a token aside with a growing wait, holds it there, and clears it with a confirmed buy", () => {
    const health = new AssetHealth(new Store(openDb(":memory:")), () => 0.5);
    const t0 = 1_000_000_000_000;
    const fail = (at: number) => health.recordFailure("solana", "INTU", { code: "not_tradable", class: "asset", reason: "TOKEN_NOT_TRADABLE" }, at);
    expect(fail(t0)).toMatchObject({ failures: 1, nextCheckAt: t0 + H });
    expect(health.blocked("solana", "INTU", t0 + H - 1)).not.toBeNull();
    expect(health.blocked("solana", "INTU", t0 + H)).toBeNull(); // due for its next check
    // A failure while it is still set aside (a buy planned before) doesn't double the wait again.
    expect(fail(t0 + 10)).toMatchObject({ failures: 1, nextCheckAt: t0 + H });
    expect(fail(t0 + H)).toMatchObject({ failures: 2, nextCheckAt: t0 + 3 * H });
    expect(fail(t0 + 3 * H)).toMatchObject({ failures: 3, nextCheckAt: t0 + 7 * H });
    let at = t0 + 7 * H;
    for (let i = 0; i < 10; i++) at = fail(at).nextCheckAt;
    expect(fail(at).nextCheckAt - at).toBe(24 * H); // capped at a day
    health.recordSuccess("solana", "INTU", at + 1);
    expect(health.get("solana", "INTU")).toMatchObject({ state: "available", failures: 0, nextCheckAt: 0 });
    expect(health.blocked("solana", "INTU", at + 2)).toBeNull();
  });

  it("a wait with a known end (the next market open) is used as it is", () => {
    const health = new AssetHealth(new Store(openDb(":memory:")), () => 0.5);
    const row = health.recordFailure("solana", "AAPL", { code: "session_closed", class: "market", reason: "closed", untilMs: 5_000 }, 1_000);
    expect(row.nextCheckAt).toBe(5_000);
  });
});

describe("RpcPool", () => {
  type Reply = { result?: unknown; error?: { code: number; message: string } } | Error;
  /** Endpoints that answer from a script; each call is recorded. */
  function pool(scripts: Record<string, () => Reply>) {
    const calls: string[] = [];
    const p = new RpcPool(Object.keys(scripts), {
      random: () => 0.5,
      retryBaseMs: 0,
      minIntervalMs: 0,
      create: (url) =>
        (async () => {
          calls.push(url);
          const r = scripts[url]!();
          if (r instanceof Error) throw r;
          return r;
        }) as never,
    });
    const send = () => p.transport({ payload: { method: "getHealth" } } as never) as Promise<Reply>;
    return { p, calls, send };
  }

  it("retries a failed request on the next endpoint and counts the failure against the first", async () => {
    const { p, calls, send } = pool({
      "https://a.example/?api-key=SECRET": () => new Error("HTTP error (429) at https://a.example/?api-key=SECRET"),
      "https://b.example/": () => ({ result: "ok" }),
    });
    expect(await send()).toEqual({ result: "ok" });
    expect(calls).toEqual(["https://a.example/?api-key=SECRET", "https://b.example/"]);
    const [a, b] = p.status("solana");
    expect(a).toMatchObject({ label: "a.example", state: "degraded", consecutiveFailures: 1 });
    // No API key leaves through the status: the label and the error show the host only.
    expect(JSON.stringify(p.status("solana"))).not.toContain("SECRET");
    expect(b).toMatchObject({ state: "healthy", consecutiveFailures: 0 });
  });

  it("skips an endpoint after three failures in a row, and still uses it when every other one is skipped too", async () => {
    let bDown = false;
    const { p, calls, send } = pool({
      "https://a.example/": () => new Error("ECONNRESET"),
      "https://b.example/": () => (bDown ? new Error("ECONNRESET") : { result: "ok" }),
    });
    // Round-robin: every other request starts at a, and fails over to b.
    for (let i = 0; i < 10 && p.status("solana")[0]!.state !== "open"; i++) await send();
    expect(p.status("solana")[0]).toMatchObject({ state: "open", consecutiveFailures: 3 });
    calls.length = 0;
    await send();
    await send();
    expect(calls).toEqual(["https://b.example/", "https://b.example/"]); // a's circuit is open
    bDown = true;
    await expect(send()).rejects.toThrow(/ECONNRESET/);
    await expect(send()).rejects.toThrow(/ECONNRESET/);
    await expect(send()).rejects.toThrow(/ECONNRESET/);
    calls.length = 0;
    await expect(send()).rejects.toThrow();
    expect(calls).toHaveLength(6); // both open: both still tried, three rounds, never a refusal without asking
  });

  it("a JSON-RPC refusal (rate limit, method not served) moves on; a real JSON-RPC answer comes back as it is", async () => {
    const { calls, send } = pool({
      "https://a.example/": () => ({ error: { code: -32005, message: "rate limit" } }),
      "https://b.example/": () => ({ error: { code: -32602, message: "invalid params" } }),
    });
    expect(await send()).toEqual({ error: { code: -32602, message: "invalid params" } });
    expect(calls).toEqual(["https://a.example/", "https://b.example/"]);
  });
});

describe("redactSecrets", () => {
  it("cuts URLs to their host and masks bearer tokens and key parameters", async () => {
    const { redactSecrets } = await import("../src/lib/redact.ts");
    expect(redactSecrets("HTTP request failed. URL: https://mainnet.helius-rpc.com/?api-key=abc123 Status: 429")).toBe(
      "HTTP request failed. URL: mainnet.helius-rpc.com Status: 429",
    );
    expect(redactSecrets("https://eth.example/v2/SECRETKEYINPATH failed")).toBe("eth.example failed");
    expect(redactSecrets("Authorization: Bearer sk_live_123 refused; retry with api_key=zzz")).toBe(
      "Authorization: Bearer [redacted] refused; retry with api_key=[redacted]",
    );
  });
});

describe("RpcPool retries and pacing", () => {
  it("retries a round when every endpoint refused (429, -32020), a bounded number of times, then succeeds", async () => {
    let n = 0;
    const calls: number[] = [];
    const p = new RpcPool(["https://a.example/"], {
      random: () => 0.5,
      retryBaseMs: 1,
      minIntervalMs: 0,
      create: () =>
        (async () => {
          calls.push(Date.now());
          n++;
          // The real transport reads whole numbers as bigint.
          return n < 3 ? { error: { code: -32020n, message: "server is busy" } } : { result: "ok" };
        }) as never,
    });
    expect(await p.transport({ payload: {} } as never)).toEqual({ result: "ok" });
    expect(n).toBe(3);
  });

  it("takes -32020 that says a transaction is not found for the node's answer, not for a refusal", async () => {
    let n = 0;
    const answer = { error: { code: -32020n, message: "Transaction 5x not found" } };
    const p = new RpcPool(["https://a.example/", "https://b.example/"], {
      retryBaseMs: 0,
      minIntervalMs: 0,
      create: () => (async () => (n++, answer)) as never,
    });
    expect(await p.transport({ payload: {} } as never)).toEqual(answer);
    expect(n).toBe(1);
  });

  it("gives up after its rounds with the last refusal: the caller's own retry schedule takes over", async () => {
    let n = 0;
    const p = new RpcPool(["https://a.example/"], {
      retryBaseMs: 0,
      minIntervalMs: 0,
      create: () =>
        (async () => {
          n++;
          return { error: { code: 429, message: "Too many requests" } };
        }) as never,
    });
    expect(await p.transport({ payload: {} } as never)).toEqual({ error: { code: 429, message: "Too many requests" } });
    expect(n).toBe(3);
  });

  it("spaces requests to one endpoint: a burst is paced instead of fired at once", async () => {
    const starts: number[] = [];
    const p = new RpcPool(["https://a.example/"], {
      minIntervalMs: 30,
      create: () =>
        (async () => {
          starts.push(Date.now());
          return { result: 1 };
        }) as never,
    });
    await Promise.all(Array.from({ length: 4 }, () => p.transport({ payload: {} } as never)));
    expect(starts[3]! - starts[0]!).toBeGreaterThanOrEqual(80);
  });
});

describe("createPacer", () => {
  it("spaces calls, and a clock that went back doesn't make callers wait for the old slots", async () => {
    const { createPacer } = await import("../src/tokens/providers/http.ts");
    const pace = createPacer();
    const real = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      await pace(100); // slot at 1_000_000
      now += 60_000; // a minute later...
      await pace(100);
      now -= 3_600_000; // ...then the clock is set back an hour
      const t0 = real();
      await pace(100);
      expect(real() - t0).toBeLessThan(50); // not an hour's wait
    } finally {
      Date.now = real;
    }
  });
});

describe("RpcPool pacing and the clock", () => {
  it("a clock set back doesn't stall requests behind the old slots", async () => {
    const real = Date.now;
    let now = 5_000_000;
    Date.now = () => now;
    try {
      const p = new RpcPool(["https://a.example/"], { minIntervalMs: 50, create: () => (async () => ({ result: 1 })) as never });
      await p.transport({ payload: {} } as never);
      now += 600_000;
      await p.transport({ payload: {} } as never);
      now -= 3_600_000;
      const t0 = real();
      await p.transport({ payload: {} } as never);
      expect(real() - t0).toBeLessThan(40);
    } finally {
      Date.now = real;
    }
  });
});

describe("RpcPool: 429, 403 and priorities (the GOOGLx withdrawal incident)", () => {
  const httpError = (statusCode: number, headers: Record<string, string> = {}) =>
    new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(headers), message: "x", statusCode });

  it("a 429 puts the endpoint on the provider's Retry-After; the next requests go to another one meanwhile", async () => {
    const calls: string[] = [];
    let aLimited = true;
    const p = new RpcPool(["https://a.example/", "https://b.example/"], {
      random: () => 0.5,
      retryBaseMs: 0,
      minIntervalMs: 0,
      create: (url) =>
        (async () => {
          calls.push(url);
          if (url.startsWith("https://a") && aLimited) throw httpError(429, { "retry-after": "60" });
          return { result: url };
        }) as never,
    });
    const send = () => p.transport({ payload: { method: "getBalance" } } as never);
    await send(); // a (429) then b
    aLimited = false;
    calls.length = 0;
    for (let i = 0; i < 4; i++) await send();
    expect(calls.every((u) => u.startsWith("https://b"))).toBe(true); // a waits its 60 s, not asked again
    const [a] = p.status("solana");
    expect(a).toMatchObject({ condition: "rate_limited", capabilities: { read: "rate_limited" } });
    expect(Date.parse(a!.rateLimitedUntil!) - Date.now()).toBeGreaterThan(55_000);
  });

  it("a 403 is not repeated on that endpoint for that method; when every endpoint denies it, the request fails at once", async () => {
    let calls = 0;
    const p = new RpcPool(["https://a.example/"], {
      retryBaseMs: 0,
      minIntervalMs: 0,
      create: () =>
        (async (config: { payload: { method: string } }) => {
          calls++;
          if (config.payload.method === "getSignaturesForAddress") throw httpError(403);
          return { result: 1 };
        }) as never,
    });
    const history = () => p.transport({ payload: { method: "getSignaturesForAddress" } } as never);
    await expect(history()).rejects.toMatchObject({ context: { statusCode: 403 } });
    expect(calls).toBe(1); // no three rounds of the same forbidden request
    await expect(history()).rejects.toBeDefined();
    expect(calls).toBe(1); // denied: not asked again
    // Other methods of the same endpoint still work, and its status says what is denied.
    expect(await p.transport({ payload: { method: "getBalance" } } as never)).toEqual({ result: 1 });
    expect(p.status("solana")[0]).toMatchObject({
      condition: "access_denied",
      deniedMethods: ["getSignaturesForAddress"],
      capabilities: { history: "access_denied", read: "ok" },
    });
  });

  it("a background request waiting for an endpoint lets the urgent ones go first (and never waits for ever)", async () => {
    const { withRpcPriority } = await import("../src/lib/rpc-priority.ts");
    const order: string[] = [];
    const p = new RpcPool(["https://a.example/"], {
      minIntervalMs: 20,
      create: () =>
        (async (config: { payload: { method: string } }) => {
          order.push(config.payload.method);
          return { result: 1 };
        }) as never,
    });
    const send = (method: string) => p.transport({ payload: { method } } as never);
    // Fill the queue with urgent requests, then a background one asks while they wait.
    const urgent = [send("u1"), send("u2"), send("u3")];
    const background = withRpcPriority(2, () => send("scan"));
    await Promise.all([...urgent, background]);
    expect(order.indexOf("scan")).toBe(3);
  });

  describe("an endpoint that rate limited is asked less often by background work (a 20-token wallet's scan tripped the limit for the sends too)", () => {
    const burst = async (p: RpcPool, count: number, priority: 0 | 2) => {
      const { withRpcPriority } = await import("../src/lib/rpc-priority.ts");
      await Promise.all(
        Array.from({ length: count }, () => withRpcPriority(priority, () => p.transport({ payload: { method: "getSignaturesForAddress" } } as never))),
      );
    };
    const pool = (starts: number[], limitFirst: boolean, backgroundPaceMs?: number) => {
      let limited = limitFirst;
      return new RpcPool(["https://a.example/"], {
        random: () => 0.5,
        retryBaseMs: 0,
        minIntervalMs: 0,
        backgroundGapMs: 60,
        ...(backgroundPaceMs === undefined ? {} : { backgroundPaceMs }),
        create: () =>
          (async () => {
            if (limited) {
              limited = false;
              throw httpError(429, { "retry-after": "0" });
            }
            starts.push(Date.now());
            return { result: 1 };
          }) as never,
      });
    };

    it("background requests are spaced out after a 429, urgent ones are not held back", async () => {
      const starts: number[] = [];
      const p = pool(starts, true);
      await burst(p, 1, 0); // takes the 429 and goes through on the retry
      starts.length = 0;
      await burst(p, 4, 2);
      expect(starts[3]! - starts[0]!).toBeGreaterThanOrEqual(150); // 3 gaps of 60 ms
      starts.length = 0;
      await burst(p, 4, 0);
      expect(starts[3]! - starts[0]!).toBeLessThan(40);
    });

    it("a pool given a pace for background work keeps it before any limit, and never holds urgent requests to it", async () => {
      const starts: number[] = [];
      const p = pool(starts, false, 40);
      await burst(p, 4, 2);
      expect(starts[3]! - starts[0]!).toBeGreaterThanOrEqual(100); // 3 gaps of 40 ms
      starts.length = 0;
      await burst(p, 4, 0);
      expect(starts[3]! - starts[0]!).toBeLessThan(40);
    });

    it("an endpoint that never limited is not slowed down", async () => {
      const starts: number[] = [];
      const p = pool(starts, false);
      await burst(p, 6, 2);
      expect(starts[5]! - starts[0]!).toBeLessThan(100); // a gap of 60 ms would take 300
    });

    it("the memory of a rate limit fades: later background requests are paced as before", async () => {
      const starts: number[] = [];
      const p = pool(starts, true);
      await burst(p, 1, 0);
      const real = Date.now;
      Date.now = () => real() + 6 * 60_000;
      try {
        starts.length = 0;
        await burst(p, 4, 2);
        expect(starts[3]! - starts[0]!).toBeLessThan(100); // 3 gaps of 60 ms would take 180
      } finally {
        Date.now = real;
      }
    });
  });
});

describe("normalizeError", () => {
  it("reads the SDK's HTTP error from its fields and never passes on its 'npx … decode' text", async () => {
    const { normalizeError } = await import("../src/lib/errors.ts");
    const { errorMessage } = await import("../src/chains/registry.ts");
    const limited = new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
      headers: new Headers({ "retry-after": "30" }),
      message: "Too Many Requests",
      statusCode: 429,
    });
    expect(normalizeError(limited)).toMatchObject({ code: "RPC_RATE_LIMITED", httpStatus: 429, retryable: true, retryAfterSeconds: 30 });
    const denied = new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: "Forbidden", statusCode: 403 });
    expect(normalizeError(denied)).toMatchObject({ code: "RPC_FORBIDDEN", retryable: false });
    for (const e of [limited, denied]) expect(errorMessage(e)).not.toMatch(/npx|decode|#8100002/i);
    expect(errorMessage(new Error("Solana error #8100002; Decode this error by running `npx @solana/errors decode -- 8100002 'AAA='`"))).toBe(
      "Solana error #8100002",
    );
  });
});

describe("waits reported to the step that pays them (buy timing)", () => {
  it("RpcPool: retry rounds after a refusal are reported as RPC waits", async () => {
    let n = 0;
    const p = new RpcPool(["https://a.example/"], {
      random: () => 0.5,
      retryBaseMs: 20,
      minIntervalMs: 0,
      create: () =>
        (async () => {
          n++;
          return n < 2 ? { error: { code: 429, message: "Too many requests" } } : { result: "ok" };
        }) as never,
    });
    const waits: [string, number][] = [];
    await withWaitMeter(
      (kind, ms) => waits.push([kind, ms]),
      () => p.transport({ payload: {} } as never),
    );
    expect(waits.filter(([k]) => k === "rpcWait").reduce((a, [, ms]) => a + ms, 0)).toBeGreaterThan(0);
  });

  it("Jupiter: the gap kept between requests is reported as pacing; nothing is reported outside a step", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    try {
      const jupiter = new JupiterClient({ minIntervalMs: 40 });
      const quote = () => jupiter.quote({ inputMint: "a", outputMint: "b", amount: 1n, slippageBps: 50 }).catch(() => null);
      await quote(); // outside any step: no listener, nothing to report to
      const waits: [string, number][] = [];
      await withWaitMeter((kind, ms) => waits.push([kind, ms]), quote);
      expect(waits).toHaveLength(1);
      expect(waits[0]![0]).toBe("pacing");
      expect(waits[0]![1]).toBeGreaterThanOrEqual(20);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
