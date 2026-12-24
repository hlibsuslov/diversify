import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const MCP = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { bin: Record<string, string> };

/** Starts a bin entry without an API key: it stops at the configuration check, which is enough to see what it prints. */
function start(entry: string) {
  return spawnSync(process.execPath, [entry], { cwd: MCP, encoding: "utf8", env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
}

describe("command names", () => {
  it("installs diversify-mcp, and accrue-mcp until 0.4.0", () => {
    expect(pkg.bin).toEqual({ diversify: "./src/cli.ts", "diversify-mcp": "./src/main.ts", "accrue-mcp": "./src/legacy-bin.ts" });
  });

  it("diversify-mcp reports problems under its own name", () => {
    const run = start(pkg.bin["diversify-mcp"]!);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toMatch(/^diversify-mcp: DIVERSIFY_API_KEY is not set\. [^\n]*\n$/);
  });

  it("accrue-mcp runs the same server after a deprecation warning, and keeps stdout clean", () => {
    const run = start(pkg.bin["accrue-mcp"]!);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    const lines = run.stderr.trim().split("\n");
    expect(lines[0]).toBe("accrue-mcp: warning: accrue-mcp is deprecated, use diversify-mcp (support ends in 0.4.0)");
    expect(lines[1]).toMatch(/^diversify-mcp: DIVERSIFY_API_KEY is not set/);
  });
});
