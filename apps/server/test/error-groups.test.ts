import { describe, expect, it } from "vitest";
import { groupErrors } from "@diversify/shared";

describe("groupErrors", () => {
  it("one group per code, with its count, chains, first and last time and a few distinct texts", () => {
    const groups = groupErrors([
      { code: "DVF-RPC-001", chain: "solana", at: "2026-12-19T10:00:00Z", detail: "HTTP 429" },
      { code: "DVF-BUY-001", chain: "solana", at: "2026-12-19T10:05:00Z", detail: "No routes found" },
      { code: "DVF-RPC-001", chain: "bsc", at: "2026-12-19T09:00:00Z", detail: "HTTP 429" },
      { code: "DVF-RPC-001", chain: "solana", at: "2026-12-19T11:00:00Z", detail: "Too many requests" },
      { code: null, chain: "ethereum", at: "2026-12-19T11:00:00Z", detail: "not a failure" },
    ]);
    expect(groups).toEqual([
      {
        code: "DVF-RPC-001",
        count: 3,
        chains: ["solana", "bsc"],
        firstAt: "2026-12-19T09:00:00Z",
        lastAt: "2026-12-19T11:00:00Z",
        details: ["Too many requests", "HTTP 429"],
      },
      { code: "DVF-BUY-001", count: 1, chains: ["solana"], firstAt: "2026-12-19T10:05:00Z", lastAt: "2026-12-19T10:05:00Z", details: ["No routes found"] },
    ]);
  });

  it("equal counts: the one seen last first; at most three texts; missing times and chains are fine", () => {
    const groups = groupErrors([
      { code: "A", at: "2026-12-19T08:00:00Z" },
      { code: "B", at: "2026-12-19T12:00:00Z", detail: "1" },
      { code: "B", detail: "2" },
      { code: "B", detail: "3" },
      { code: "B", detail: "4" },
      { code: "C" },
      { code: "C" },
      { code: "C" },
      { code: "C" },
    ]);
    expect(groups.map((g) => [g.code, g.count])).toEqual([
      ["B", 4],
      ["C", 4],
      ["A", 1],
    ]);
    expect(groups[0]?.details).toEqual(["1", "2", "3"]);
    expect(groups[1]).toMatchObject({ chains: [], firstAt: null, lastAt: null, details: [] });
  });
});
