import { Basket, planSetup, SetupFile, setupOf, Strategy, symbolNotes, type SetupState, type SetupStep } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { basketFixture, strategyFixture, USDC, WETH } from "./helpers.ts";

/** What a setup file changes on an engine, worked out without one (packages/shared/src/setup.ts). */
const basket = (over: Record<string, unknown> = {}) => Basket.parse({ ...basketFixture, name: "Core", ...over });
const strategy = (over: Record<string, unknown> = {}) => Strategy.parse(strategyFixture({ name: "Weekly", ...over }));
const engine = (over: Partial<SetupState> = {}): SetupState => ({ baskets: [basket()], strategies: [strategy()], ...over });
const symbols = (_: string, token: string) => (token === USDC.toLowerCase() ? "USDC" : null);
const file = (doc: Record<string, unknown>) => SetupFile.parse({ diversifySetup: 1, ...doc });
const exported = (state: SetupState) => SetupFile.parse(JSON.parse(JSON.stringify(setupOf(state, symbols).file)));
const said = (steps: readonly SetupStep[]) =>
  steps.map((s) => `${s.action} ${s.kind} ${s.name}${s.changes.length ? `: ${s.changes.map((c) => c.field).join(",")}` : ""}`);
const items = [
  { token: USDC, weightBps: 6000 },
  { token: WETH, weightBps: 4000 },
];

describe("the file", () => {
  it("holds names, no ids, wallets, balances or switches of the owner", () => {
    const text = JSON.stringify(setupOf(engine({ strategies: [strategy({ laneTransfers: true })] }), symbols).file);
    for (const word of ['"b1"', '"s1"', '"w1"', "walletId", "pot", "createdAt", '"laneTransfers"']) expect(text).not.toContain(word);
    expect(text).toContain('"symbol":"USDC"');
    expect(JSON.parse(text)).toMatchObject({
      strategies: [{ allocation: { mode: "basket", basket: "Core" } }],
      notes: [expect.stringContaining("between chains")],
    });
  });

  it("is what the engine has: planned at once it changes nothing", () => {
    const rotation = { mode: "rotation", period: "week", basketIds: ["b1", "b2"], anchor: "2026-01-05T00:00:00.000Z" };
    const state = engine({
      baskets: [basket(), basket({ id: "b2", name: "Other", items: [{ token: "cash", weightBps: 10_000 }] })],
      strategies: [strategy(), strategy({ id: "s2", name: "Turns", allocation: rotation, enabled: true, pricingPolicy: "ANY_TIME_DEX" })],
    });
    const plan = planSetup(exported(state), state);
    expect(plan).toMatchObject({ steps: [], problems: [], notInFile: [] });
    expect(plan.unchanged).toHaveLength(4);
  });

  it("refuses what it does not know, with the place", () => {
    const wrong = SetupFile.safeParse({
      diversifySetup: 1,
      strategies: [{ name: "A", allocation: { mode: "basket", basket: "Core" }, percentBps: 100, laneTransfers: true }],
    });
    expect(wrong.error!.issues[0]).toMatchObject({ path: ["strategies", 0], keys: ["laneTransfers"] });
    const weights = SetupFile.safeParse({ diversifySetup: 1, baskets: [{ name: "A", chain: "ethereum", items: [{ token: USDC, weightBps: 5000 }] }] });
    expect(weights.error!.issues[0]).toMatchObject({ path: ["baskets", 0, "items"], message: "Weights must add up to 100%" });
    expect(SetupFile.safeParse({ diversifySetup: 2 }).success).toBe(false);
  });

  it("is not written while two things have one name", () => {
    const twice = setupOf(engine({ baskets: [basket(), basket({ id: "b2", name: " core " })] }), symbols);
    expect(twice.problems[0]!.message).toContain("b1, b2");
  });
});

describe("what would change", () => {
  it("what changes is not listed as unchanged, however its name is written", () => {
    const state = engine();
    const plan = planSetup(file({ baskets: [{ name: " core ", chain: "ethereum", items }] }), state);
    expect(plan.steps.map((s) => s.id)).toContain("b1");
    expect(plan.unchanged.map((r) => r.id)).not.toContain("b1");
  });

  it("only what differs, however it is written", () => {
    const same = file({
      baskets: [{ name: "Core", chain: "ethereum", items: [...items].reverse() }],
      strategies: [{ name: "Weekly", allocation: { mode: "basket", basket: "core" }, percentBps: 2500 }],
    });
    expect(planSetup(same, engine()).steps).toEqual([]);
    const other = file({
      baskets: [
        {
          name: "Core",
          chain: "ethereum",
          sector: "x",
          items: [
            { ...items[0], weightBps: 5000 },
            { ...items[1], weightBps: 5000 },
          ],
        },
      ],
    });
    const plan = planSetup(other, engine());
    expect(said(plan.steps)).toEqual(["update basket Core: sector,items"]);
    expect(plan.notInFile).toEqual([{ kind: "strategy", name: "Weekly", id: "s1" }]);
  });

  it("new things start off and go on last; what goes off goes first", () => {
    const state = engine({ strategies: [strategy({ enabled: true })] });
    const plan = planSetup(
      file({
        baskets: [{ name: "New", chain: "ethereum", items }],
        strategies: [
          { name: "Fresh", enabled: true, allocation: { mode: "basket", basket: "New" }, percentBps: 5000 },
          { name: "Quiet", enabled: false, allocation: { mode: "basket", basket: "New" }, percentBps: 5000 },
          { name: "Weekly", enabled: false, allocation: { mode: "basket", basket: "New" }, percentBps: 1000 },
        ],
      }),
      state,
    );
    expect(said(plan.steps)).toEqual([
      "switch_off strategy Weekly: enabled",
      "create basket New: name,chain,items",
      "update strategy Weekly: allocation,percentBps",
      "create strategy Fresh: name,allocation,percentBps",
      "create strategy Quiet: name,allocation,percentBps",
      "switch_on strategy Fresh: enabled",
    ]);
  });

  it("a new strategy that names no price policy shows the owner's default; an existing one keeps its own", () => {
    const want = (name: string) => file({ strategies: [{ name, allocation: { mode: "basket", basket: "Core" }, percentBps: 2500 }] });
    const state = engine({ defaultPricingPolicy: "ANY_TIME_DEX" });
    expect(planSetup(want("Fresh"), state).steps[0]!.changes).toContainEqual({ field: "pricingPolicy", from: null, to: "ANY_TIME_DEX" });
    expect(planSetup(want("Weekly"), state).steps).toEqual([]);
  });

  it("a price policy and its older fields are read as the engine stores them", () => {
    const want = file({
      strategies: [
        { name: "Weekly", allocation: { mode: "basket", basket: "Core" }, percentBps: 2500, pricingPolicy: "ANY_TIME_DEX", stockRules: { maxPremiumPct: 2 } },
      ],
    });
    const changes = planSetup(want, engine()).steps[0]!.changes;
    expect(changes.find((c) => c.field === "stockRules")!.to).toMatchObject({ tradingHours: "any" });
    const after = strategy({ pricingPolicy: "ANY_TIME_DEX", stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "wait" } });
    expect(planSetup(want, engine({ strategies: [after] })).steps).toEqual([]);
  });

  it("a closed strategy is history", () => {
    const state = engine({ strategies: [strategy({ lifecycle: "archived", closedAt: "2026-02-01T00:00:00.000Z" })] });
    expect(exported(state).strategies).toEqual([]);
    const plan = planSetup(file({ strategies: [{ name: "Weekly", allocation: { mode: "basket", basket: "Core" }, percentBps: 100 }] }), state);
    expect(plan.steps[0]).toMatchObject({ action: "create", id: null });
    expect(plan.notes.join()).toContain("was closed");
  });
});

describe("what is refused rather than guessed", () => {
  const using = (basketName: string) => file({ strategies: [{ name: "Weekly", allocation: { mode: "basket", basket: basketName }, percentBps: 2500 }] });
  it("a name of two things, in the file or on the engine", () => {
    const two = engine({ baskets: [basket(), basket({ id: "b2" })] });
    const plan = planSetup(using("Core"), two);
    expect(plan.steps).toEqual([]);
    expect(plan.problems).toEqual([{ path: "strategies.0.allocation.basket", message: expect.stringContaining("b1, b2") }]);
    const twice = file({ baskets: [1, 2].map((n) => ({ name: n === 1 ? "New" : "new", chain: "ethereum", items })) });
    expect(planSetup(twice, engine()).problems[0]).toMatchObject({ path: "baskets.1.name" });
    // Two of a name nobody asks about are no obstacle.
    expect(planSetup(file({}), two).problems).toEqual([]);
  });
  it("a basket nobody has, and one on another chain", () => {
    expect(planSetup(using("Gone"), engine()).problems[0]!.message).toContain("no basket of this name");
    const far = engine({ baskets: [basket(), basket({ id: "b2", name: "Far", chain: "bsc" })] });
    expect(planSetup(using("Far"), far).problems[0]).toMatchObject({ path: "strategies.0.allocation.basket" });
    const moved = file({ baskets: [{ name: "Core", chain: "bsc", items }] });
    expect(planSetup(moved, engine()).problems[0]).toMatchObject({ path: "baskets.0.chain" });
  });
  it("a symbol beside the address of another token is said", () => {
    const slip = file({ baskets: [{ name: "New", chain: "ethereum", items: [{ token: USDC.toLowerCase(), symbol: "WETH", weightBps: 10_000 }] }] });
    expect(symbolNotes(slip, symbols)).toEqual([expect.stringContaining("is USDC, not WETH")]);
  });
});
