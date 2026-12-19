import { afterEach, describe, expect, it, vi } from "vitest";
import { JupiterClient } from "../src/chains/solana/jupiter.ts";
import { withRpcPriority } from "../src/lib/rpc-priority.ts";

// Real buys and the liquidity measurer share Jupiter's pace (one request per 2 s without a key): a buy's request never waits
// behind measuring ones that queued before it (ADR 0007).

afterEach(() => vi.unstubAllGlobals());

describe("Jupiter's pace", () => {
  it("lets a buy's request go before background requests that are still waiting, and keeps the spacing", async () => {
    const order: string[] = [];
    const starts: number[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      order.push(new URL(url).searchParams.get("query") ?? "");
      starts.push(Date.now());
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    });
    const jupiter = new JupiterClient({ minIntervalMs: 40 });
    const measuring = ["m1", "m2", "m3"].map((q) => withRpcPriority(3, () => jupiter.findToken(q)));
    await new Promise((r) => setTimeout(r, 5));
    const buy = jupiter.findToken("buy");
    await Promise.all([...measuring, buy]);
    expect(order).toEqual(["m1", "buy", "m2", "m3"]);
    // Four requests 40 ms apart (a few ms of slack: the gap is kept when a turn is handed out, a hair before fetch runs).
    expect(starts.at(-1)! - starts[0]!).toBeGreaterThanOrEqual(3 * 40 - 10);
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
