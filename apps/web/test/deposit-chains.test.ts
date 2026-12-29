/** Other networks a strategy takes deposits on (ADR 0031): what the form offers, sends and keeps. */
import { describe, expect, it } from "vitest";
import { type Basket, type ChainKey, type Strategy, defaultTriggerAssets } from "@diversify/shared";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { depositChoices } from "../src/features/strategies/deposit-chains.tsx";
import { depositWords } from "../src/features/strategies/strategy-words.ts";
import { buildInput, draftFromStrategy, usesDepositLanes } from "../src/features/strategies/strategy-draft.ts";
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

  it("shows both stablecoins for a wildcard on lanes without rewriting what was saved", () => {
    const draft = draftFromStrategy(saved({ depositChains: ["bsc"], triggerAssets: ["*"] }));
    expect(usesDepositLanes(draft, [])).toBe(true);
    expect(buildInput(draft).input?.triggerAssets).toEqual(["*"]);
    for (const chain of ALL) {
      const both = depositWords(chain, 100, defaultTriggerAssets(chain));
      expect(depositWords(chain, 100, ["*"], true)).toEqual(both);
      expect(depositWords(chain, 100, ["*"])).not.toEqual(both);
    }
  });

  it("checks every basket in a rotation and keeps unrelated edits possible on existing lanes", () => {
    const baskets = [{ ...basket("ethereum", ["solana"]), id: "multi" }];
    const draft = draftFromStrategy(saved({ depositChains: [], triggerAssets: ["native"] }));
    const rotation = { ...draft, allocMode: "rotation" as const, rotationBasketIds: ["first", "multi"] };
    expect(usesDepositLanes(draft, baskets)).toBe(false);
    expect(usesDepositLanes(rotation, baskets)).toBe(true);
    expect(buildInput(rotation, [], { baskets, chain: "ethereum", saved: undefined }).errors.triggerMode).toBeTruthy();
    const existing = saved({ lanes: [{ chain: "ethereum" } as Strategy["lanes"][number]], triggerAssets: ["native"] });
    expect(usesDepositLanes(draft, [], existing)).toBe(true);
    expect(buildInput(draft, [], { baskets: [], chain: "ethereum", saved: existing }).errors.triggerMode).toBeUndefined();
  });

  it("checks the stablecoin on the actual network, even for an existing address", () => {
    const draft = draftFromStrategy(saved({ triggerAssets: defaultTriggerAssets("solana"), depositChains: ["bsc"] }));
    expect(buildInput(draft, [], { baskets: [], chain: "ethereum", saved: undefined }).errors.triggerMode).toBeTruthy();
    expect(buildInput(draft, [], { baskets: [], chain: "solana", saved: undefined }).errors.triggerMode).toBeUndefined();
  });

  it("keeps them in a stored draft, and tells an edit of them from the saved version", () => {
    const d = { ...draftFromStrategy(saved()), depositChains: ["bsc" as const], depositWalletIds: ["w1"] };
    expect(sanitizeStrategyDraft(JSON.parse(JSON.stringify(d)))).toMatchObject({ depositChains: ["bsc"], depositWalletIds: ["w1"] });
    expect(strategyBase(saved({ depositChains: ["bsc"] }))).not.toBe(strategyBase(saved()));
  });
});
