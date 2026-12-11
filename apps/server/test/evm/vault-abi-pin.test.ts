import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * vault-abi.ts is pinned to a diversify-vaults release by scripts/sync-vault-abi.mjs: two header lines, then the
 * release's file byte for byte. These tests keep it that way (no hand edits) and check the script without the network.
 */
const SCRIPT = fileURLToPath(new URL("../../../../scripts/sync-vault-abi.mjs", import.meta.url));
const PINNED = fileURLToPath(new URL("../../src/chains/evm/vault-abi.ts", import.meta.url));

const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

const pinned = readFileSync(PINNED, "utf8");
const header = /^\/\/ Generated in hlibsuslov\/diversify-vaults (v\S+) \(([0-9a-f]{40})\), sha256 ([0-9a-f]{64})\.\n/.exec(pinned);
/** The release file the pinned copy carries: everything after the two header lines. */
const releaseFile = pinned.slice(pinned.indexOf("\n", pinned.indexOf("\n") + 1) + 1);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-vault-abi-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A release directory as `gh release download` leaves it, with a manifest that may be tampered with. */
function release(manifest: Record<string, unknown> = {}) {
  const [, tag, commit] = header!;
  const files = { "vault-abi.ts": sha256(releaseFile) };
  writeFileSync(join(dir, "vault-abi.ts"), releaseFile);
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ name: "diversify-vaults", version: tag!.slice(1), commit, files, ...manifest }),
  );
  return tag!;
}

describe("vault-abi.ts pinned to a diversify-vaults release", () => {
  it("carries the release file its header names", () => {
    expect(header, "pin header").not.toBeNull();
    expect(sha256(releaseFile)).toBe(header![3]);
    const check = run("--check");
    expect(check.status, check.stderr).toBe(0);
  });

  it("refuses a hand edit", () => {
    const edited = join(dir, "vault-abi.ts");
    writeFileSync(edited, pinned.replace('"name": "withdrawAll"', '"name": "withdrawAlI"'));
    const check = run("--check", "--file", edited);
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("was changed by hand");
  });

  it("refuses a file without the pin header", () => {
    const bare = join(dir, "vault-abi.ts");
    writeFileSync(bare, releaseFile);
    const check = run("--check", "--file", bare);
    expect(check.status).toBe(1);
    expect(check.stderr).toContain("no valid pin header");
  });

  it("writes the same file from the release's assets", () => {
    const tag = release();
    const out = join(dir, "pinned.ts");
    const sync = run(tag, "--from", dir, "--out", out);
    expect(sync.status, sync.stderr).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(pinned);
  });

  it("does not overwrite the file when the asset does not match the manifest", () => {
    const tag = release({ files: { "vault-abi.ts": "0".repeat(64) } });
    const out = join(dir, "pinned.ts");
    writeFileSync(out, "kept");
    const sync = run(tag, "--from", dir, "--out", out);
    expect(sync.status).toBe(1);
    expect(sync.stderr).toContain("manifest.json says");
    expect(readFileSync(out, "utf8")).toBe("kept");
  });

  it("refuses a manifest of another version or without a commit", () => {
    const out = join(dir, "pinned.ts");
    const other = run(release({ version: "9.9.9" }), "--from", dir, "--out", out);
    expect(other.status).toBe(1);
    expect(other.stderr).toContain("says version 9.9.9");
    const unstamped = run(release({ commit: null }), "--from", dir, "--out", out);
    expect(unstamped.status).toBe(1);
    expect(unstamped.stderr).toContain("has no commit");
  });
});
