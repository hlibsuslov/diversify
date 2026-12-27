import { BatchWaitReason, type Execution } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { batchMood, progressMood, underWay } from "../src/features/activity/batch-mood";

const buy = (status: Execution["status"], second = 0) => ({ status, updatedAt: new Date(second * 1000).toISOString() });

describe("the mascot over a batch", () => {
  it("does what the engine did last", () => {
    expect(batchMood([buy("submitted", 1), buy("quoted", 5), buy("confirmed", 9)])).toBe("check");
    expect(batchMood([buy("submitted", 6), buy("quoted", 5)])).toBe("confirm");
  });
  it("waits while the rest is held", () => {
    expect(batchMood([buy("held"), buy("confirmed", 9)])).toBe("wait");
    expect(underWay([buy("held")])).toBe(true);
  });
  it("is over once every transaction is", () => {
    expect(underWay([buy("failed"), buy("confirmed")])).toBe(false);
  });
  it("acts what the line under an open batch says", () => {
    const steps = [buy("submitted", 1), buy("quoted", 5)];
    expect(progressMood("confirming", steps)).toBe("confirm");
    expect(progressMood("delivering", steps)).toBe("send");
    expect(progressMood("buying", steps)).toBe("check");
    for (const reason of BatchWaitReason.options.filter((r) => !["confirming", "delivering", "buying"].includes(r)))
      expect(progressMood(reason, steps), reason).toBe("wait");
  });
  it("goes by the transactions where an older server gives no reason", () => {
    expect(progressMood(undefined, [buy("submitted", 6), buy("quoted", 5)])).toBe("confirm");
  });
});
