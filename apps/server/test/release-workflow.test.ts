import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = (name: string) => readFileSync(join(import.meta.dirname, "../../../.github/workflows", name), "utf8");
/** The `name: read|write` lines of every permissions block. */
const permissions = (text: string) =>
  [...text.matchAll(/^( *)permissions:\n((?:\1 +[\w-]+: (?:read|write).*\n)+)/gm)].flatMap((block) =>
    [...block[2]!.matchAll(/([\w-]+): (read|write)/g)].map((m) => `${m[1]}: ${m[2]}`),
  );

describe("the release workflow", () => {
  // GitHub starts nothing at all when a called workflow asks for more than its caller gives: v0.3.0 was never published for it.
  it("gives the checks it calls every permission they ask for", () => {
    const calling = workflow("release.yml").match(/^ {2}ci:\n(?: {4}.*\n)+/m)?.[0] ?? "";
    expect(calling).toContain("uses: ./.github/workflows/ci.yml");
    const asked = new Set(permissions(workflow("ci.yml")));
    expect(asked).toContain("contents: read");
    expect(permissions(calling)).toEqual(expect.arrayContaining([...asked]));
  });
});
