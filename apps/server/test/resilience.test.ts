import { describe, expect, it } from "vitest";
import { NoRouteError } from "../src/chains/evm/errors.ts";
import { JupiterError } from "../src/chains/solana/jupiter.ts";
import { RpcPool } from "../src/chains/solana/driver.ts";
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
    [new Error("HTTP error (429): Too Many Requests"), { class: "infrastructure", code: "unreachable", retryable: true }],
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
          return n < 3 ? { error: { code: -32020, message: "server is busy" } } : { result: "ok" };
        }) as never,
    });
    expect(await p.transport({ payload: {} } as never)).toEqual({ result: "ok" });
    expect(n).toBe(3);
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
