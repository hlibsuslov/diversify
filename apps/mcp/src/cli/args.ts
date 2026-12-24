import { redactRpcUrl } from "@diversify/shared";
import { z } from "zod";
import { droppedFields, type Shape } from "../toolkit.ts";
import { usageError } from "./exit.ts";
import { optionOf, suggestion } from "./names.ts";

/** Options of the CLI itself. A tool's argument of the same name wins (replan-strategy has a --dry-run of its own). */
export interface GlobalFlags {
  json: boolean;
  yes: boolean;
  noInput: boolean;
  dryRun: boolean;
  help: boolean;
  full: boolean;
  /** Follow what the command started until it is over. */
  wait: boolean;
  /** A list as a table for a spreadsheet. */
  csv: boolean;
  /** Only the ids of a list, a line each. */
  ids: boolean;
  /** How long to follow it, as typed. */
  timeout: string | null;
  /** Only these fields of the result, as JSON. */
  pick: string | null;
  /** Where to save the result as JSON instead of printing it. */
  out: string | null;
}
const GLOBALS: Record<string, Exclude<keyof GlobalFlags, "out" | "timeout" | "pick">> = {
  "--json": "json",
  "--yes": "yes",
  "-y": "yes",
  "--no-input": "noInput",
  "--dry-run": "dryRun",
  "--help": "help",
  "-h": "help",
  "--full": "full",
  "--wait": "wait",
  "--csv": "csv",
  "--ids": "ids",
};
export const GLOBAL_OPTIONS = [...Object.keys(GLOBALS), "--out", "--pick", "--timeout", "--profile"];

export const noFlags = (): GlobalFlags => ({
  json: false,
  yes: false,
  noInput: false,
  dryRun: false,
  help: false,
  full: false,
  wait: false,
  csv: false,
  ids: false,
  timeout: null,
  pick: null,
  out: null,
});

/** Where a value may come from besides the command line. */
export interface ArgSources {
  readFile(path: string): string;
  readStdin(): Promise<string>;
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  items?: JsonSchema;
};

/** What a schema accepts, as far as reading one word of a command line needs to know. */
export interface Field {
  name: string;
  option: string;
  required: boolean;
  description: string;
  /** JSON types accepted: string, number, boolean, null, object, array. */
  types: Set<string>;
  /** Accepted words, when the schema lists them. */
  words: string[];
  /** For a list of plain values: what one entry may be. Null for a list of objects. */
  entries: Set<string> | null;
}

function typesOf(s: JsonSchema): Set<string> {
  const out = new Set<string>();
  for (const t of [s.type ?? []].flat()) out.add(t === "integer" ? "number" : t);
  for (const v of [...(s.enum ?? []), ...(s.const === undefined ? [] : [s.const])]) out.add(v === null ? "null" : typeof v);
  for (const sub of [...(s.anyOf ?? []), ...(s.oneOf ?? []), ...(s.allOf ?? [])]) for (const t of typesOf(sub)) out.add(t);
  return out;
}

/** What an entry of a list is, also of one that may be null. */
function itemsOf(s: JsonSchema): JsonSchema | undefined {
  const some = (s.anyOf ?? []).filter((x) => x.type !== "null");
  return s.items ?? (some.length === 1 ? some[0]!.items : undefined);
}

function wordsOf(s: JsonSchema): string[] {
  return [...(s.enum ?? []), ...(s.const === undefined ? [] : [s.const]), ...(s.anyOf ?? s.oneOf ?? []).flatMap(wordsOf)].filter(
    (v): v is string => typeof v === "string",
  );
}

/** Read once for each command: the prompt asks at every key, and a big schema takes long enough to be felt. */
const read = new WeakMap<Shape, readonly Field[]>();
export function fieldsOf(shape: Shape): readonly Field[] {
  const known = read.get(shape);
  if (known) return known;
  const fields = Object.entries(shape).map(([name, schema]) => {
    const json = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as JsonSchema;
    const types = typesOf(json);
    const items = itemsOf(json);
    const entries = items ? typesOf(items) : null;
    return {
      name,
      option: `--${optionOf(name)}`,
      required: !schema.safeParse(undefined).success,
      description: schema.description ?? "",
      types,
      words: wordsOf(json),
      entries: entries && entries.size > 0 && !entries.has("object") && !entries.has("array") ? entries : null,
    };
  });
  read.set(shape, fields);
  return fields;
}

const isStructured = (f: Field) => f.types.size === 0 || f.types.has("object") || (f.types.has("array") && !f.entries);
const NUMBER = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/** One word as the schema's type; what doesn't fit stays text, for the schema to refuse by name. */
function plain(word: string, types: Set<string>): unknown {
  if (word === "null" && types.has("null")) return null;
  if (types.has("number") && NUMBER.test(word)) return Number(word);
  if (types.has("boolean") && (word === "true" || word === "false")) return word === "true";
  return word;
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The text itself is not repeated: it may be a file the user did not mean to show.
    throw usageError(`${what} is not valid JSON.`, `Quote it for the shell ('{"a":1}'), or pass a file: @file.json, or - for stdin.`);
  }
}

/** A list with what one more option names: `a,b`, JSON, or null where the field takes it. */
async function listWith(
  field: Field,
  typed: string,
  before: unknown[] | null | undefined,
  load: (value: string, what: string) => Promise<string>,
): Promise<unknown[] | null> {
  const none = typed === "null" && field.types.has("null");
  if (before === null || (none && before)) throw usageError(`${field.option} is null or a list, not both.`);
  if (none) return null;
  const raw = await load(typed, field.option);
  const entries = field.entries!;
  if (raw.trimStart().startsWith("[")) return [...(before ?? []), ...(parseJson(raw, field.option) as unknown[])];
  // "Yes, enable it" is one text, not two: guessing would send something else than what was typed.
  if (entries.has("string") && /,\s*[^\s,]/.test(raw) && /,[ \t]/.test(raw)) {
    throw usageError(
      `${field.option}: a comma followed by a space can be a separator or part of a text.`,
      `Write a list as a,b or as JSON: ${field.option} '["Yes, do it","No"]'.`,
    );
  }
  const words = raw
    .split(/[,\n]/)
    .map((w) => w.trim())
    .filter((w) => w !== "");
  return [...(before ?? []), ...words.map((w) => plain(w, entries))];
}

export interface ParsedArgs {
  flags: GlobalFlags;
  args: Record<string, unknown>;
}

/** What a word without an option may stand for. */
export interface Bare {
  /** The field that takes it as a name, of several words if need be. */
  main: Field | null;
  /** Fields of which it may be one of the words they list. */
  listed: readonly Field[];
}

/** --strategy for --strategy-id, --slippage (in percent) for --slippage-bps: how a person would say it. Null: there is no shorter way. */
export function friendlyOf(f: Field, all: readonly Field[]): { option: string; percent: boolean } | null {
  const percent = /(?:Bps)$/.test(f.name) && f.types.has("number");
  if (!percent && !/[a-z]Id$/.test(f.name)) return null;
  const option = f.option.replace(/-(?:bps|id)$/, "");
  return option !== f.option && !GLOBAL_OPTIONS.includes(option) && !all.some((x) => x.option === option || `--${x.name}` === option)
    ? { option, percent }
    : null;
}
const PERCENT = /^(\d+\.?\d*|\.\d+)%?$/;

const SECRET = /password|mnemonic|private_?key|bot_?token|secret|^current$|^next$|^keys$/i;
/** Whether JSON names a secret anywhere in it, by the names the engine's routes use. */
export const holdsSecret = (v: unknown): boolean =>
  typeof v === "object" && v !== null && Object.entries(v).some(([k, x]) => (SECRET.test(k) && x !== null && x !== "") || holdsSecret(x));
/** The same with every secret covered, for the screen. */
export const covered = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(covered)
    : typeof v === "object" && v !== null
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET.test(k) && x !== null ? "(hidden)" : k === "rpc" ? rpcHosts(x) : covered(x)]))
      : v;
/** RPC addresses often hold a provider's key. */
const rpcHosts = (v: unknown): unknown =>
  typeof v === "string"
    ? redactRpcUrl(v)
    : Array.isArray(v)
      ? v.map(rpcHosts)
      : typeof v === "object" && v !== null
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rpcHosts(x)]))
        : v;

const secretTyped = (option: string) =>
  usageError(
    `${option} is a secret, so it is not taken from the command line: it would stay in the shell's history.`,
    `Leave it out and type it when asked. In a script: ${option} - (stdin) or ${option} @file.`,
  );

/** The words after a command, read by the tool's own input schema. Values are checked by the schema afterwards (checkArgs). */
export async function parseArgs(
  words: readonly string[],
  shape: Shape,
  sources: ArgSources,
  special: { secrets?: readonly string[]; files?: readonly string[]; bare?: Bare } = {},
): Promise<ParsedArgs> {
  const { secrets = [], files = [], bare = { main: null, listed: [] } } = special;
  const fields = fieldsOf(shape);
  const byOption = new Map<string, Field>();
  for (const f of fields) {
    byOption.set(f.option, f);
    byOption.set(`--${f.name}`, f);
  }
  const inPercent = new Set<string>();
  for (const f of fields) {
    const friendly = friendlyOf(f, fields);
    if (!friendly) continue;
    byOption.set(friendly.option, f);
    if (friendly.percent) inPercent.add(friendly.option);
  }
  const named: string[] = [];
  const flags = noFlags();
  const args: Record<string, unknown> = {};
  const given = new Set<string>();
  let base: Record<string, unknown> = {};
  let stdinUsed = false;

  /** JSON typed on the line may hold anything but a secret. */
  const noSecretIn = (raw: string, value: unknown, option: string) => {
    if (raw !== "-" && !raw.startsWith("@") && holdsSecret(value)) throw secretTyped(option);
    return value;
  };
  const load = async (value: string, option: string): Promise<string> => {
    if (value === "-") {
      if (stdinUsed) throw usageError("Only one option can read stdin (-).");
      stdinUsed = true;
      return sources.readStdin();
    }
    if (!value.startsWith("@")) return value;
    try {
      return sources.readFile(value.slice(1));
    } catch {
      // For a secret the name may be the secret itself, typed after a stray "@".
      throw usageError(`${option}: cannot read the file${secrets.some((s) => option === `--${optionOf(s)}`) ? "" : ` ${value.slice(1)}`}.`);
    }
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word === "--") {
      if (i + 1 < words.length) throw usageError(`Unexpected value after --: this command takes only named options.`);
      break;
    }
    const eq = word.startsWith("--") ? word.indexOf("=") : -1;
    const option = eq < 0 ? word : word.slice(0, eq);
    const inline = eq < 0 ? undefined : word.slice(eq + 1);
    // A following word is this option's value unless it is an option itself; "-5" and "-" (stdin) are values.
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = words[i + 1];
      if (next === undefined || next.startsWith("--") || Object.hasOwn(GLOBALS, next)) {
        throw usageError(`${option} needs a value.`, next === undefined ? null : `If the value starts with a dash, write ${option}=<value>.`);
      }
      i++;
      return next;
    };

    const field = byOption.get(option);
    if (field) {
      const list = field.entries !== null;
      if (given.has(field.name) && !list) throw usageError(`${field.option} is given twice.`);
      given.add(field.name);
      if (secrets.includes(field.name)) {
        const typed = value();
        // On the command line it would stay in the shell's history and in the list of processes.
        if (typed !== "-" && !typed.startsWith("@")) throw secretTyped(field.option);
        args[field.name] = (await load(typed, field.option)).replace(/\r?\n$/, "");
      } else if (files.includes(field.name)) {
        args[field.name] = await load(value(), field.option);
      } else if (field.types.size === 1 && field.types.has("boolean")) {
        const next = words[i + 1];
        if (inline !== undefined) args[field.name] = plain(inline, field.types);
        else if (next === "true" || next === "false") {
          args[field.name] = next === "true";
          i++;
        } else args[field.name] = true;
      } else if (list) {
        args[field.name] = await listWith(field, value(), args[field.name] as unknown[] | null | undefined, load);
      } else if (isStructured(field)) {
        const raw = value();
        // A field that also takes a plain word ("auto") keeps it as it is.
        const isWord = !/^[@[{-]/.test(raw) && (field.words.includes(raw) || (raw !== "null" && field.types.has("string")));
        args[field.name] = isWord ? raw : noSecretIn(raw, parseJson(await load(raw, field.option), field.option), field.option);
      } else if (inPercent.has(option)) {
        const share = PERCENT.exec(value())?.[1];
        if (share === undefined) throw usageError(`${option} takes percent, for example ${option} 1.5.`);
        // Rounded, 0.001% would be nothing.
        if (/\.\d\d\d*[1-9]/.test(share)) throw usageError(`${option} goes in steps of 0.01 percent.`);
        args[field.name] = Math.round(Number(share) * 100);
      } else args[field.name] = plain(value(), field.types);
      continue;
    }
    if (option.startsWith("--no-")) {
      const off = byOption.get(`--${option.slice(5)}`);
      if (off?.types.has("boolean")) {
        if (inline !== undefined) throw usageError(`${option} takes no value.`);
        if (given.has(off.name)) throw usageError(`${off.option} is given twice.`);
        given.add(off.name);
        args[off.name] = false;
        continue;
      }
    }
    if (option === "--args") {
      const typed = value();
      const parsed = parseJson(await load(typed, "--args"), "--args");
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw usageError("--args takes a JSON object.");
      const shown = typed !== "-" && !typed.startsWith("@") && secrets.find((s) => Object.hasOwn(parsed, s));
      if (shown) throw secretTyped(`--${optionOf(shown)}`);
      noSecretIn(typed, parsed, "--args");
      base = { ...base, ...parsed };
      continue;
    }
    if (option === "--out" || option === "--pick" || option === "--timeout") {
      flags[option.slice(2) as "out" | "pick" | "timeout"] = value();
      continue;
    }
    if (Object.hasOwn(GLOBALS, option)) {
      if (inline !== undefined) throw usageError(`${option} takes no value.`);
      flags[GLOBALS[option]!] = true;
      continue;
    }
    // Only the name is repeated: the value could be a secret typed in the wrong place.
    if (word.startsWith("-") && word !== "-") {
      throw usageError(
        `Unknown option ${option}.${suggestion(option.replace(/^-+/, ""), [...fields.map((f) => f.option.slice(2)), "args"], "--")}`,
        `It takes ${[...fields.map((f) => f.option), "--args"].join(", ")}, and what diversify --help lists for every command.`,
      );
    }
    const listed = bare.listed.filter((f) => !given.has(f.name) && f.words.includes(word));
    if (listed.length === 1) {
      given.add(listed[0]!.name);
      args[listed[0]!.name] = word;
      continue;
    }
    if (bare.main && word !== "-") {
      named.push(word);
      continue;
    }
    throw usageError("Unexpected value: this command takes only named options.", "Write --name value; --help lists the options.");
  }
  if (named.length > 0) {
    const { name, option } = bare.main!;
    if (given.has(name) || base[name] !== undefined) throw usageError(`Unexpected value: ${option} is given already.`, "Quote a value of several words.");
    args[name] = named.join(" ");
  }
  return { flags, args: { ...base, ...args } };
}

/**
 * Every argument against the tool's schema, unknown ones refused; the messages name options, not fields. The tool gets the
 * arguments as they were typed and parses them itself: a schema's defaults and transforms are applied once.
 */
export function checkArgs(args: Record<string, unknown>, shape: Shape): void {
  const parsed = z.strictObject(shape).safeParse(args);
  if (parsed.success) {
    const dropped = droppedFields(args, parsed.data);
    if (dropped.length > 0) throw usageError(`unknown field ${dropped.join(", ")}.`, "Nothing was done. diversify commands --json has the schema.");
    return;
  }
  const names = Object.keys(shape);
  const lines = parsed.error.issues.map((issue) => {
    if (issue.code === "unrecognized_keys" && issue.path.length === 0) return `unknown argument ${issue.keys.join(", ")}.${suggestion(issue.keys[0]!, names)}`;
    const [head, ...rest] = issue.path;
    const where = head === undefined ? "input" : `--${optionOf(String(head))}${rest.length > 0 ? ` (${rest.join(".")})` : ""}`;
    return head !== undefined && rest.length === 0 && args[String(head)] === undefined ? `${where} is required` : `${where}: ${issue.message}`;
  });
  throw usageError(lines.join("; "));
}

/** `--profile name` anywhere on the line; the last one counts, over DIVERSIFY_PROFILE. */
export function takeProfile(argv: readonly string[]): { words: string[]; profile: string | null } {
  const words: string[] = [];
  let profile: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (word === "--profile" || word.startsWith("--profile=")) {
      const name = word === "--profile" ? argv[++i] : word.slice("--profile=".length);
      if (!name || name.startsWith("-")) throw usageError("--profile needs a name.", "diversify profiles lists them.");
      profile = name;
    } else words.push(word);
  }
  return { words, profile };
}
