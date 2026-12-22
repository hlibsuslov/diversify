/** "Where it went": one line per thing that happened and chain, and what a waiting share still needs. */
import { describe, expect, it } from "vitest";
import type { DepositPart, Strategy } from "@diversify/shared";
import { gistOf, splitLines, summaryItems, waitingFor } from "../src/features/activity/split-model.ts";

const part = (chain: DepositPart["chain"], usd: number | null, status: DepositPart["status"], reason: string | null = null): DepositPart => ({
  chain,
  usd,
  status,
  reason,
  amount: "1",
  nextAt: null,
});

describe("splitLines", () => {
  it("buys, returns, cash and set-aside merge over chains; waiting and moving stay chain by chain", () => {
    const lines = splitLines([
      part("solana", 3.5, "bought"),
      part("bsc", 0.04, "bought"),
      part("solana", 0.1, "cash"),
      part("bsc", 0.9, "held"),
      part("ethereum", 0.5, "held"),
    ]);
    expect(lines.map((l) => [l.status, l.chains, l.usd])).toEqual([
      ["bought", ["solana", "bsc"], 3.54],
      ["held", ["bsc"], 0.9],
      ["held", ["ethereum"], 0.5],
      ["cash", ["solana"], 0.1],
    ]);
  });

  it("twelve parts of cents are one line", () => {
    const lines = splitLines(Array.from({ length: 12 }, () => part("solana", 0.04, "bought")));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.usd).toBe(0.48);
  });

  it("what needs the owner comes first; an unpriced part leaves the sum unknown", () => {
    const lines = splitLines([part("solana", 1, "bought"), part("bsc", 2, "stopped"), part("solana", null, "cash")]);
    expect(lines[0]!.status).toBe("stopped");
    expect(lines.at(-1)!.usd).toBeNull();
  });
});

describe("waitingFor", () => {
  const strategy = (owed: { coin: "USDT" | "USDC"; usd: number; min: number | null }[]) =>
    ({
      state: {
        lanes: [
          { chain: "bsc", owed: owed.map((o) => ({ from: { chain: "solana", coin: o.coin }, toChain: "bsc", usd: o.usd, minTransferUsd: o.min, reason: "" })) },
        ],
      },
    }) as unknown as Strategy;

  it("the sum owed from the deposit's chain, and at least how many more deposits like this one reach it", () => {
    expect(waitingFor(strategy([{ coin: "USDC", usd: 3, min: 5.8 }]), "solana", "bsc", 1.5)).toMatchObject({ wait: { usd: 3 }, moreDeposits: 2 });
  });

  it("no count once it is enough, or when no amount ever moves", () => {
    expect(waitingFor(strategy([{ coin: "USDC", usd: 6, min: 5.8 }]), "solana", "bsc", 1.5)?.moreDeposits).toBeNull();
    expect(waitingFor(strategy([{ coin: "USDC", usd: 3, min: null }]), "solana", "bsc", 1.5)?.moreDeposits).toBeNull();
  });

  it("says nothing when two coins wait apart: the deposit can't be told between them", () => {
    expect(
      waitingFor(
        strategy([
          { coin: "USDC", usd: 3, min: 5.8 },
          { coin: "USDT", usd: 1, min: 5.8 },
        ]),
        "solana",
        "bsc",
        1.5,
      ),
    ).toBeNull();
    expect(waitingFor(undefined, "solana", "bsc", 1.5)).toBeNull();
  });
});

describe("gistOf", () => {
  it("at most three words for one strategy's share: needs you instead of waiting; kept money is not waiting", () => {
    const parts = [part("solana", 3.5, "bought"), part("bsc", 0.9, "held"), part("solana", 0.5, "scheduled"), part("solana", 0.1, "cash")];
    expect(gistOf(parts)).toEqual([
      { kind: "bought", usd: 3.5 },
      { kind: "waiting", usd: 1.4 },
      { kind: "kept", usd: 0.1 },
    ]);
    expect(gistOf([...parts, part("bsc", 2, "stopped")]).map((g) => g.kind)).toEqual(["needsYou", "bought", "waiting"]);
  });
});

describe("a deposit row's second line", () => {
  const summary = { takenUsd: 5, boughtUsd: 3.5, buyingUsd: 0, waitingUsd: 1.5, keptUsd: 0, needsYouUsd: 0, untracedUsd: 0 };

  it("names what was bought and what waits, skipping the empty", () => {
    expect(summaryItems(summary, 5)).toEqual([
      { kind: "bought", usd: 3.5 },
      { kind: "waiting", usd: 1.5 },
    ]);
  });

  it("puts what needs the owner first and keeps buying apart from bought", () => {
    expect(summaryItems({ ...summary, buyingUsd: 1, needsYouUsd: 0.5 }, 5)?.map((x) => x.kind)).toEqual(["needsYou", "buying", "bought"]);
  });

  it("says how much was taken when it is less than arrived, and nothing when no part has an outcome", () => {
    expect(summaryItems({ ...summary, takenUsd: 0.5, boughtUsd: 0.5, waitingUsd: 0 }, 5)?.[0]).toEqual({ kind: "taken", usd: 0.5 });
    expect(summaryItems({ ...summary, boughtUsd: 0, waitingUsd: 0 }, 5)).toBeNull();
  });
});
