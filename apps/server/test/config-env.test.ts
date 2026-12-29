import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FormerEnvError } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";

const SERVER = fileURLToPath(new URL("..", import.meta.url));

/** Up to 0.2.x the variables were named ACCRUE_*. Since 0.4.0 one that is still set stops the start (see UPGRADING.md). */
describe("former ACCRUE_* environment variables", () => {
  it("stop the server, which names each with its new name", () => {
    const run = () => loadConfig({ ACCRUE_PORT: "9001", ACCRUE_CHAINS: "mock,bsc", DIVERSIFY_ALLOW_LIVE: "true" });
    expect(run).toThrow(FormerEnvError);
    expect(run).toThrow(/ACCRUE_PORT is now DIVERSIFY_PORT; ACCRUE_CHAINS is now DIVERSIFY_CHAINS\./);
    expect(run).not.toThrow(/ALLOW_LIVE/);
  });

  it("stop it also when empty, or when the new name holds the same value", () => {
    expect(() => loadConfig({ ACCRUE_PORT: "" })).toThrow(FormerEnvError);
    expect(() => loadConfig({ DIVERSIFY_PORT: "9001", ACCRUE_PORT: "9001" })).toThrow(/remove it where the DIVERSIFY_ name is set as well/);
  });

  it("cover keys, per-chain RPC and vault factories, and no value is ever shown", () => {
    const former = {
      ACCRUE_JUPITER_API_KEY: "jup-secret",
      ACCRUE_MASTER_PASSWORD_FILE: "/run/secrets/old",
      ACCRUE_RPC_BSC: "https://bsc.example/v2/secret",
      ACCRUE_RPC_SOLANA_DEVNET: "https://dev.example/secret",
      ACCRUE_VAULT_FACTORY_BSC_TESTNET: "0x00000000000000000000000000000000000000aa",
      ACCRUE_LOG_LEVEL: "debug",
    };
    let message = "";
    try {
      loadConfig(former);
    } catch (error) {
      message = (error as Error).message;
    }
    for (const [name, value] of Object.entries(former)) {
      expect(message).toContain(`${name} is now ${name.replace("ACCRUE_", "DIVERSIFY_")}`);
      expect(message).not.toContain(value);
    }
  });

  it("reads the current names", () => {
    const c = loadConfig({ DIVERSIFY_PORT: "9001", DIVERSIFY_CHAINS: "mock,bsc", DIVERSIFY_RPC_BSC: "https://a.example,https://b.example" });
    expect(c).toMatchObject({ port: 9001, chains: ["mock", "bsc"] });
    expect(c.rpc.bsc).toEqual(["https://a.example", "https://b.example"]);
  });

  it("allow no-login mode only on a loopback host", () => {
    expect(loadConfig({ DIVERSIFY_AUTH: "none" }).authMode).toBe("none");
    expect(loadConfig({ DIVERSIFY_AUTH: "none", DIVERSIFY_HOST: "::1" }).authMode).toBe("none");
    expect(() => loadConfig({ DIVERSIFY_AUTH: "none", DIVERSIFY_HOST: "0.0.0.0" })).toThrow(/only allowed when DIVERSIFY_HOST is a loopback/);
  });

  it.each(["src/main.ts", "src/cli.ts"])("%s ends with that message alone and touches no data", (entry) => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-env-"));
    try {
      const run = spawnSync(process.execPath, [entry, "status"], {
        cwd: SERVER,
        encoding: "utf8",
        // An engine that did start would run on: the timeout ends it, on a port of its own.
        timeout: 20_000,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DIVERSIFY_DATA_DIR: dir, DIVERSIFY_PORT: "0", ACCRUE_CHAINS: "mock" },
      });
      expect(run).toMatchObject({ status: 1, stdout: "" });
      expect(run.stderr).toMatch(/^Former setting names: ACCRUE_CHAINS is now DIVERSIFY_CHAINS\.[^\n]*\n$/);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
