import { describe, expect, it, vi } from "vitest";
import type { Watchlist, WatchToken } from "@diversify/shared";
import { loadWatchlist, OLD_WATCHLIST_KEY } from "../src/lib/watchlist-move.ts";

const USDC: WatchToken = { chain: "ethereum", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" };
const JUP: WatchToken = { chain: "solana", address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" };

function browser(saved: Record<string, string> = {}) {
  const map = new Map(Object.entries(saved));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}
function server(tokens: WatchToken[]) {
  let list: Watchlist = { tokens };
  return { get: vi.fn(async () => list), add: vi.fn(async (more: WatchToken[]) => (list = { tokens: [...list.tokens, ...more] })) };
}
const saved = (tokens: unknown[]) => JSON.stringify({ v: 1, tokens });

describe("moving the browser's watchlist to the server", () => {
  it("sends the old list once, and forgets it only after the server has it", async () => {
    const [b, s] = [browser({ [OLD_WATCHLIST_KEY]: saved([USDC, { chain: "nope" }, null]) }), server([JUP])];
    expect(await loadWatchlist(() => b, s)).toEqual({ tokens: [JUP, USDC] });
    expect(b.map.size).toBe(0);
    expect(await loadWatchlist(() => b, s)).toEqual({ tokens: [JUP, USDC] });
    expect(s.add).toHaveBeenCalledTimes(1);
  });

  it("brings a list from before the rename too", async () => {
    const [b, s] = [browser({ "accrue-home-watchlist": saved([USDC]) }), server([])];
    expect(await loadWatchlist(() => b, s)).toEqual({ tokens: [USDC] });
    expect(b.map.size).toBe(0);
  });

  it("keeps the browser's copy when the server refuses or can't be reached", async () => {
    const [b, s] = [browser({ [OLD_WATCHLIST_KEY]: saved([USDC]) }), server([])];
    s.add.mockRejectedValueOnce(new Error("offline"));
    await expect(loadWatchlist(() => b, s)).rejects.toThrow("offline");
    expect(b.map.get(OLD_WATCHLIST_KEY)).toBe(saved([USDC]));
  });

  it("a list changed while it was being sent (an older version in another tab) is kept for the next time", async () => {
    const [b, s] = [browser({ [OLD_WATCHLIST_KEY]: saved([USDC]) }), server([])];
    s.add.mockImplementationOnce(async (more) => {
      b.setItem(OLD_WATCHLIST_KEY, saved([USDC, JUP]));
      return { tokens: more };
    });
    await loadWatchlist(() => b, s);
    expect(b.map.get(OLD_WATCHLIST_KEY)).toBe(saved([USDC, JUP]));
  });

  it("damaged text or blocked storage: just the server's list", async () => {
    const s = server([JUP]);
    expect(await loadWatchlist(() => browser({ [OLD_WATCHLIST_KEY]: "{oops" }), s)).toEqual({ tokens: [JUP] });
    const blocked = () => {
      throw new Error("blocked");
    };
    expect(await loadWatchlist(blocked, s)).toEqual({ tokens: [JUP] });
    expect(s.add).not.toHaveBeenCalled();
  });
});
