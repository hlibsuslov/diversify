import { afterEach, describe, expect, it, vi } from "vitest";
import { JupiterClient } from "../src/chains/solana/jupiter.ts";
import { withRpcPriority } from "../src/lib/rpc-priority.ts";

// Real buys and the liquidity measurer share Jupiter's pace (one request per 2 s without a key): a buy's request never waits
// behind measuring ones that queued before it (ADR 0007).

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Jupiter's pace", () => {
  it("lets a buy's request go before background requests that are still waiting, and keeps the spacing", async () => {
    // A controlled clock: on a busy machine real time between two starts says nothing about the pace.
    vi.useFakeTimers();
    const order: string[] = [];
    const starts: number[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      order.push(new URL(url).searchParams.get("query") ?? "");
      starts.push(Date.now());
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    });
    const jupiter = new JupiterClient({ minIntervalMs: 40 });
    const measuring = ["m1", "m2", "m3"].map((q) => withRpcPriority(3, () => jupiter.findToken(q)));
    await vi.advanceTimersByTimeAsync(5);
    const buy = jupiter.findToken("buy");
    await vi.advanceTimersByTimeAsync(200);
    await Promise.all([...measuring, buy]);
    expect(order).toEqual(["m1", "buy", "m2", "m3"]);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(40);
  });

  it("lets a check a person asked for go after a buy's request and before background ones", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      order.push(new URL(url).searchParams.get("query") ?? "");
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    });
    const jupiter = new JupiterClient({ minIntervalMs: 40 });
    const measuring = ["m1", "m2"].map((q) => withRpcPriority(3, () => jupiter.findToken(q)));
    const look = withRpcPriority(2, () => jupiter.findToken("look"));
    const buy = jupiter.findToken("buy");
    await vi.advanceTimersByTimeAsync(200);
    await Promise.all([...measuring, look, buy]);
    expect(order).toEqual(["m1", "buy", "look", "m2"]);
  });

  it("keeps first come, first served among requests of the same kind", async () => {
    const order: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      order.push(new URL(url).searchParams.get("query") ?? "");
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    });
    const jupiter = new JupiterClient({ minIntervalMs: 10 });
    await Promise.all(["a", "b", "c"].map((q) => jupiter.findToken(q)));
    expect(order).toEqual(["a", "b", "c"]);
  });
});
