import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openDb } from "../../src/db/db.ts";
import { expectContract } from "./snapshot.ts";

const SRC = join(import.meta.dirname, "../../src");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".ts"))
  .sort()
  .map((path) => ({ path, text: readFileSync(join(SRC, path), "utf8") }));
const sources = files.map((f) => f.text);
/** The clients of outside services have params and plans of their own, which are never stored. */
const storing = files.filter((f) => !/^(chains|tokens|market)\b/.test(f.path)).map((f) => f.text);

const unique = (list: Iterable<string>) => [...new Set(list)].sort();

/** The text between the bracket at `open` and the one that closes it. Good enough for the calls below: none has a bracket in a string. */
function inside(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ("([{".includes(text[i]!)) depth++;
    else if (")]}".includes(text[i]!) && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** The first of a call's arguments. */
function firstArgument(args: string): string {
  let depth = 0;
  for (let i = 0; i < args.length; i++) {
    if ("([{".includes(args[i]!)) depth++;
    else if (")]}".includes(args[i]!)) depth--;
    else if (args[i] === "," && depth === 0) return args.slice(0, i);
  }
  return args;
}

/** Every text in a piece of code as a key is stored, with what changes from row to row as `*`: `op:*`. */
const texts = (code: string): string[] => [...code.matchAll(/"([^"\n]*)"|`([^`]*)`/g)].map((m) => (m[1] ?? m[2]!).replace(/\$\{[^}]*\}/g, "*"));

/** What a name stands for in a file: the value of a constant or a loop variable, or the body of a function. */
function declarations(name: string, file: string): string[] {
  const values = [...file.matchAll(new RegExp(`const ${name}(?:: [^=;]+)? (?:=|of) ([^;]+?)(?:;|\\) \\{)`, "g"))].map((m) => m[1]!);
  const functions = [...file.matchAll(new RegExp(`function ${name}\\(`, "g"))].map((m) => {
    const signatureEnd = file.indexOf(" {\n", m.index);
    return inside(file, signatureEnd + 1);
  });
  return [...values, ...functions];
}

/** The keys an argument may be: its own text, else that of the names in it that say they are keys (KEY, cooldownKey), looked up in its file first and then in every file. */
function keysOf(argument: string, file: string, seen = new Set<string>()): string[] {
  const own = texts(argument);
  if (own.length > 0) return own;
  for (const [name] of argument.matchAll(/\b\w*(?:key|kv)\w*/gi)) {
    if (seen.has(name)) continue;
    seen.add(name);
    const here = declarations(name, file).map((d) => [d, file] as const);
    const found = here.length > 0 ? here : sources.flatMap((f) => declarations(name, f).map((d) => [d, f] as const));
    const keys = found.flatMap(([d, f]) => keysOf(d, f, seen));
    if (keys.length > 0) return keys;
  }
  return [];
}

/** The keys of the `settings` table the source reads and writes; `unresolved` are calls this can't follow. */
function settingsKeys(): { keys: string[]; unresolved: string[] } {
  const keys: string[] = [];
  const unresolved: string[] = [];
  for (const file of sources)
    for (const call of file.matchAll(/\.[gs]etKv(?:<(?:[^<>()]|<(?:[^<>]|<[^<>]*>)*>)*>)?\(/g)) {
      const argument = firstArgument(inside(file, call.index + call[0].length - 1));
      const found = keysOf(argument, file);
      if (found.length === 0) unresolved.push(argument.split("\n").join(" ").trim().slice(0, 80));
      keys.push(...found);
    }
  return { keys: unique(keys.filter((k) => /^[A-Za-z]/.test(k))), unresolved: unique(unresolved) };
}

/** The JSON fields of a stored column the source names: `params.x`, `params?.x` and `json_extract(params, '$.x')`. */
function jsonKeys(column: string): string[] {
  const read = new RegExp(`\\b${column}(?:\\?)?\\.([A-Za-z]\\w*)|json_(?:extract|set|remove)\\((?:\\w+\\.)?${column}, '\\$\\.(\\w+)`, "g");
  return unique(storing.flatMap((f) => [...f.matchAll(read)].map((m) => (m[1] ?? m[2])!)));
}

it("the database: tables, indexes, the keys of settings and of the JSON columns", () => {
  const db = openDb(":memory:");
  const schema = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name").all() as { sql: string }[];
  const { user_version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  db.close();
  const settings = settingsKeys();
  expect(settings.unresolved).toEqual([]);
  expectContract("db", {
    version: user_version,
    schema: schema.map((s) => ({ ...s, sql: s.sql.replace(/\s+/g, " ") })),
    settings: settings.keys,
    params: jsonKeys("params"),
    plan: jsonKeys("plan"),
  });
});
