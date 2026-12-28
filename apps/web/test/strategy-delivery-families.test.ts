/**
 * Delivery per chain family (docs/CHAIN_LANES.md): a strategy that forwards and buys on several chain families sends each family's
 * buys to an address of that family. What the form asks for, what Save sends, what the draft keeps, and the mock's server rule.
 */
import { describe, expect, it, afterEach } from "vitest";
import { type Basket, Destination, ErrorBody, StrategyInput, type Strategy } from "@diversify/shared";
import { buildStrategies } from "../src/dev/mock-data.ts";
import { CALENDAR_FIELDS } from "../src/features/strategies/calendar-draft.ts";
import { deliveryFamilies } from "../src/features/strategies/lane-model.ts";
import { buildInput, draftFromStrategy, familyField, newStrategyDraft, type StrategyDraft } from "../src/features/strategies/strategy-draft.ts";
import { changesRouting, sanitizeStrategyDraft, strategyBase } from "../src/features/strategies/strategy-draft-store.ts";
import { fingerprint } from "../src/lib/drafts.ts";
import { loadMock, unloadMock } from "./mock-api.ts";

const EVM = "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f";
const SOL = "4Nd1mYQq7qkL3vTn8WcJ6pXeA2sRzHuB9fKtGoDyVa5E";

const lanesStrategy = (): Strategy => {
  const s = buildStrategies().find((x) => x.id === "s_lanes");
  if (!s) throw new Error("no mock strategy s_lanes");
  return s;
};
const across = (s: Strategy) =>
  deliveryFamilies(s.chain, [
    {
      id: "b",
      name: "B",
      chain: "ethereum",
      sector: "",
      description: "",
      items: [
        { token: "0xaaa", weightBps: 5000 },
        { token: "SoLmInT", weightBps: 5000, chain: "solana" },
      ],
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    },
  ]);

describe("the form's destination", () => {
  const base = () => ({ ...draftFromStrategy(lanesStrategy()), destMode: "forward" as const, delivery: "direct_or_forward" as const });

  it("asks for an address of each family and names the one that is missing", () => {
    const s = lanesStrategy();
    const { input, errors } = buildInput({ ...base(), forwardTo: EVM }, across(s));
    expect(input).toBeNull();
    expect(Object.keys(errors)).toEqual(["forwardSolana"]);
    expect(errors.forwardSolana).toContain("Solana");
  });

  it("sends the own family's address as address and the other family's in family", () => {
    const s = lanesStrategy();
    const { input, errors } = buildInput({ ...base(), forwardTo: EVM, forwardSolana: SOL }, across(s));
    expect(errors).toEqual({});
    expect(input?.destination).toEqual({ mode: "forward", address: EVM, delivery: "direct_or_forward", family: { solana: SOL } });
  });

  it("sends no family for a basket on one family, whatever an earlier basket left in the form", () => {
    const s = lanesStrategy();
    const one = across(s).slice(0, 1);
    const { input } = buildInput({ ...base(), forwardTo: EVM, forwardSolana: SOL }, one);
    expect(input?.destination).toEqual({ mode: "forward", address: EVM, delivery: "direct_or_forward" });
    expect(buildInput({ ...base(), forwardTo: EVM }, []).input?.destination).toEqual({ mode: "forward", address: EVM, delivery: "direct_or_forward" });
  });

  it("takes an address in advance for a family no basket buys on yet, and saves without one", () => {
    const s = lanesStrategy();
    const ahead = deliveryFamilies(s.chain, [], ["solana"]);
    expect(buildInput({ ...base(), forwardTo: EVM, forwardSolana: SOL }, ahead).input?.destination).toMatchObject({ family: { solana: SOL } });
    const without = buildInput({ ...base(), forwardTo: EVM, forwardSolana: "" }, ahead);
    expect(without.errors).toEqual({});
    expect(without.input?.destination).toEqual({ mode: "forward", address: EVM, delivery: "direct_or_forward" });
  });

  it("needs no address of the other family when it holds", () => {
    const s = lanesStrategy();
    const { input, errors } = buildInput({ ...base(), destMode: "hold" }, across(s));
    expect(errors).toEqual({});
    expect(input?.destination).toEqual({ mode: "hold" });
  });

  it("keeps each family's field apart: the own family is forwardTo", () => {
    const [evm, solana] = across(lanesStrategy());
    expect([evm, solana].map((f) => f && familyField(f))).toEqual(["forwardTo", "forwardSolana"]);
  });
});

describe("a saved destination and its draft", () => {
  const withFamily = (): Strategy => ({
    ...lanesStrategy(),
    destination: { mode: "forward", address: EVM, delivery: "direct_or_forward", family: { solana: SOL } },
  });

  it("the saved addresses fill the form, and Save sends the same destination back", () => {
    const s = withFamily();
    const draft = draftFromStrategy(s);
    expect([draft.forwardTo, draft.forwardEvm, draft.forwardSolana]).toEqual([EVM, "", SOL]);
    expect(buildInput(draft, across(s)).input?.destination).toEqual(s.destination);
  });

  it("an older strategy, with no other family, reads as before and keeps its draft's identity", () => {
    const old: Strategy = { ...lanesStrategy(), destination: { mode: "forward", address: EVM, delivery: "forward" } };
    const draft = draftFromStrategy(old);
    expect([draft.forwardEvm, draft.forwardSolana]).toEqual(["", ""]);
    // The calendar's fields and the deposit chains came later still and are left out the same way.
    // The base a draft is compared with: without another family it is what it was before the two fields existed, so no draft of an
    // older strategy turns stale; with one, it changes when the address does.
    const { forwardEvm, forwardSolana, depositChains: _none, depositWalletIds: _unsaved, laneTransfers: _createOnly, onClose: _noControl, ...before } = draft;
    for (const field of CALENDAR_FIELDS) delete (before as Partial<StrategyDraft>)[field];
    expect(strategyBase(old)).toBe(fingerprint({ ...before, enabled: null, rotationAnchor: "" }));
    expect(strategyBase(withFamily())).not.toBe(strategyBase(old));
    expect(strategyBase({ ...withFamily(), destination: { mode: "forward", address: EVM, delivery: "direct_or_forward", family: { solana: EVM } } })).not.toBe(
      strategyBase(withFamily()),
    );
  });

  it("an address of another family is routing: a draft that changes it is offered, never filled in", () => {
    const from = draftFromStrategy(withFamily());
    expect(changesRouting({ ...from, forwardSolana: "" }, from)).toBe(true);
    expect(changesRouting({ ...from, forwardEvm: SOL }, from)).toBe(true);
    expect(changesRouting({ ...from, name: "x" }, from)).toBe(false);
  });

  it("a stored draft keeps the other families' addresses", () => {
    const draft = { ...newStrategyDraft(), forwardSolana: SOL, forwardEvm: EVM };
    expect(sanitizeStrategyDraft(JSON.parse(JSON.stringify(draft)))).toMatchObject({ forwardSolana: SOL, forwardEvm: EVM });
  });

  it("the schema reads a destination saved before families as it was", () => {
    expect(Destination.parse({ mode: "forward", address: EVM })).toEqual({ mode: "forward", address: EVM, delivery: "forward" });
    expect(StrategyInput.shape.destination.parse({ mode: "hold" })).toEqual({ mode: "hold" });
  });
});

describe("the mock server", () => {
  afterEach(unloadMock);

  const body = async (call: Awaited<ReturnType<typeof loadMock>>, destination: unknown) => {
    const seed = (await call("GET", "/strategies")).body as Strategy[];
    const lanes = seed.find((s) => s.id === "s_lanes");
    if (!lanes) throw new Error("no mock strategy s_lanes");
    return { ...StrategyInput.parse(lanes), name: "Forwarding lanes", enabled: false, destination };
  };

  it("refuses a strategy that forwards without an address for every chain family of its basket", async () => {
    const call = await loadMock();
    const res = await call("POST", "/strategies", await body(call, { mode: "forward", address: EVM, delivery: "forward" }));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "bad_destination" });
    expect(JSON.stringify(res.body)).toContain("Solana");
  });

  it("saves it with an address for each family, and with nothing but hold", async () => {
    const call = await loadMock();
    const destination = { mode: "forward", address: EVM, delivery: "forward", family: { solana: SOL } };
    const saved = await call("POST", "/strategies", await body(call, destination));
    expect(saved.status).toBe(200);
    expect((saved.body as Strategy).destination).toEqual(destination);
    expect((await call("POST", "/strategies", await body(call, { mode: "hold" }))).status).toBe(200);
  });

  it("refuses a basket edit that adds a family one of its strategies has no address for, names it, and keeps the basket", async () => {
    const call = await loadMock();
    const basket = ((await call("GET", "/baskets")).body as Basket[]).find((b) => b.id === "b_blue")!;
    const edit = {
      ...basket,
      items: [
        { ...basket.items[0]!, weightBps: 5_000 },
        { token: "SoLmInT", weightBps: 5_000, chain: "solana" },
      ],
    };
    const refused = await call("PUT", "/baskets/b_blue", edit);
    expect(refused.status).toBe(400);
    expect(ErrorBody.parse(refused.body).about).toEqual({
      strategies: [{ id: "s_fwd", name: "Forward blue chips to cold storage" }],
      missingAddressOn: "solana",
    });
    expect(((await call("GET", "/baskets")).body as Basket[]).find((b) => b.id === "b_blue")?.items).toEqual(basket.items);
  });
});
