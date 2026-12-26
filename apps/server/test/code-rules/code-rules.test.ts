import { execFileSync } from "node:child_process";
import { globSync, readFileSync, type GlobOptionsWithoutFileTypes } from "node:fs";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";
import exceptions from "./exceptions.json" with { type: "json" };

/**
 * What keeps the code from growing back together (docs/design/refactoring.md). Every exception is in exceptions.json, and the list only
 * gets shorter: a test fails when an exception grew and when it is no longer needed. An old long function may get shorter without a word.
 */

const ROOT = join(import.meta.dirname, "../../../..");
const SERVER = "apps/server/src/";
const MAX_COMPLEXITY = 25;
const MAX_LINES = 120;
const MAX_COMPONENT_LINES = 250;

const source = (path: string): string => readFileSync(join(ROOT, path), "utf8");
/** Windows answers with backslashes; the exceptions are written with slashes. */
const slashed = (path: string): string => path.replaceAll("\\", "/");
const files = (pattern: string | string[], options: Omit<GlobOptionsWithoutFileTypes, "cwd"> = {}): string[] =>
  globSync(pattern, { ...options, cwd: ROOT })
    .map(slashed)
    .sort();
const serverFiles = files(`${SERVER}**/*.ts`);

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
    .map((d) => ({ ...d, location: { ...d.location, path: slashed(d.location.path) } }))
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
  [...source(path).matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)].map((m) => posix.join(path, "..", m[1]!).slice(SERVER.length));

describe("the layers of the server", () => {
  const BELOW: Record<string, string[]> = {
    lib: ["engine", "api", "notify", "app.ts"],
    chains: ["engine", "api", "notify", "app.ts"],
    db: ["engine", "api", "notify", "app.ts"],
    tokens: ["engine", "api", "notify", "app.ts"],
    market: ["engine", "api", "notify", "app.ts"],
    vault: ["engine", "api", "notify", "app.ts"],
    // Several of its files take the type of App.
    engine: ["api", "notify"],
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
    // Whatever they are called on, but for the engine's own `this.broadcast()`, which makes the call counted here.
    const CALL =
      /(?<!\bthis)\s*(?:\.|\[")(sign|broadcast|withSecret|signTransaction|sendTransaction|sendRawTransaction)(?:"\])?\(|(?<![\w.])(signTransaction)\(/g;
    for (const path of serverFiles)
      for (const m of source(path)
        .replace(/^\s*(?:\/?\*|\/\/).*$/gm, "")
        .matchAll(CALL)) {
        const key = `${path.slice(SERVER.length)} ${m[1] ?? m[2]}`;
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
    const long = over("noExcessiveLinesPerFunction", /\((\d+)\)/, limit);
    const listed: Record<string, number> = exceptions.long;
    const now = Object.fromEntries(long.map((f) => [`${f.path} ${f.name}`, f.value]));
    const longer = Object.keys(now).filter((name) => now[name]! > (listed[name] ?? 0));
    expect(longer, "new or longer than before: split it").toEqual([]);
    const needless = Object.keys(listed).filter((name) => !(name in now));
    expect(needless, "short enough now: remove its line").toEqual([]);
  });

  it("are measured, not excused", () => {
    const RULES = /biome-ignore(?:-\w+)? lint(?:\/(?:complexity|suspicious|nursery))?(?:\/(?:noExcessive\w+|noImportCycles|noFloatingPromises))?\s*:/;
    const excused = files(["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.ts"]).filter((path) => RULES.test(source(path)));
    expect(excused).toEqual([]);
  });
});

describe("chain facts", () => {
  it("are rows of the chain tables, not names in the code", () => {
    // `=== "solana"` and `=== "mock"` are left out: they name a family or the simulator.
    const COMPARED = /[!=]==\s*"(?:ethereum|bsc)"/;
    const LISTED = /\[[^\]]*"(?:ethereum|bsc|solana)"[^\]]*"(?:ethereum|bsc|solana)"[^\]]*\]/;
    const lines: Record<string, number> = {};
    for (const path of files(["apps/*/src/**/*.{ts,tsx}", "packages/*/src/**/*.ts"], { exclude: ["apps/web/src/dev/**"] })) {
      const count = source(path)
        .replace(/^\s*(?:\/?\*|\/\/).*$/gm, "")
        .split("\n")
        .filter((line) => COMPARED.test(line) || LISTED.test(line)).length;
      if (count > 0) lines[path] = count;
    }
    expect(lines, "a new chain is a row: read the fact from CHAINS or the chain's config; where a line went, write the file's new number").toEqual(
      exceptions.chainLiterals,
    );
  });
});
