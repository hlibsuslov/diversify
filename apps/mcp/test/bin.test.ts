import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const MCP = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { bin: Record<string, string> };

/** Starts a bin entry without an API key: it stops at the configuration check, which is enough to see what it prints. */
function start(entry: string, args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [entry, ...args], {
    cwd: MCP,
    encoding: "utf8",
    // One that did start would run on.
    timeout: 20_000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env },
  });
}

describe("command names", () => {
  it("installs diversify and diversify-mcp", () => {
    expect(pkg.bin).toEqual({ diversify: "./src/cli.ts", "diversify-mcp": "./src/main.ts" });
  });

  it("diversify-mcp reports problems under its own name", () => {
    const run = start(pkg.bin["diversify-mcp"]!);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toMatch(/^diversify-mcp: DIVERSIFY_API_KEY is not set\. [^\n]*\n$/);
  });

  it.each([
    ["diversify-mcp", 1, []],
    ["diversify-mcp", 1, ["--http"]],
    ["diversify", 2, ["status"]],
  ])("%s stops at a variable under its former name (exit code %i, %j)", (name, status, args) => {
    const run = start(pkg.bin[name]!, args, { ACCRUE_API_KEY: "old-secret", DIVERSIFY_API_KEY: "new-secret" });
    expect(run).toMatchObject({ status, stdout: "" });
    expect(run.stderr).toContain(`${name}: Former setting names: ACCRUE_API_KEY is now DIVERSIFY_API_KEY.`);
    expect(run.stderr).not.toMatch(/old-secret|new-secret/);
  });
});
