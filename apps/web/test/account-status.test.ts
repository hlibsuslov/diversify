import { describe, expect, it } from "vitest";
import { ACCOUNT_STATE_DOT, accountState } from "../src/components/layout/account-status.ts";

describe("accountState", () => {
  it("is unknown until settings load, and then has no dot", () => {
    expect(accountState(undefined)).toBe("unknown");
    expect(ACCOUNT_STATE_DOT.unknown).toBeNull();
  });

  it("names the mode when trading runs", () => {
    expect(accountState({ killSwitch: false, tradingMode: "paper" })).toBe("paper");
    expect(accountState({ killSwitch: false, tradingMode: "live" })).toBe("live");
  });

  it("puts the emergency stop above the mode", () => {
    expect(accountState({ killSwitch: true, tradingMode: "live" })).toBe("stopped");
    expect(accountState({ killSwitch: true, tradingMode: "paper" })).toBe("stopped");
  });
});
