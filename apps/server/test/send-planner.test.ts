import { describe, expect, it } from "vitest";
import { NATIVE } from "@diversify/shared";
import type { TransferFacts } from "../src/chains/types.ts";
import { planSend, type SendAsk, type SendInputs, type SpokenFor } from "../src/engine/send-planner.ts";

const FEE = 100n;
const fact = (asset: string, balance: bigint, over: Partial<TransferFacts> = {}): TransferFacts => ({
  asset,
  balance,
  blocked: null,
  withheld: null,
  fee: FEE,
  maxFee: FEE,
  rent: 0n,
  ...over,
});
const plan = (asks: SendAsk[], facts: TransferFacts[], over: Partial<SendInputs> & { claims?: Record<string, Partial<SpokenFor>> } = {}) => {
  const { claims = {}, ...rest } = over;
  return planSend({
    asks,
    facts: new Map(facts.map((f) => [f.asset, f])),
    spoken: (a) => ({ credited: 0n, flying: 0n, ...claims[a] }),
    reserveOf: ({ maxFee }) => maxFee,
    live: true,
    takeCredited: false,
    ...rest,
  });
};
const all = (asset: string): SendAsk => ({ asset, amount: "max" });

describe("what a send of several assets takes", () => {
  it("max of the coin is what is left after every token's fee, its rent and its own fee, wherever it stands in the list", () => {
    const facts = [fact(NATIVE, 10_000n), fact("A", 5n), fact("B", 7n, { rent: 2_000n })];
    const [coin, a, b] = plan([all(NATIVE), all("A"), all("B")], facts);
    expect([a!.amount, b!.amount]).toEqual([5n, 7n]);
    expect([a!.reserve, b!.reserve]).toEqual([100n, 2_100n]);
    expect(coin).toMatchObject({ amount: 10_000n - 100n - 2_100n - 100n, refusal: null, committed: 0n });
  });

  it("takes only what is free: neither strategies' credits nor what is in flight", () => {
    const facts = [fact(NATIVE, 10_000n), fact("A", 100n)];
    const claims = { A: { credited: 30n, flying: 20n }, [NATIVE]: { credited: 4_000n, flying: 1_000n } };
    const [a, coin] = plan([all("A"), all(NATIVE)], facts, { claims });
    expect(a).toMatchObject({ amount: 50n, free: 50n, credited: 30n, committed: 0n, refusal: null });
    expect(coin).toMatchObject({ amount: 10_000n - 5_000n - 200n, committed: 0n, refusal: null });
  });

  it("more than is free needs the password, in live mode only; more than there is outside open operations is refused", () => {
    const facts = [fact(NATIVE, 10_000n), fact("A", 100n)];
    const claims = { A: { credited: 30n, flying: 20n } };
    const ask = (amount: bigint, over: Partial<SendInputs> = {}) => plan([{ asset: "A", amount }], facts, { claims, ...over })[0]!;
    expect(ask(60n).refusal).toEqual({ code: "committed_funds", passwordHelps: true, detail: null });
    expect(ask(60n, { takeCredited: true })).toMatchObject({ refusal: null, committed: 10n });
    expect(ask(60n, { takeCredited: true, live: false }).refusal).toMatchObject({ code: "committed_funds", passwordHelps: false });
    expect(ask(81n, { takeCredited: true }).refusal).toMatchObject({ code: "not_available", passwordHelps: false });
  });

  it("the fees of the group are taken one after another: the first token the coin doesn't reach for is refused, not the ones before it", () => {
    const facts = [fact(NATIVE, 250n), fact("A", 1n), fact("B", 1n), fact("C", 1n)];
    const plans = plan([all("A"), all("B"), all("C"), all(NATIVE)], facts);
    expect(plans.map((p) => p.refusal?.code ?? null)).toEqual([null, null, "fee_not_free", "nothing_to_send"]);
  });

  it("a fee the free coin can't pay comes out of strategies' coin only with the password, and is counted once", () => {
    const facts = [fact(NATIVE, 250n), fact("A", 1n), fact("B", 1n), fact("C", 1n)];
    const claims = { [NATIVE]: { credited: 200n } };
    const asks = [all("A"), all("B"), all("C")];
    expect(plan(asks, facts, { claims }).map((p) => p.refusal)).toEqual(Array(3).fill({ code: "fee_not_free", passwordHelps: true, detail: null }));
    const taken = plan(asks, facts, { claims, takeCredited: true });
    expect(taken.map((p) => [p.refusal?.code ?? null, p.committedFee])).toEqual([
      [null, 50n],
      [null, 100n],
      // 50 of the strategies' coin is left: not enough for the third.
      ["fee_not_free", 100n],
    ]);
  });

  it("an asset that can't be sent is refused with its reason and takes no fee from the others", () => {
    const facts = [fact(NATIVE, 200n), fact("A", 1n, { blocked: { code: "frozen", detail: "why" } }), fact("B", 0n), fact("C", 1n)];
    const plans = plan([all("A"), all("B"), all("C"), all(NATIVE)], facts);
    expect(plans[0]!.refusal).toEqual({ code: "frozen", passwordHelps: false, detail: "why" });
    expect(plans[1]!.refusal).toMatchObject({ code: "nothing_to_send" });
    expect(plans[2]!.refusal).toBeNull();
  });

  it("says what arrives: less a fee the mint withholds, nothing where it can't be known", () => {
    const facts = [
      fact(NATIVE, 10_000n),
      fact("A", 10_001n, { withheld: { bps: 100, max: 1_000n } }),
      fact("B", 10_001n, { withheld: { bps: 100, max: 50n } }),
      fact("C", 5n, { withheld: "changing" }),
      fact("D", 5n, { withheld: "unknown" }),
      fact("E", 5n),
    ];
    expect(plan(["A", "B", "C", "D", "E"].map(all), facts).map((p) => p.receives)).toEqual([9_900n, 9_951n, null, null, 5n]);
  });

  it("coin of strategies taken with the amount also pays the fee the free coin can't", () => {
    const facts = [fact(NATIVE, 1_000n)];
    const claims = { [NATIVE]: { credited: 950n } };
    const [p] = plan([{ asset: NATIVE, amount: 500n }], facts, { claims, takeCredited: true });
    // 50 is free, the fee needs 100: the 500 and the missing 50 come from the credits.
    expect(p).toMatchObject({ refusal: null, free: 0n, committed: 550n, feeShort: 50n });
  });
});
