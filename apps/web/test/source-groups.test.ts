import { describe, expect, it } from "vitest";
import type { TraceSource } from "@diversify/shared";
import { groupSources } from "../src/features/activity/source-groups";

const src = (id: string, kind: TraceSource["kind"], asset: string, amount: string, usdValue: number | null = 0.19): TraceSource => ({
  id,
  kind,
  at: "2026-12-14T10:00:00Z",
  asset,
  amount,
  usdValue,
  deposit: null,
  returnedFrom: kind === "returned" ? `e-${id}` : null,
  reason: kind === "returned" ? "fee too high" : null,
});

describe("what funded a batch, folded", () => {
  it("folds returns of one asset into one line with the count, each and the total, where the first one was", () => {
    const returns = Array.from({ length: 12 }, (_, i) => src(`r${i}`, "returned", "USDT", "190000"));
    const lines = groupSources([src("d", "deposit", "USDT", "3800000", 3.8), ...returns]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: "one", source: { id: "d" } });
    expect(lines[1]).toMatchObject({ kind: "returned", asset: "USDT", total: "2280000", each: "190000" });
    expect(lines[1]!.kind === "returned" && lines[1]!.usdValue).toBeCloseTo(2.28, 10);
  });

  it("keeps a single return as it is, and says nothing of 'each' or dollars when they differ or are unknown", () => {
    expect(groupSources([src("a", "returned", "USDT", "1")])).toEqual([{ kind: "one", source: expect.objectContaining({ id: "a" }) }]);
    const [line] = groupSources([src("a", "returned", "USDT", "1"), src("b", "returned", "USDT", "2", null)]);
    expect(line).toMatchObject({ kind: "returned", total: "3", each: null, usdValue: null });
  });
});
