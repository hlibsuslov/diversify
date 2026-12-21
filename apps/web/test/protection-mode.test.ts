import { PROTECTION_MODES } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { customizedKeys } from "../src/features/strategies/details-model.ts";
import { modeOfDraft, modePatch } from "../src/features/strategies/protection-mode.ts";
import { feePatch } from "../src/features/strategies/speed-presets.ts";
import { newStrategyDraft } from "../src/features/strategies/strategy-draft.ts";

const stocks = { stocks: true, chain: "solana" as const };
const crypto = { stocks: false, chain: "ethereum" as const };

describe("the protection mode of a strategy form", () => {
  it("a new strategy is Balanced, and choosing a mode makes the form show it", () => {
    for (const context of [stocks, crypto]) {
      expect(modeOfDraft(newStrategyDraft(), context)).toBe("balanced");
      for (const mode of PROTECTION_MODES) expect(modeOfDraft({ ...newStrategyDraft(), ...modePatch(mode, context) }, context)).toBe(mode);
    }
  });

  it("a number typed by hand, an empty one, or older fee-level limits are the owner's own", () => {
    expect(modeOfDraft({ ...newStrategyDraft(), slippagePct: "0.7" }, stocks)).toBeNull();
    expect(modeOfDraft({ ...newStrategyDraft(), stockPremium: "" }, stocks)).toBeNull();
    expect(modeOfDraft({ ...newStrategyDraft(), ...feePatch("fast") }, stocks)).toBeNull();
  });

  it("leaves the stock premium alone where no stock is bought", () => {
    expect(modePatch("persistent", crypto)).not.toHaveProperty("stockPremium");
  });

  it("a faster fee level changes no limit, so nothing counts as tuned", () => {
    expect(customizedKeys({ ...newStrategyDraft(), feeLevel: "fast" })).toEqual([]);
  });
});
