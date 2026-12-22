/** "Move it for me" lives in the new strategy's draft: off to start, kept by the autosave, and no saved draft goes stale by it. */
import { describe, expect, it } from "vitest";
import { emptyDraft } from "../src/features/strategies/strategy-draft.ts";
import { sanitizeStrategyDraft } from "../src/features/strategies/strategy-draft-store.ts";

describe("moves in a strategy draft", () => {
  it("starts off and survives a stored draft", () => {
    expect(emptyDraft().laneTransfers).toBe(false);
    expect(sanitizeStrategyDraft({ ...emptyDraft(), laneTransfers: true })?.laneTransfers).toBe(true);
  });
});
