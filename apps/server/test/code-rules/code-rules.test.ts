import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import exceptions from "./exceptions.json" with { type: "json" };

/**
 * What keeps the code from growing back together (docs/design/refactoring.md). Every exception is in exceptions.json, and the list only
 * gets shorter: a test fails when an exception grew and when it is no longer needed.
 */

const ROOT = join(import.meta.dirname, "../../../..");
const SERVER = "apps/server/src/";
const MAX_COMPLEXITY = 25;
const MAX_LINES = 120;
const MAX_COMPONENT_LINES = 250;

const source = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const serverFiles = globSync(`${SERVER}**/*.ts`, { cwd: ROOT }).sort();

interface Measured {
  path: string;
  /** Its first line: a name when it has one, and it moves with the function when a line number doesn't. */
  name: string;
  value: number;
}

type Rule = "noExcessiveCognitiveComplexity" | "noExcessiveLinesPerFunction";

/** Every function of the sources over its limit, by Biome's own numbers (it reports from complexity 16 and 51 lines on). */
function over(rule: Rule, number: RegExp, limit: (path: string, name: string) => number): Measured[] {
  const args = ["lint", `--only=complexity/${rule}`, "--reporter=json", "--max-diagnostics=none", "apps", "packages"];
  const biome = join(ROOT, "node_modules/@biomejs/biome/bin/biome");
  const out = execFileSync(process.execPath, [biome, ...args], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
  const { diagnostics } = JSON.parse(out) as { diagnostics: { message: string; location: { path: string; start: { line: number } } }[] };
  const found = diagnostics
    .filter((d) => /^(apps|packages)\/[^/]+\/src\//.test(d.location.path))
    .sort((a, b) => a.location.path.localeCompare(b.location.path) || a.location.start.line - b.location.start.line)
    .map((d) => {
      const { path } = d.location;
      const line = source(path).split("\n")[d.location.start.line - 1]!;
      const head = line.trim().replace(/^(export |default |private |async )+/, "");
      const name = /^(?:function |const )?([\w$]+)\s*(?:[(<=:]|$)/.exec(head)?.[1] ?? head.slice(0, 80);
      const value = Number(number.exec(d.message)?.[1]);
      if (!value) throw new Error(`Biome words ${rule} differently now: ${d.message}`);
      return { path, name, value };
    })
    .filter((f) => f.value > limit(f.path, f.name));
  // Two of one name in a file are told apart by their order.
  return found.map((f, i) => {
    const before = found.slice(0, i).filter((o) => o.path === f.path && o.name === f.name).length;
    return before === 0 ? f : { ...f, name: `${f.name} #${before + 1}` };
  });
}

/** The modules a file imports, types and `import()` included, as paths under apps/server/src. */
const importsOf = (path: string): string[] =>
  [...source(path).matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)].map((m) => join(path, "..", m[1]!).slice(SERVER.length));

describe("the layers of the server", () => {
  const BELOW: Record<string, string[]> = {
    lib: ["engine", "api"],
    chains: ["engine", "api"],
    db: ["engine", "api"],
    tokens: ["engine", "api"],
    market: ["engine", "api"],
    vault: ["engine", "api"],
    engine: ["api"],
  };

  it("know nothing of the ones above them", () => {
    const upward = serverFiles.flatMap((path) => {
      const above = BELOW[path.slice(SERVER.length).split("/")[0]!] ?? [];
      return importsOf(path)
        .filter((to) => above.includes(to.split("/")[0]!))
        .map((to) => `${path.slice(SERVER.length)} -> ${to}`);
    });
    expect(upward.sort()).toEqual(exceptions.upwardImports);
  });
});

describe("signing and sending", () => {
  it("happen only where every check before them is", () => {
    const calls: Record<string, number> = {};
    for (const path of serverFiles)
      for (const m of source(path).matchAll(/(\w+)\)?!?\??\.(sign|broadcast)\(/g)) {
        if (m[1] === "this") continue; // the engine's own broadcast(), which makes the call counted here
        const key = `${path.slice(SERVER.length)} ${m[2]}`;
        calls[key] = (calls[key] ?? 0) + 1;
      }
    expect(calls).toEqual(exceptions.signing);
  });
});

describe("functions", () => {
  it(`are not harder to follow than ${MAX_COMPLEXITY}, and the old ones get no harder`, () => {
    const hard = over("noExcessiveCognitiveComplexity", /complexity of (\d+)/, () => MAX_COMPLEXITY);
    const now = Object.fromEntries(hard.map((f) => [`${f.path} ${f.name}`, f.value]));
    expect(now, "split a new function; for an old one that got simpler, write its new number or remove its line").toEqual(exceptions.complexity);
  });

  it(`are not longer than ${MAX_LINES} lines, a component of the panel ${MAX_COMPONENT_LINES}`, () => {
    const limit = (path: string, name: string) => (path.endsWith(".tsx") && /^[A-Z]/.test(name) ? MAX_COMPONENT_LINES : MAX_LINES);
    const long = over("noExcessiveLinesPerFunction", /\((\d+)\)/, limit).map((f) => `${f.path} ${f.name}`);
    expect(long.sort(), "split a new function; remove the line of an old one that got short enough").toEqual(exceptions.long);
  });
});
