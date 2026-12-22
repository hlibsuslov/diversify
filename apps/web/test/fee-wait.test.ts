import { describe, expect, it } from "vitest";
import { waitRecord } from "@diversify/shared";
import { feeBlock } from "../src/features/strategies/fee-block.ts";

const wait = (over: Partial<ReturnType<typeof waitRecord>>) => ({
  ...waitRecord("size", { haveUsd: 2.5, costUsd: 0.0254, costPct: 1.016, limitPct: 0.5 }),
  ...over,
});

describe("a sum held by the bridge fee limit", () => {
  it("offers the lowest limit, to a tenth, that lets this sum go", () => {
    expect(feeBlock(wait({}))).toEqual({ usd: 2.5, costUsd: 0.0254, costPct: 1.016, limitPct: 0.5, raiseTo: 1.1 });
    expect(feeBlock(wait({ costPct: 1 }))?.raiseTo).toBe(1);
  });

  it("offers no limit above what the setting takes", () => {
    expect(feeBlock(wait({ costPct: 6.2 }))?.raiseTo).toBeNull();
  });

  it("claims nothing without the figures, for another reason, or for a cost within the limit", () => {
    for (const over of [{ costUsd: null }, { costPct: null }, { limitPct: null }, { haveUsd: null }, { costPct: 0.4 }, { code: "cap" as const }])
      expect(feeBlock(wait(over))).toBeNull();
    expect(feeBlock(undefined)).toBeNull();
  });
});
