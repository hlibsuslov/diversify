import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JupiterClient } from "../../src/chains/solana/jupiter.ts";
import { withRpcPriority } from "../../src/lib/rpc-priority.ts";

/** Jupiter as it answered on 2026-12-22 without a key: windows of 10 s with their own budget per group of endpoints, named in the headers. */

const T0 = Date.parse("2026-12-22T12:00:00.000Z");
interface Seen {
  at: number;
  path: string;
  id: string;
  status: number;
}
let seen: Seen[];

/** `skewMs`: how far Jupiter's clock is ahead of ours. */
function jupiterServer(o: { headers?: boolean; skewMs?: number; refuse?: (n: number) => boolean } = {}) {
  const windows = new Map<string, { until: number; used: number }>();
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    const group = url.pathname.endsWith("/quote") ? "quote" : "other";
    const max = group === "quote" ? 100 : 5;
    const now = Date.now() + (o.skewMs ?? 0);
    let w = windows.get(group);
    if (!w || w.until <= now) {
      w = { until: Math.floor(now / 1000) * 1000 + 10_000, used: 0 };
      windows.set(group, w);
    }
    const refused = o.refuse?.(seen.length) ?? w.used >= max;
    if (!refused) w.used++;
    seen.push({
      at: Date.now() - T0,
      path: group,
      id: url.pathname.endsWith("/swap") ? "build" : (url.searchParams.get("query") ?? ""),
      status: refused ? 429 : 200,
    });
    await new Promise((r) => setTimeout(r, 50));
    const headers: Record<string, string> = { date: new Date(now).toUTCString() };
    if (o.headers !== false)
      Object.assign(headers, {
        "x-ratelimit-current": String(w.used),
        "x-ratelimit-remaining": String(max - w.used),
        "x-ratelimit-reset": String(w.until / 1000),
      });
    const body = group === "quote" ? QUOTE : "[]";
    return new Response(refused ? "{}" : body, { status: refused ? 429 : 200, headers });
  });
}
const QUOTE = JSON.stringify({
  inputMint: "a",
  inAmount: "1",
  outputMint: "b",
  outAmount: "1",
  otherAmountThreshold: "1",
  swapMode: "ExactIn",
  slippageBps: 1,
  priceImpactPct: "0",
  routePlan: [],
});
const quote = (j: JupiterClient) => j.quote({ inputMint: "a", outputMint: "b", amount: 1n, slippageBps: 1 });

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  seen = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Jupiter's own limits", () => {
  for (const skewMs of [0, -45_000, 90_000])
    it(`sends what a window takes at once and the rest in the next, never over it (their clock ${skewMs / 1000} s off)`, async () => {
      jupiterServer({ skewMs });
      const j = new JupiterClient();
      const all = Promise.all(Array.from({ length: 12 }, (_, i) => j.findToken(`t${i}`)));
      await vi.advanceTimersByTimeAsync(40_000);
      await all;
      expect(seen.filter((s) => s.status === 429)).toEqual([]);
      expect(seen[4]!.at).toBeLessThan(500);
      expect(seen[11]!.at).toBeLessThan(25_000);
    });

  it("keeps the groups apart: quotes don't wait for a full window of swaps", async () => {
    jupiterServer();
    const j = new JupiterClient();
    await Promise.all([quote(j), vi.advanceTimersByTimeAsync(100)]); // their limit is known from the first answer
    const tokens = Array.from({ length: 8 }, (_, i) => j.findToken(`t${i}`));
    await vi.advanceTimersByTimeAsync(1_000);
    const before = Date.now() - T0;
    const quotes = Promise.all([quote(j), quote(j), quote(j)]);
    await vi.advanceTimersByTimeAsync(200);
    await quotes;
    expect(
      seen
        .slice(1)
        .filter((s) => s.path === "quote")
        .every((s) => s.at - before < 200),
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    await Promise.all(tokens);
  });

  it("leaves a part of every window for buys while background work asks for more", async () => {
    jupiterServer();
    const j = new JupiterClient();
    const measuring = withRpcPriority(3, () => Promise.all(Array.from({ length: 6 }, (_, i) => j.findToken(`m${i}`))));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(seen).toHaveLength(3);
    const buys = Promise.all([j.findToken("b1"), j.findToken("b2")]);
    await vi.advanceTimersByTimeAsync(100);
    await buys;
    expect(seen.slice(3).map((s) => s.id)).toEqual(["b1", "b2"]);
    await vi.advanceTimersByTimeAsync(20_000);
    await measuring;
    expect(seen.every((s) => s.status === 200)).toBe(true);
  });

  for (const headers of [true, false])
    it(`gives a search its turn while quotes keep coming (${headers ? "limits named" : "a host without the headers"})`, async () => {
      jupiterServer({ headers });
      const j = new JupiterClient();
      const asked: Promise<unknown>[] = [];
      const pump = setInterval(() => asked.push(quote(j)), 500);
      await vi.advanceTimersByTimeAsync(5_000);
      const from = Date.now() - T0;
      asked.push(
        j.findToken("s"),
        withRpcPriority(3, () => j.findToken("m")),
      );
      await vi.advanceTimersByTimeAsync(20_000);
      clearInterval(pump);
      const at = (id: string) => (seen.find((s) => s.id === id)?.at ?? Infinity) - from;
      expect(at("s")).toBeLessThanOrEqual(2_100);
      expect(at("m")).toBeLessThanOrEqual(4_200);
      await vi.advanceTimersByTimeAsync(120_000);
      await Promise.all(asked);
    });

  for (const headers of [true, false])
    it(`builds a trade's swap before searches that came first (${headers ? "limits named" : "a host without the headers"})`, async () => {
      jupiterServer({ headers });
      const j = new JupiterClient();
      const searches = Array.from({ length: 9 }, (_, i) => j.findToken(`t${i}`));
      await vi.advanceTimersByTimeAsync(1_000);
      const before = seen.length;
      const built = j.swap({ quoteResponse: JSON.parse(QUOTE), userPublicKey: "w", priority: { maxLamports: 1, level: "medium" } }).catch(() => null); // only its turn matters: the answer is a search's
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all([...searches, built]);
      expect(seen[before]!.id).toBe("build");
    });

  it("keeps today's fixed gap when the answers name no limit", async () => {
    jupiterServer({ headers: false });
    const j = new JupiterClient();
    const all = Promise.all([j.findToken("a"), j.findToken("b"), j.findToken("c")]);
    await vi.advanceTimersByTimeAsync(5_000);
    await all;
    expect(seen.map((s) => s.at)).toEqual([0, 2_100, 4_200]);
  });

  it("asks a refused request once more when the window is over, and then gives up with the refusal", async () => {
    jupiterServer({ refuse: (n) => n === 0 });
    const j = new JupiterClient();
    const ok = j.findToken("a");
    await vi.advanceTimersByTimeAsync(12_000);
    await expect(ok).resolves.toBeNull();
    expect(seen.map((s) => s.status)).toEqual([429, 200]);

    seen = [];
    jupiterServer({ refuse: () => true, headers: false });
    const never = j.findToken("b");
    const caught = expect(never).rejects.toMatchObject({ status: 429 });
    await vi.advanceTimersByTimeAsync(60_000);
    await caught;
    expect(seen).toHaveLength(2);
  });

  it("backs off longer with each refusal in a row, for everyone in the group", async () => {
    jupiterServer({ refuse: () => true, headers: false });
    const j = new JupiterClient();
    const asked = withRpcPriority(3, () => Promise.all(Array.from({ length: 5 }, (_, i) => j.findToken(`t${i}`).catch(() => null))));
    await vi.advanceTimersByTimeAsync(120_000);
    await asked;
    const gaps = seen.slice(1).map((s, i) => s.at - seen[i]!.at);
    expect(gaps[0]).toBeGreaterThanOrEqual(2_000);
    expect(gaps[2]).toBeGreaterThanOrEqual(8_000);
  });
});
