import { describe, expect, it } from "vitest";
import { SettingsPatch } from "@diversify/shared";
import { ChainRegistry } from "../src/chains/registry.ts";
import type { EvmDriver } from "../src/chains/evm/driver.ts";
import type { SolanaDriver } from "../src/chains/solana/driver.ts";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";
import { applyProviderSettings, providerSettings, saveProviderSettings } from "../src/engine/providers.ts";

/** The owner's switches for execution venues beyond the pinned routes: off by default, kept as saved, and read by the drivers at every quote. */

const store = () => new Store(openDb(":memory:"));
const venues = (driver: unknown) => driver as { orderVenue?: { settings(): unknown }; uniswap?: { settings(): unknown } };

describe("venue settings", () => {
  it("are off by default, with a margin of 0.5%", () => {
    expect(store().getSettings().venues).toEqual({
      jupiterOrder: { enabled: false, minAdvantageBps: 50 },
      uniswapApi: { enabled: false, minAdvantageBps: 50 },
    });
  });

  it("keep what was saved and fill in what an older save lacks, one venue at a time", () => {
    const s = store();
    s.setKv("settings", { venues: { jupiterOrder: { enabled: true } } });
    expect(s.getSettings().venues).toEqual({
      jupiterOrder: { enabled: true, minAdvantageBps: 50 },
      uniswapApi: { enabled: false, minAdvantageBps: 50 },
    });
    s.updateSettings({ venues: { jupiterOrder: { enabled: true, minAdvantageBps: 120 }, uniswapApi: { enabled: true, minAdvantageBps: 0 } } });
    expect(s.getSettings().venues.uniswapApi).toEqual({ enabled: true, minAdvantageBps: 0 });
  });

  it("are changed through the settings patch, with a margin of at most 10%", () => {
    const ok = { venues: { jupiterOrder: { enabled: true, minAdvantageBps: 1000 }, uniswapApi: { enabled: false, minAdvantageBps: 0 } } };
    expect(SettingsPatch.safeParse(ok).success).toBe(true);
    expect(SettingsPatch.safeParse({ venues: { jupiterOrder: { enabled: true, minAdvantageBps: 1001 }, uniswapApi: ok.venues.uniswapApi } }).success).toBe(
      false,
    );
    expect(SettingsPatch.safeParse({ venues: { jupiterOrder: { enabled: true, minAdvantageBps: 1.5 }, uniswapApi: ok.venues.uniswapApi } }).success).toBe(
      false,
    );
  });

  it("reach the drivers as they are now, not as they were when the driver was made", () => {
    const s = store();
    const registry = new ChainRegistry(loadConfig({ DIVERSIFY_CHAINS: "ethereum,solana", DIVERSIFY_UNISWAP_API_KEY: "k" }), s);
    const solana = venues(registry.get("solana") as SolanaDriver);
    const evm = venues(registry.get("ethereum") as EvmDriver);
    expect(solana.orderVenue!.settings()).toEqual({ enabled: false, minAdvantageBps: 50 });
    s.updateSettings({ venues: { jupiterOrder: { enabled: true, minAdvantageBps: 75 }, uniswapApi: { enabled: true, minAdvantageBps: 25 } } });
    expect(solana.orderVenue!.settings()).toEqual({ enabled: true, minAdvantageBps: 75 });
    expect(evm.uniswap!.settings()).toEqual({ enabled: true, minAdvantageBps: 25 });
  });

  it("say what they did not use through the registry's log", () => {
    const lines: string[][] = [];
    const registry = new ChainRegistry(loadConfig({ DIVERSIFY_CHAINS: "solana" }), store(), (level, code, message) => void lines.push([level, code, message]));
    (registry.get("solana") as unknown as { orderVenue: { deps: { log: (...a: string[]) => void } } }).orderVenue.deps.log("info", "venue.x", "why");
    expect(lines).toEqual([["info", "venue.x", "why"]]);
  });
});

describe("the Uniswap API key", () => {
  it("comes from the environment, else from the panel, and the environment wins", () => {
    const s = store();
    saveProviderSettings(s, { uniswapApiKey: "panel-key" });
    expect(providerSettings(s).uniswapApiKey).toBe("panel-key");
    expect(applyProviderSettings(loadConfig({}), s).uniswapApiKey).toBe("panel-key");
    expect(applyProviderSettings(loadConfig({ DIVERSIFY_UNISWAP_API_KEY: "env-key" }), s).uniswapApiKey).toBe("env-key");
    saveProviderSettings(s, { uniswapApiKey: null });
    expect(applyProviderSettings(loadConfig({}), s).uniswapApiKey).toBeUndefined();
    expect(loadConfig({ DIVERSIFY_UNISWAP_API_KEY: "env-key" }).fromEnv.uniswapApiKey).toBe(true);
  });
});
