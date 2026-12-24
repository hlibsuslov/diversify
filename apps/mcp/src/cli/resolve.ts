import { DiversifyApiError, type DiversifyClient } from "../client.ts";
import { fieldsOf, friendlyOf, type Bare, type Field } from "./args.ts";
import { sortWords, splitLine } from "./words.ts";
import { usageError } from "./exit.ts";
import { similar } from "./names.ts";
import type { Command } from "./owner-commands.ts";
import { hasNames, sourceOf, type Choice } from "./ui/sources.ts";

/** Ids no person types: known at sight, so nothing is looked up for them. */
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** A field whose value is the id of something with a name: a strategy, a basket, a wallet. */
export const isNamed = (command: Command, f: Pick<Field, "name">): boolean => hasNames(command, f.name);

/**
 * What a word without an option may be: the name of what the command is about (`run Weekly mix`), and for a command that only reads, one of
 * the words an option of it takes (`history 90d`). Never anything else, so a key pasted in the wrong place is not sent on as a value.
 */
export function bareOf(command: Command): Bare {
  const reads = command.annotations.readOnlyHint === true;
  const secrets = command.owner?.secrets ?? [];
  const fields = fieldsOf(command.inputSchema).filter((f) => !secrets.includes(f.name));
  const named = fields.filter((f) => isNamed(command, f));
  return {
    main: named.find((f) => f.required) ?? (reads ? named[0] : undefined) ?? null,
    listed: reads ? fields.filter((f) => f.words.length > 0 && !f.types.has("object")) : [],
  };
}

/** Words the line reads as something else than a name: an option (somebody named a strategy "--yes"), or what another option lists. */
export const readOtherwise = (command: Command | undefined, word: string): boolean =>
  word.startsWith("-") || (command !== undefined && bareOf(command).listed.some((f) => f.words.includes(word)));

/** Whether a name says which one is meant: no other has it, and it is not what an id looks like, which would be another's. */
export const tells = (all: readonly Choice[], c: Choice): boolean =>
  all.filter((x) => plain(x.label) === plain(c.label)).length === 1 && !UUID.test(c.label) && !all.some((x) => x !== c && String(x.value) === c.label);

/** Whether what is chosen may be written on the line by its name. `bare`: without an option before it. */
export const goesByName = (command: Command, field: Field, all: readonly Choice[], c: Choice, bare: boolean): boolean =>
  isNamed(command, field) && tells(all, c) && !readOtherwise(bare ? command : undefined, c.label);

const plain = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
/** The one thing of that id or name; a name two things share names neither. */
export const called = (choices: readonly Choice[], typed: string): Choice[] => {
  const byId = choices.filter((c) => c.value === typed);
  return byId.length > 0 ? byId : choices.filter((c) => plain(c.label) === plain(typed));
};

/** The fields that may hold a name instead of an id. */
export const unresolved = (command: Command, args: Record<string, unknown>): Field[] =>
  fieldsOf(command.inputSchema).filter((f) => {
    const typed = args[f.name];
    return typeof typed === "string" && !UUID.test(typed) && isNamed(command, f);
  });

/**
 * Names in the place of ids, looked up. Only a whole name counts, in any case: money does not go by a guess. What was typed is not
 * repeated in the error. Answers with what was found, for whoever is to agree to it.
 */
export async function resolveNames(command: Command, args: Record<string, unknown>, api: () => DiversifyClient): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const f of unresolved(command, args)) {
    const typed = String(args[f.name]);
    let choices: Choice[];
    try {
      choices = await sourceOf(command, f.name)!(api(), args);
    } catch (error) {
      // A list this sign-in may not read: the engine itself says what it makes of the value.
      if (error instanceof DiversifyApiError && [403, 404].includes(error.status ?? 0)) continue;
      throw error;
    }
    const hits = called(choices, typed);
    const what = f.option.slice(2).replace(/-id$/, "").replaceAll("-", " ");
    if (hits.length > 1)
      throw usageError(
        `${f.option}: ${hits.length} have that name, so it says nothing.`,
        `Use the id: ${hits.map((c) => `${String(c.value)}${c.note ? ` (${c.note})` : ""}`).join(", ")}`,
      );
    const [hit] = hits;
    if (!hit) {
      const names = choices.map((c) => c.label);
      const close = similar(typed, names.map(plain)).map((n) => names.find((x) => plain(x) === n)!);
      throw usageError(
        `${f.option}: nothing here has that name or id.${close.length > 0 ? ` Did you mean ${close.join(", ")}?` : ""}`,
        names.length > 0 ? `There is ${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}.` : `There is no ${what} yet.`,
      );
    }
    args[f.name] = hit.value;
    if (hit.value !== typed) found[f.name] = hit.label;
  }
  return found;
}

/** What was typed so far for the fields that hold a name: --wallet Main, or the name that stands alone. */
function namedIn(command: Command, line: string): Record<string, string> {
  const fields = fieldsOf(command.inputSchema);
  const words = splitLine(line).words.slice(1);
  const out: Record<string, string> = {};
  for (const [i, { text }] of words.entries()) {
    const [option, inline] = text.split(/=(.*)/s) as [string, string | undefined];
    const field = option.startsWith("--") ? fields.find((f) => f.option === option || friendlyOf(f, fields)?.option === option) : undefined;
    const value = inline ?? words[i + 1]?.text;
    if (field && value !== undefined && isNamed(command, field)) out[field.name] = value;
  }
  const { main } = bareOf(command);
  const { bare } = sortWords(words, fields);
  if (main && bare.length > 0) out[main.name] ??= bare.map((w) => w.text).join(" ");
  return out;
}

/** The names to offer for a field, with what the line says already: assets are those of the wallet named in it. */
export async function namesFor(api: DiversifyClient, command: Command, field: string, line: string): Promise<Choice[]> {
  const load = sourceOf(command, field);
  if (!load) return [];
  const { [field]: _own, ...given } = namedIn(command, line);
  const args: Record<string, unknown> = {};
  for (const [name, typed] of Object.entries(given)) {
    const one: Record<string, unknown> = { [name]: typed };
    // A name that is not one yet narrows nothing, and is not sent anywhere.
    if (
      await resolveNames(command, one, () => api).then(
        () => true,
        () => false,
      )
    )
      Object.assign(args, one);
  }
  return load(api, args);
}
/** What tells two such loads apart. */
export const namesKey = (command: Command, field: string, line: string): string => {
  const { [field]: _own, ...given } = namedIn(command, line);
  return `${command.name} ${field} ${JSON.stringify(given)}`;
};
