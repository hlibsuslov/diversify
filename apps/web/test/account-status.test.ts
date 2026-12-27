import { describe, expect, it } from "vitest";
import { accountState } from "../src/components/layout/account-status.ts";

describe("accountState", () => {
  it("is unknown until settings load, never paper", () => {
    expect(accountState(undefined, false)).toBe("unknown");
  });

  it("names the mode when trading runs", () => {
    expect(accountState({ killSwitch: false, tradingMode: "paper" }, false)).toBe("paper");
    expect(accountState({ killSwitch: false, tradingMode: "live" }, false)).toBe("live");
  });

  it("says a lost connection before a mode that was only last heard", () => {
    expect(accountState({ killSwitch: false, tradingMode: "live" }, true)).toBe("lost");
    expect(accountState(undefined, true)).toBe("lost");
  });

  it("puts the emergency stop above all", () => {
    expect(accountState({ killSwitch: true, tradingMode: "live" }, false)).toBe("stopped");
    expect(accountState({ killSwitch: true, tradingMode: "paper" }, true)).toBe("stopped");
  });
});
