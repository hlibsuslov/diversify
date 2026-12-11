import { EnvConflictError, envValue, legacyEnvName } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

/** Installations from before the rename set ACCRUE_*; those names keep working until 0.4.0 (see UPGRADING.md). */
describe("former ACCRUE_* environment variables", () => {
  it("are read when the DIVERSIFY_* name is not set, each with one deprecation line", () => {
    const c = loadConfig({ ACCRUE_PORT: "9001", ACCRUE_CHAINS: "mock,bsc", ACCRUE_ALLOW_LIVE: "true" });
    expect(c.port).toBe(9001);
    expect(c.chains).toEqual(["mock", "bsc"]);
    expect(c.allowLive).toBe(true);
    expect(c.deprecatedEnv).toEqual([
      "ACCRUE_PORT is deprecated, use DIVERSIFY_PORT (support ends in 0.4.0)",
      "ACCRUE_ALLOW_LIVE is deprecated, use DIVERSIFY_ALLOW_LIVE (support ends in 0.4.0)",
      "ACCRUE_CHAINS is deprecated, use DIVERSIFY_CHAINS (support ends in 0.4.0)",
    ]);
  });

  it("give way silently to the DIVERSIFY_* name when both hold the same value", () => {
    const c = loadConfig({ DIVERSIFY_PORT: "9001", ACCRUE_PORT: "9001", DIVERSIFY_CHAINS: "mock", ACCRUE_CHAINS: " mock " });
    expect(c.port).toBe(9001);
    expect(c.chains).toEqual(["mock"]);
    expect(c.deprecatedEnv).toEqual([]);
  });

  it("stop the server when both names hold different values, naming both", () => {
    const run = () => loadConfig({ DIVERSIFY_PORT: "9001", ACCRUE_PORT: "9002", DIVERSIFY_MODE: "always", ACCRUE_MODE: "on_demand" });
    expect(run).toThrow(EnvConflictError);
    expect(run).toThrow(/DIVERSIFY_PORT="9001" and ACCRUE_PORT="9002" differ; DIVERSIFY_MODE="always" and ACCRUE_MODE="on_demand" differ/);
  });

  it("never print secret values in a conflict: API keys, secret files and RPC URLs show as set", () => {
    const secrets = {
      DIVERSIFY_JUPITER_API_KEY: "jup-new",
      ACCRUE_JUPITER_API_KEY: "jup-old",
      DIVERSIFY_COINGECKO_API_KEY: "cg-new",
      ACCRUE_COINGECKO_API_KEY: "cg-old",
      DIVERSIFY_MASTER_PASSWORD_FILE: "/run/secrets/new",
      ACCRUE_MASTER_PASSWORD_FILE: "/run/secrets/old",
      DIVERSIFY_RPC_ETHEREUM: "https://eth.example/v2/new-key",
      ACCRUE_RPC_ETHEREUM: "https://eth.example/v2/old-key",
    };
    let message = "";
    try {
      loadConfig(secrets);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("DIVERSIFY_JUPITER_API_KEY (set) and ACCRUE_JUPITER_API_KEY (set) differ");
    expect(message).toContain("DIVERSIFY_COINGECKO_API_KEY (set) and ACCRUE_COINGECKO_API_KEY (set) differ");
    expect(message).toContain("DIVERSIFY_MASTER_PASSWORD_FILE (set) and ACCRUE_MASTER_PASSWORD_FILE (set) differ");
    expect(message).toContain("DIVERSIFY_RPC_ETHEREUM (set) and ACCRUE_RPC_ETHEREUM (set) differ");
    for (const value of Object.values(secrets)) expect(message).not.toContain(value);
  });

  it("cover the per-chain RPC and vault factory variables", () => {
    const c = loadConfig({
      ACCRUE_RPC_BSC: "https://a.example,https://b.example",
      ACCRUE_RPC_SOLANA_DEVNET: "https://dev.example",
      ACCRUE_VAULT_FACTORY_BSC_TESTNET: "0x00000000000000000000000000000000000000aa",
      DIVERSIFY_VAULT_FACTORY_SEPOLIA: "0x00000000000000000000000000000000000000bb",
    });
    expect(c.rpc.bsc).toEqual(["https://a.example", "https://b.example"]);
    expect(c.rpc["solana-devnet"]).toEqual(["https://dev.example"]);
    expect(c.vaultFactory["bsc-testnet"]).toBe("0x00000000000000000000000000000000000000aa");
    expect(c.vaultFactory.sepolia).toBe("0x00000000000000000000000000000000000000bb");
    expect(c.deprecatedEnv).toEqual([
      "ACCRUE_RPC_BSC is deprecated, use DIVERSIFY_RPC_BSC (support ends in 0.4.0)",
      "ACCRUE_RPC_SOLANA_DEVNET is deprecated, use DIVERSIFY_RPC_SOLANA_DEVNET (support ends in 0.4.0)",
      "ACCRUE_VAULT_FACTORY_BSC_TESTNET is deprecated, use DIVERSIFY_VAULT_FACTORY_BSC_TESTNET (support ends in 0.4.0)",
    ]);
  });

  it("allow no-login mode only on a loopback host, whichever name sets it", () => {
    expect(loadConfig({ ACCRUE_AUTH: "none" }).authMode).toBe("none");
    expect(loadConfig({ ACCRUE_AUTH: "none", DIVERSIFY_HOST: "::1" }).authMode).toBe("none");
    expect(() => loadConfig({ ACCRUE_AUTH: "none", ACCRUE_HOST: "0.0.0.0" })).toThrow(/only allowed when DIVERSIFY_HOST is a loopback/);
    expect(() => loadConfig({ DIVERSIFY_AUTH: "none", ACCRUE_HOST: "192.168.1.5" })).toThrow(/loopback/);
  });

  it("let a new image start with an old docker-compose.yml (same host and data directory under both names)", () => {
    // The new Dockerfile sets DIVERSIFY_HOST and DIVERSIFY_DATA_DIR; a 0.2.x compose file sets the ACCRUE_* ones.
    const image = { NODE_ENV: "production", DIVERSIFY_HOST: "0.0.0.0", DIVERSIFY_DATA_DIR: "/data" };
    const oldCompose = { ACCRUE_HOST: "0.0.0.0", ACCRUE_PORT: "8787", ACCRUE_DATA_DIR: "/data" };
    const c = loadConfig({ ...image, ...oldCompose });
    expect(c.host).toBe("0.0.0.0");
    expect(c.port).toBe(8787);
    expect(c.dataDir).toMatch(/[\\/]data$/);
    expect(c.deprecatedEnv).toEqual(["ACCRUE_PORT is deprecated, use DIVERSIFY_PORT (support ends in 0.4.0)"]);
    // A data directory of one's own under the old name differs from the image default: refused, nothing is touched.
    expect(() => loadConfig({ ...image, ...oldCompose, ACCRUE_DATA_DIR: "/data/engine" })).toThrow(
      /DIVERSIFY_DATA_DIR="\/data" and ACCRUE_DATA_DIR="\/data\/engine" differ/,
    );
  });

  it("has one helper for single reads outside the config (log level)", () => {
    expect(legacyEnvName("DIVERSIFY_LOG_LEVEL")).toBe("ACCRUE_LOG_LEVEL");
    expect(envValue({ ACCRUE_LOG_LEVEL: "debug" }, "DIVERSIFY_LOG_LEVEL")).toBe("debug");
    expect(envValue({ ACCRUE_LOG_LEVEL: "debug", DIVERSIFY_LOG_LEVEL: "warn" }, "DIVERSIFY_LOG_LEVEL")).toBe("warn");
    expect(envValue({}, "DIVERSIFY_LOG_LEVEL")).toBeUndefined();
  });
});
