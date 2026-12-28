/** Other networks a strategy takes deposits on (ADR 0031): what the form offers, sends and keeps. */
import { describe, expect, it } from "vitest";
import type { Basket, ChainKey, Strategy } from "@diversify/shared";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { depositChoices } from "../src/features/strategies/deposit-chains.tsx";
import { buildInput, draftFromStrategy } from "../src/features/strategies/strategy-draft.ts";
import { sanitizeStrategyDraft, strategyBase } from "../src/features/strategies/strategy-draft-store.ts";

const ALL: ChainKey[] = ["ethereum", "bsc", "solana"];
const basket = (chain: ChainKey, also: ChainKey[] = []): Basket =>
  ({ chain, items: [{ token: "A", weightBps: 1 }, ...also.map((c) => ({ token: "B", weightBps: 1, chain: c }))] }) as unknown as Basket;
const saved = (patch: Partial<Strategy> = {}): Strategy => ({ ...buildStrategies().find((s) => s.chain === "ethereum")!, ...patch });

describe("the networks offered", () => {
  it("are those money moves between, without the strategy's own and those it buys on", () => {
    expect(depositChoices("solana", ALL, [basket("solana")], [])).toEqual(["ethereum", "bsc"]);
    expect(depositChoices("solana", ALL, [basket("solana", ["bsc"])], [])).toEqual(["ethereum"]);
    expect(depositChoices("solana", ["solana", "bsc"], [], [])).toEqual(["bsc"]);
    expect(depositChoices("mock", ALL, [], [])).toEqual([]);
    expect(depositChoices(undefined, ALL, [], [])).toEqual([]);
  });

  it("keep one already chosen, so it can be taken off", () => {
    expect(depositChoices("solana", ["solana"], [basket("solana", ["bsc"])], ["bsc"])).toEqual(["bsc"]);
  });
});

describe("the form", () => {
  it("reads and sends the chosen networks", () => {
    const { input } = buildInput(draftFromStrategy(saved({ depositChains: ["bsc"], triggerAssets: ["*"] })));
    expect(input?.depositChains).toEqual(["bsc"]);
  });

  it("refuses to pay with anything but USDT and USDC, as nothing else moves", () => {
    const s = saved({ depositChains: ["bsc"], triggerAssets: ["native"] });
    expect(buildInput(draftFromStrategy(s)).errors.triggerMode).toBeTruthy();
    expect(buildInput(draftFromStrategy({ ...s, depositChains: [] })).errors.triggerMode).toBeUndefined();
  });

  it("keeps them in a stored draft, and tells an edit of them from the saved version", () => {
    const d = { ...draftFromStrategy(saved()), depositChains: ["bsc" as const], depositWalletIds: ["w1"] };
    expect(sanitizeStrategyDraft(JSON.parse(JSON.stringify(d)))).toMatchObject({ depositChains: ["bsc"], depositWalletIds: ["w1"] });
    expect(strategyBase(saved({ depositChains: ["bsc"] }))).not.toBe(strategyBase(saved()));
  });
});
