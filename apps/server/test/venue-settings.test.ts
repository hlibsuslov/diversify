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
const venues = (driver: unknown) => driver as { orderVenue?: { settings(): unknown }; uniswap?: { settings(): unknown }; kyber?: { settings(): unknown } };

describe("venue settings", () => {
  it("are off by default, with a margin of 0.5%", () => {
    expect(store().getSettings().venues).toEqual({
      jupiterOrder: { enabled: false, minAdvantageBps: 50 },
      uniswapApi: { enabled: false, minAdvantageBps: 50 },
      kyberswap: { enabled: false, minAdvantageBps: 50 },
    });
  });

  it("keep what was saved and fill in what an older save lacks, one venue at a time", () => {
    const s = store();
    s.setKv("settings", { venues: { jupiterOrder: { enabled: true } } });
    expect(s.getSettings().venues).toEqual({
      jupiterOrder: { enabled: true, minAdvantageBps: 50 },
      uniswapApi: { enabled: false, minAdvantageBps: 50 },
      kyberswap: { enabled: false, minAdvantageBps: 50 },
    });
    s.updateSettings({
      venues: {
        jupiterOrder: { enabled: true, minAdvantageBps: 120 },
        uniswapApi: { enabled: true, minAdvantageBps: 0 },
        kyberswap: { enabled: true, minAdvantageBps: 30 },
      },
    });
    expect(s.getSettings().venues.uniswapApi).toEqual({ enabled: true, minAdvantageBps: 0 });
    expect(s.getSettings().venues.kyberswap).toEqual({ enabled: true, minAdvantageBps: 30 });
  });

  it("are changed through the settings patch, with a margin of at most 10%", () => {
    const off = { enabled: false, minAdvantageBps: 0 };
    const ok = { venues: { jupiterOrder: { enabled: true, minAdvantageBps: 1000 }, uniswapApi: off, kyberswap: off } };
    expect(SettingsPatch.safeParse(ok).success).toBe(true);
    const bad = (minAdvantageBps: number) => SettingsPatch.safeParse({ venues: { ...ok.venues, kyberswap: { enabled: true, minAdvantageBps } } }).success;
    expect(bad(1000)).toBe(true);
    expect(bad(1001)).toBe(false);
    expect(bad(1.5)).toBe(false);
    expect(SettingsPatch.safeParse({ venues: { jupiterOrder: { enabled: true, minAdvantageBps: 1001 }, uniswapApi: off, kyberswap: off } }).success).toBe(
      false,
    );
  });

  it("reach the drivers as they are now, not as they were when the driver was made", () => {
    const s = store();
    const registry = new ChainRegistry(loadConfig({ DIVERSIFY_CHAINS: "ethereum,solana", DIVERSIFY_UNISWAP_API_KEY: "k" }), s);
    const solana = venues(registry.get("solana") as SolanaDriver);
    const evm = venues(registry.get("ethereum") as EvmDriver);
    expect(solana.orderVenue!.settings()).toEqual({ enabled: false, minAdvantageBps: 50 });
    expect(evm.kyber!.settings()).toEqual({ enabled: false, minAdvantageBps: 50 });
    s.updateSettings({
      venues: {
        jupiterOrder: { enabled: true, minAdvantageBps: 75 },
        uniswapApi: { enabled: true, minAdvantageBps: 25 },
        kyberswap: { enabled: true, minAdvantageBps: 40 },
      },
    });
    expect(solana.orderVenue!.settings()).toEqual({ enabled: true, minAdvantageBps: 75 });
    expect(evm.uniswap!.settings()).toEqual({ enabled: true, minAdvantageBps: 25 });
    expect(evm.kyber!.settings()).toEqual({ enabled: true, minAdvantageBps: 40 });
  });

  it("share one KyberSwap client between the chains, kept when the drivers are made anew: its rate limit is one", () => {
    const registry = new ChainRegistry(loadConfig({ DIVERSIFY_CHAINS: "ethereum,bsc" }), store());
    const clientOf = (driver: unknown) => (driver as { kyber: { deps: { client: unknown } } }).kyber.deps.client;
    const before = clientOf(registry.get("ethereum"));
    expect(before).not.toBeNull();
    expect(clientOf(registry.get("bsc"))).toBe(before);
    registry.reset();
    expect(clientOf(registry.get("ethereum"))).toBe(before);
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
