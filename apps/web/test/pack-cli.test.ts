import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { packCli } from "../pack-cli.ts";

/** The `diversify` command the engine serves to other computers (ADR 0030). */
const dir = mkdtempSync(join(tmpdir(), "diversify-pack-"));
const files = new Map<string, string>();

beforeAll(async () => {
  const tar = gunzipSync(await packCli());
  for (let at = 0; at < tar.length && tar[at] !== 0; ) {
    const size = Number.parseInt(tar.toString("ascii", at + 124, at + 135), 8);
    files.set(tar.toString("ascii", at, tar.indexOf(0, at)), tar.toString("utf8", at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the client's package", () => {
  it("holds the bundle, package.json and a licence, and nothing of this machine", () => {
    expect([...files.keys()]).toEqual(["package/package.json", "package/diversify.mjs", "package/LICENSE"]);
    const pkg = JSON.parse(files.get("package/package.json")!) as Record<string, unknown>;
    expect(pkg).toEqual({
      name: "Diversify-CLI",
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      license: "MIT",
      type: "module",
      bin: { diversify: "diversify.mjs" },
      engines: { node: ">=24" },
    });
    const bundle = files.get("package/diversify.mjs")!;
    expect(bundle.startsWith("#!/usr/bin/env node\n")).toBe(true);
    for (const text of files.values()) {
      expect(text).not.toContain("sourceMappingURL");
      for (const root of [resolve(import.meta.dirname, "../../.."), tmpdir()]) expect(text.replaceAll("\\", "/")).not.toContain(root.replaceAll("\\", "/"));
    }
    // The licences of what is bundled in go with it.
    expect(files.get("package/LICENSE")).toContain("zod");
  });

  it("runs by itself and starts itself from an AI client", () => {
    const bundle = join(dir, "diversify.mjs");
    writeFileSync(bundle, files.get("package/diversify.mjs")!);
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [bundle, ...args], { cwd: dir, encoding: "utf8", env: { SystemRoot: process.env.SystemRoot, DIVERSIFY_CONFIG_DIR: dir } });
    expect(run("--help")).toContain("diversify");
    expect(run("guide", "--skill")).toContain("name: diversify");
    expect(run("version").trim()).toBe(JSON.parse(files.get("package/package.json")!).version);
    expect(run("completion", "bash")).toContain("diversify");
  }, 30_000); // Four programs started one after another, slow on a busy machine.
});
