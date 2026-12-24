import { z } from "zod";
import type { Tool } from "../toolkit.ts";
import type { Command } from "./owner-commands.ts";
import { fieldsOf, type Field } from "./args.ts";
import { consentLevels } from "./consent.ts";
import { commandOf } from "./names.ts";

const firstSentence = (text: string): string => /^.*?(?<!\be\.g|\bi\.e)[.:](?=\s|$)/s.exec(text)?.[0].replace(/:$/, ".") ?? text;
/** The JSON a value has to be, when the sentence that is kept left it out: an agent can't guess it. */
const shapeOf = (description: string): string => {
  const found = /\{"[^}]*\}/.exec(description)?.[0];
  return found && !short(description, 90).includes(found.slice(0, 12)) ? ` E.g. ${found}` : "";
};
export const short = (text: string, max: number): string => {
  const line = firstSentence(text).replace(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

function placeholder(f: Field): string {
  if (f.types.size === 1 && f.types.has("boolean")) return "";
  if (f.words.length > 0 && f.words.length <= 6 && !f.types.has("object")) return ` <${f.words.join("|")}>`;
  if (f.entries) return " <a,b,…>";
  if (f.types.size === 0 || f.types.has("object") || f.types.has("array")) return " <json|@file|->";
  return f.types.has("number") ? " <number>" : " <text>";
}

export const mainHelp = (count: number): string => `diversify: your engine from the terminal

  diversify                                  interactive: type / for commands
  diversify login                            sign in, in the panel or with an API key
  diversify <command> [--option value ...]   one command, for scripts and agents

  diversify portfolio                        what you hold
  diversify run "Weekly mix"                 buy now; a name goes wherever an id does
  diversify watch                            what the engine does now, step by step
  diversify completion                       Tab for commands, options and names in bash, zsh, fish
  diversify agent setup claude-code          give an AI agent all it needs: a key you approve, the tools, the skill
  diversify connect                          only the key: approved in the panel by a code, never typed or shown
  diversify mcp add claude-code              only the tools over MCP; also Cursor, VS Code and others, here or over SSH
  diversify guide                            how an AI agent works with it (--skill: as a skill file)

  diversify check                            whether anything needs attention, for cron and agents (exit code 0 or 1)
  diversify export-setup > setup.json        baskets and strategies as a file to edit
  diversify plan setup.json                  what the file would change (apply makes the changes)

  diversify status                           who you are, the trading mode, the vault
  diversify stop --reason "..."              stop buying now
  diversify api GET /api/overview            any request to the engine's API
  diversify commands [words]                 all ${count} commands, or those about something
  diversify help <command>                   one command and its options

Options for every command:
  --json        the full result as JSON on stdout
  --pick A,B.C  only these fields of the result, as JSON
  --csv, --ids  a list as a table for a spreadsheet, or only its ids
  --wait        follow the buy or the send the command starts to its end (--timeout 10m)
  --out FILE    save the result as JSON to a new file only you can read
  --args JSON   all arguments as one JSON object (or @file, or - for stdin)
  --dry-run     show the request and what would change; send nothing
  --profile P   the sign-in saved as P (diversify login --profile P), or DIVERSIFY_PROFILE
  --yes, -y     consent to a change without being asked
  --no-input    never ask, even in a terminal

DIVERSIFY_API_KEY, when set, is used instead of the sign-in, with DIVERSIFY_URL for the engine's address.
Exit codes: 0 done, 1 refused or failed (plan: there are changes; check: something needs attention), 2 wrong call, 3 needs the owner's consent, 4 not signed in or not allowed, 5 accepted and still going, 75 try later.
`;

export function commandHelp(tool: Command, full: boolean): string {
  const levels = consentLevels(tool);
  const secrets = tool.owner?.secrets ?? [];
  // The CLI answers a tool's "confirm: true" itself, from --yes or the question.
  const fields = fieldsOf(tool.inputSchema).filter((f) => !isAutoConfirm(f));
  const rows = fields.map(
    (f) =>
      [
        `  ${f.option}${secrets.includes(f.name) ? " <-|@file>" : placeholder(f)}`,
        `${secrets.includes(f.name) ? "(secret, asked for) " : f.required ? "(required) " : ""}${full ? f.description : short(f.description, 90) + shapeOf(f.description)}`,
      ] as const,
  );
  const width = Math.min(34, Math.max(0, ...rows.map(([left]) => left.length)));
  const asks = levels.includes("none") ? "May ask" : "Asks";
  const consent = levels.includes("spend")
    ? `\nMoves money, or lets it move. ${asks} for consent: type yes, or pass --yes.`
    : levels.includes("confirm")
      ? `\n${asks} for consent: type yes, or pass --yes.`
      : "";
  const example = [
    `diversify ${commandOf(tool.name)}`,
    ...fields
      .filter((f) => f.required && !secrets.includes(f.name))
      .map((f) => `${f.option}${f.types.size === 1 && f.types.has("boolean") ? "" : ` ${f.words[0] ?? "…"}`}`),
  ].join(" ");
  return [
    `${commandOf(tool.name)}: ${tool.title} (${who(tool)})`,
    "",
    full ? tool.description : short(tool.description, 240),
    consent,
    ...(rows.length > 0 ? ["", "Options:", ...rows.map(([left, right]) => `${left.padEnd(width)}  ${right}`.trimEnd())] : []),
    "",
    `Example: ${example}`,
    ...(full ? [] : ["--full shows the complete description."]),
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n")
    .concat("\n");
}

const who = (t: Command): string => (t.owner?.ownerOnly ? "owner only: diversify login" : `${t.scope} key`);

/** `confirm: true` that a tool only accepts as true: the CLI's own consent stands for it. */
export const isAutoConfirm = (f: Field): boolean => f.name === "confirm" && f.types.size === 1 && f.types.has("boolean");

/** Commands about something: every word is in the name, the title or the description. */
export function about(tools: readonly Command[], words: readonly string[]): Command[] {
  const wanted = words.map((w) => w.toLowerCase().replaceAll("_", "-"));
  const hit = (text: string) => wanted.every((w) => text.toLowerCase().includes(w));
  const near = tools.filter((t) => hit(`${commandOf(t.name)} ${t.title}`));
  return near.length > 0 ? near : tools.filter((t) => hit(`${commandOf(t.name)} ${t.title} ${t.description}`));
}

export function commandList(tools: readonly Command[]): string {
  const width = Math.max(0, ...tools.map((t) => t.name.length));
  return tools.map((t) => `${commandOf(t.name).padEnd(width)}  ${(t.owner?.ownerOnly ? "owner" : t.scope).padEnd(7)}  ${t.title}`).join("\n") + "\n";
}

const schemaOf = (shape: Tool["inputSchema"], io: "input" | "output") =>
  z.toJSONSchema(io === "input" ? z.strictObject(shape) : z.object(shape), { io, unrepresentable: "any" });

/** The registry in short, for an agent that has to read it: one command with its options takes a line. `help <command> --json` has the schemas. */
export function commandsBrief(tools: readonly Command[]): Record<string, unknown> {
  return {
    commands: tools.map((t) => ({
      name: commandOf(t.name),
      title: t.title,
      scope: t.owner?.ownerOnly ? "owner" : t.scope,
      readOnly: t.annotations.readOnlyHint === true,
      consent: consentLevels(t),
      required: fieldsOf(t.inputSchema)
        .filter((f) => f.required && !isAutoConfirm(f))
        .map((f) => f.option),
      optional: fieldsOf(t.inputSchema)
        .filter((f) => !f.required)
        .map((f) => f.option),
    })),
  };
}

/** The registry for a program: what to call, with what, which key it takes and whether it asks. */
export function commandsJson(tools: readonly Command[]): Record<string, unknown> {
  return {
    commands: tools.map((t) => ({
      name: commandOf(t.name),
      tool: t.name,
      title: t.title,
      description: t.description,
      scope: t.owner?.ownerOnly ? "owner" : t.scope,
      secrets: t.owner?.secrets ?? [],
      readOnly: t.annotations.readOnlyHint === true,
      consent: consentLevels(t),
      inputSchema: schemaOf(t.inputSchema, "input"),
      outputSchema: t.outputSchema ? schemaOf(t.outputSchema, "output") : null,
    })),
  };
}
