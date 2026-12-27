/** The sentence over the Overview says that buys run only when every answer that decides it is in and says so. */
import type { Overview, Settings, VaultStatus } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { verdictOf } from "../src/features/settings/overview-model.ts";
import type { Fetched } from "../src/features/settings/settings-status.ts";

const got = <T>(data: T): Fetched<T> => ({ state: "ok", data });
const none = { loading: { state: "loading" }, error: { state: "error" } } as const;
const settings = (over: Partial<Settings> = {}) =>
  got({ tradingMode: "paper", killSwitch: false, globalMaxTradeUsd: 5000, globalDailyCapUsd: null, ...over } as Settings);
const vault = (unlocked = true) => got({ initialized: true, unlocked } as VaultStatus);
const overview = (activeStrategies = 1) => got({ counts: { strategies: 2, activeStrategies } } as Overview);
const live = settings({ tradingMode: "live" });

describe("the sentence over the Overview", () => {
  it("says how buys run", () => {
    expect(verdictOf({ settings: settings(), vault: vault(), overview: overview() })).toBe("paper");
    expect(verdictOf({ settings: live, vault: vault(), overview: overview() })).toBe("live");
    expect(verdictOf({ settings: live, vault: vault(), overview: overview(0) })).toBe("idle");
  });
  it("says that nothing is bought as soon as the settings say so", () => {
    for (const over of [{ killSwitch: true }, { globalMaxTradeUsd: 0 }, { globalDailyCapUsd: 0 }])
      expect(verdictOf({ settings: settings(over), vault: none.loading, overview: none.error })).toBe("stopped");
  });
  it("has live buys wait for a locked vault, and simulated ones not", () => {
    expect(verdictOf({ settings: live, vault: vault(false), overview: overview() })).toBe("locked");
    expect(verdictOf({ settings: settings(), vault: vault(false), overview: overview() })).toBe("paper");
  });
  it("claims nothing without an answer", () => {
    expect(verdictOf({ settings: none.error, vault: vault(), overview: overview() })).toBe("unknown");
    expect(verdictOf({ settings: live, vault: none.error, overview: overview() })).toBe("unknown");
    expect(verdictOf({ settings: live, vault: vault(), overview: none.error })).toBe("unknown");
    expect(verdictOf({ settings: none.loading, vault: vault(), overview: overview() })).toBe("loading");
    expect(verdictOf({ settings: live, vault: none.loading, overview: overview() })).toBe("loading");
    expect(verdictOf({ settings: settings(), vault: vault(), overview: none.loading })).toBe("loading");
  });
});
