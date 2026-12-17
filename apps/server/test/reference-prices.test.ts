import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Token } from "@diversify/shared";
import { openDb } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";
import { fetchXStockReferencePrice, readXStockPrice } from "../src/tokens/providers/xstocks.ts";
import {
  MAX_CONFIDENCE_PCT,
  MAX_DIVERGENCE_PCT,
  PythReference,
  ReferencePriceService,
  type ReferenceProvider,
  XStocksReference,
} from "../src/tokens/reference-prices.ts";

/**
 * The reference price service decides whether a buy of a tokenized stock has a price to be checked against. Every rule is
 * deterministic for the same quotes and clock, so each is pinned here with scripted sources.
 */

const SESSION = Date.parse("2026-12-16T15:00:00Z"); // Wednesday 10:00 New York
const SATURDAY = Date.parse("2026-12-19T15:00:00Z");
const MIN = 60_000;

let store: Store;
const token: Token = {
  chain: "solana",
  address: "INTUxMint1111111111111111111111111111111111",
  symbol: "INTUx",
  name: "Intuit xStock",
  decimals: 8,
  assetClass: "stock",
  stock: { provider: "xstocks", ticker: "INTU", isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null },
  logoUrl: null,
  sources: [],
  verified: true,
  favorite: false,
  tags: [],
  market: null,
  risk: null,
  rank: null,
  updatedAt: new Date(SESSION).toISOString(),
} as unknown as Token;

type Answer = { price: number; quoteTime?: number | null; conf?: number | null } | null | Error;
/** A source that answers from a script: a quote, null (no price right now) or an error. */
function scripted(id: string, answers: Answer[] | (() => Answer)): ReferenceProvider & { calls: number } {
  const p = {
    id,
    label: id,
    configured: true,
    calls: 0,
    supports: () => true,
    async fetch() {
      p.calls++;
      const a = typeof answers === "function" ? answers() : answers.shift();
      if (a instanceof Error) throw a;
      if (!a) return null;
      return { priceUsd: a.price, quoteTime: a.quoteTime ?? null, confidencePct: a.conf ?? null };
    },
  };
  return p;
}

let now = SESSION;
const service = (...providers: ReferenceProvider[]) => new ReferencePriceService(store, providers, { now: () => now, random: () => 0.5 });

beforeEach(() => {
  store = new Store(openDb(":memory:"));
  now = SESSION;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("xStocks price API", () => {
  it("reads {quote: null} as 'no price right now', not as a broken answer", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ quote: null }));
    const errors: string[] = [];
    expect(await readXStockPrice("INTUx", { onError: (e) => errors.push(e) })).toEqual({ ok: true, quote: null });
    expect(await fetchXStockReferencePrice("INTUx")).toBeNull();
    expect(errors).toEqual([]);
  });

  it("still refuses a zero or negative quote and reports a failure as one", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ quote: 0 }));
    expect((await readXStockPrice("INTUx")).ok).toBe(false);
    vi.stubGlobal("fetch", async () => new Response("down", { status: 503 }));
    expect(await readXStockPrice("INTUx")).toMatchObject({ ok: false });
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    expect(await readXStockPrice("INTUx")).toEqual({ ok: true, quote: null });
  });
});

describe("ReferencePriceService", () => {
  it("uses the issuer's quote during the session; it has no quote time, so its fetch time is what ages", async () => {
    const r = await service(scripted("issuer", [{ price: 600 }])).check(token);
    expect(r).toMatchObject({ ok: true, quote: { priceUsd: 600, source: "issuer", quoteTime: null, fetchedAt: SESSION } });
  });

  it("falls back to the second source when the first is down, and back again when it recovers", async () => {
    const issuer = scripted("issuer", [new Error("HTTP 503"), { price: 601 }]);
    const pyth = scripted("pyth", [
      { price: 600, quoteTime: SESSION - 2_000, conf: 0.2 },
      { price: 600.5, quoteTime: now, conf: 0.2 },
    ]);
    const svc = service(issuer, pyth);
    expect(await svc.check(token)).toMatchObject({ ok: true, quote: { source: "pyth", priceUsd: 600, quoteTime: SESSION - 2_000 } });
    now += 2 * MIN; // past the one-minute cache
    const r = await svc.check(token);
    expect(r).toMatchObject({ ok: true, quote: { source: "issuer", priceUsd: 601 } });
    expect(r.ok && r.others.map((q) => q.source)).toEqual(["pyth"]);
  });

  it("keeps the last good price when a source answers null, and uses it while it is current", async () => {
    const svc = service(scripted("issuer", [{ price: 600 }, null, null]));
    expect((await svc.check(token)).ok).toBe(true);
    now += 2 * MIN;
    expect(await svc.check(token)).toMatchObject({ ok: true, quote: { priceUsd: 600, fetchedAt: SESSION } });
    expect(store.getToken).toBeDefined();
    // Five minutes after it was fetched it no longer stands for the price now: no reference, but the stored one is still there.
    now = SESSION + 6 * MIN;
    expect(await svc.check(token)).toMatchObject({ ok: false, code: "no_reference_price" });
    expect(store.getKv<{ priceUsd: number }>(`refprice:${token.chain}:${token.address}`)?.priceUsd).toBe(600);
  });

  it("outside the session the last close is not a current price: wait for the open", async () => {
    now = SATURDAY;
    const r = await service(scripted("issuer", [{ price: 600 }])).check(token);
    expect(r).toMatchObject({ ok: false, code: "session_closed" });
    expect(!r.ok && r.untilMs).toBe(Date.parse("2026-12-21T14:30:00Z")); // Monday's open
  });

  it("an untimed quote from a source that prices extended hours is current in pre-market and after-hours, not at night", async () => {
    const PRE = Date.parse("2026-12-16T11:00:00Z"); // Wednesday 06:00 New York
    const POST = Date.parse("2026-12-16T22:00:00Z"); // 17:00
    const NIGHT = Date.parse("2026-12-17T03:00:00Z"); // 22:00
    const extended = () => ({ ...scripted("issuer", () => ({ price: 600 })), extendedHours: true });
    for (const moment of [PRE, POST]) {
      now = moment;
      expect(await service(extended()).check(token, { policy: "EXTENDED_HOURS" })).toMatchObject({
        ok: true,
        quote: { source: "issuer", priceUsd: 600, quoteTime: null, fetchedAt: moment },
      });
      // A source that doesn't price these hours still gives only its last close.
      expect(await service(scripted("regular", () => ({ price: 600 }))).check(token)).toMatchObject({ ok: false, code: "session_closed" });
    }
    now = NIGHT;
    expect(await service(extended()).check(token, { policy: "EXTENDED_HOURS" })).toMatchObject({ ok: false, code: "session_closed" });
  });

  it("the issuer API is an extended-hours source", () => {
    expect(service(scripted("a", [])).hasExtendedSource()).toBe(false);
    expect(new XStocksReference().extendedHours).toBe(true);
  });

  it("outside the session a source that sets a current quote time is still used", async () => {
    now = SATURDAY;
    const r = await service(scripted("overnight", [{ price: 600, quoteTime: SATURDAY - 30_000, conf: 0.1 }])).check(token);
    expect(r).toMatchObject({ ok: true, quote: { source: "overnight" } });
  });

  it("a quote set more than five minutes ago is stale, whenever it was fetched", async () => {
    const r = await service(scripted("pyth", [{ price: 600, quoteTime: SESSION - 6 * MIN, conf: 0.1 }])).check(token);
    expect(r).toMatchObject({ ok: false, code: "no_reference_price" });
  });

  it(`two current sources more than ${MAX_DIVERGENCE_PCT}% apart: no reference, with both prices in the reason`, async () => {
    const r = await service(scripted("issuer", [{ price: 600 }]), scripted("pyth", [{ price: 630, quoteTime: SESSION, conf: 0.1 }])).check(token);
    expect(r).toMatchObject({ ok: false, code: "diverged" });
    expect(!r.ok && r.reason).toMatch(/issuer \$600\.00, pyth \$630\.00/);
    const close = await service(scripted("issuer", [{ price: 600 }]), scripted("pyth", [{ price: 606, quoteTime: SESSION, conf: 0.1 }])).check(token);
    expect(close.ok).toBe(true);
  });

  it(`a quote whose confidence interval is over ${MAX_CONFIDENCE_PCT}% of the price is not used`, async () => {
    const r = await service(scripted("pyth", [{ price: 600, quoteTime: SESSION, conf: 1.5 }])).check(token);
    expect(r).toMatchObject({ ok: false, code: "no_reference_price" });
  });

  it("a failing source is skipped after three failures in a row for a growing wait, and tried again afterwards", async () => {
    const issuer = scripted("issuer", () => new Error("HTTP 503"));
    const svc = service(issuer);
    for (let i = 0; i < 3; i++) {
      now += 2 * MIN;
      await svc.check(token);
    }
    expect(issuer.calls).toBe(3);
    expect(svc.status()[0]).toMatchObject({ state: "open", consecutiveFailures: 3, lastError: "HTTP 503" });
    now += 10_000;
    await svc.check(token);
    expect(issuer.calls).toBe(3); // skipped while open (30 s)
    now += 60_000;
    await svc.check(token);
    expect(issuer.calls).toBe(4);
    expect(svc.status()[0]!.state).toBe("open"); // a fourth failure: open again, longer
  });

  it("answers from a one-minute cache: one request per source per token, not one per buy", async () => {
    const issuer = scripted("issuer", () => ({ price: 600 }));
    const svc = service(issuer);
    for (let i = 0; i < 5; i++) await svc.check(token);
    expect(issuer.calls).toBe(1);
  });
});

describe("Pyth (Hermes)", () => {
  it("is not configured, and never called, without an API key", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const pyth = new PythReference({});
    expect(pyth.configured).toBe(false);
    expect(pyth.supports(token)).toBe(false);
    expect(await pyth.fetch(token)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("finds the share's own equity feed (never the token's), sends the key as a bearer token and scales the price", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
      if (url.includes("/v2/price_feeds")) {
        return Response.json([
          { id: "aa", attributes: { symbol: "Crypto.INTUX/USD" } },
          { id: "bb", attributes: { symbol: "Equity.US.INTU/USD" } },
        ]);
      }
      return Response.json({ parsed: [{ id: "bb", price: { price: "60123456", conf: "12345", expo: -5, publish_time: 1_797_000_000 } }] });
    });
    const q = await new PythReference({ apiKey: "k", baseUrl: "https://hermes.example/hermes" }).fetch(token);
    expect(q).toEqual({ priceUsd: 601.23456, quoteTime: 1_797_000_000_000, confidencePct: expect.closeTo((0.12345 / 601.23456) * 100, 12) });
    expect(seen.map((s) => s.auth)).toEqual(["Bearer k", "Bearer k"]);
    expect(seen[1]!.url).toContain("ids%5B%5D=bb");
  });
});

describe("closed market policy and corporate actions", () => {
  it("with closedMarket 'last_close' a closed market uses the last quote taken in a session, at most four days old", async () => {
    const issuer = scripted("issuer", [{ price: 600 }, null, null, null]);
    const svc = service(issuer);
    expect((await svc.check(token)).ok).toBe(true); // Wednesday session: stored as the last good quote
    now = SATURDAY;
    expect(await svc.check(token)).toMatchObject({ ok: false, code: "session_closed" }); // the default: wait
    now = SATURDAY + 2 * MIN;
    expect(await svc.check(token, { allowLastClose: true })).toMatchObject({ ok: true, quote: { priceUsd: 600, source: "last_close:issuer" } });
    now = SESSION + 5 * 24 * 3_600_000 - 2 * 3_600_000; // Monday 08:00 in New York, before the open: that close is five days old
    expect(await svc.check(token, { allowLastClose: true })).toMatchObject({ ok: false, code: "session_closed" });
  });

  it("a quote taken outside the session is never a last close", async () => {
    now = SATURDAY;
    const svc = service(scripted("issuer", [null]));
    store.setKv(`refprice:${token.chain}:${token.address}`, {
      priceUsd: 600,
      source: "issuer",
      quoteTime: null,
      fetchedAt: SATURDAY - 60_000,
      confidencePct: null,
    });
    expect(await svc.check(token, { allowLastClose: true })).toMatchObject({ ok: false, code: "session_closed" });
  });

  it("around an announced multiplier change a stock buy waits: the shares per token are unsure", async () => {
    const { TokenCatalog } = await import("../src/tokens/catalog.ts");
    const { EventBus } = await import("../src/engine/events.ts");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SESSION);
    try {
      store.upsertTokenSeed({
        chain: "solana",
        address: token.address,
        symbol: "INTUx",
        name: "Intuit xStock",
        decimals: 8,
        logoUrl: null,
        source: "xstocks",
        verified: true,
        tags: [],
      });
      store.setTokenStock("solana", token.address, token.stock!);
      const activation = Math.floor(SESSION / 1000) + 3600; // in an hour, in seconds
      vi.stubGlobal("fetch", async (input: unknown) => {
        const url = String(input);
        if (url.includes("/price-data")) return Response.json({ quote: 600 });
        if (url.includes("/multiplier"))
          return Response.json({ currentMultiplier: 1, newMultiplier: 1.0123, activationDateTime: activation, reason: "dividend" });
        return new Response("", { status: 404 });
      });
      const catalog = new TokenCatalog(store, {} as never, new EventBus(store));
      expect(await catalog.stockReference("solana", token.address)).toBeNull();
      expect(catalog.referenceFailure("solana", token.address)).toMatchObject({ code: "corporate_action", untilMs: activation * 1000 + 2 * 3_600_000 });
      expect(catalog.referenceFailure("solana", token.address)!.reason).toMatch(/changes the shares per token to 1.0123 .*dividend/);
    } finally {
      vi.useRealTimers();
    }
  });
});
