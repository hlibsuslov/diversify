/** The new-strategy steps: position, Back and Next, and the mark each step gets on the rail (docs/design/strategy-wizard.md). */
import { describe, expect, it } from "vitest";
import { OPTIONAL_GROUPS, stepState, WIZARD_STEPS, wizardNav, wizardPosition } from "../src/features/strategies/wizard-model";

describe("wizardPosition", () => {
  it("counts the steps from 1 and ends on Review", () => {
    expect(wizardPosition("general")).toEqual({ step: 1, total: 6 });
    expect(wizardPosition("destination")).toEqual({ step: 5, total: 6 });
    expect(wizardPosition("review")).toEqual({ step: 6, total: 6 });
  });

  it("gives an optional group no number", () => {
    for (const group of OPTIONAL_GROUPS) expect(wizardPosition(group)).toBeNull();
  });
});

describe("wizardNav", () => {
  it("has no Back on the first step and no Next on Review", () => {
    expect(wizardNav("general")).toEqual({ back: undefined, next: "source" });
    expect(wizardNav("review")).toEqual({ back: "destination", next: undefined });
  });

  it("walks every step in order", () => {
    const walked: string[] = ["general"];
    for (let s = wizardNav("general").next; s; s = wizardNav(s).next) walked.push(s);
    expect(walked).toEqual([...WIZARD_STEPS]);
  });

  it("sends an optional group back to the last step and on to Review", () => {
    expect(wizardNav("limits")).toEqual({ back: "destination", next: "review" });
  });
});

describe("stepState", () => {
  it("marks the open step as current even with an error", () => {
    expect(stepState("source", "source", true, true)).toBe("current");
  });

  it("puts an error before done, and done only after a visit", () => {
    expect(stepState("allocation", "review", true, true)).toBe("invalid");
    expect(stepState("allocation", "review", true, false)).toBe("invalid");
    expect(stepState("allocation", "review", false, true)).toBe("done");
    expect(stepState("allocation", "review", false, false)).toBe("todo");
  });
});
