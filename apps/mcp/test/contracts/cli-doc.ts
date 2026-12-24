import { fieldsOf, type Field } from "../../src/cli/args.ts";
import { consentLevels } from "../../src/cli/consent.ts";
import { isAutoConfirm, mainHelp, short } from "../../src/cli/help.ts";
import { commandOf } from "../../src/cli/names.ts";
import type { Command } from "../../src/cli/owner-commands.ts";
import { SHORT } from "../../src/cli/short.ts";

/** docs/CLI.md: every command from the registry the program itself runs on. */
const GROUPS: readonly [who: string, title: string, about: string][] = [
  ["read", "With a `read` key", "They look and change nothing."],
  ["control", "With a `control` key", "They stop and resume buying."],
  ["admin", "With an `admin` key", "They set up baskets and strategies and start buys."],
  ["full", "With a `full` key", "They send money out or trade it, within what the key allows."],
  ["owner", "Signed in as the owner", "`diversify login` in the panel; no key gets these."],
];
const CONSENT: Record<string, string> = {
  none: "asks nothing",
  confirm: "asks for consent",
  spend: "asks for consent, because it moves money or lets it move",
};

const whoOf = (c: Command): string => (c.owner?.ownerOnly ? "owner" : c.scope);
/** Text of a description in Markdown: nothing in it may start a tag or a style. */
const plain = (text: string): string => text.replace(/[<>*_]/g, (c) => `\\${c}`);
const code = (text: string): string => `\`${text}\``;

function kindOf(f: Field): string {
  if (f.types.size === 1 && f.types.has("boolean")) return "";
  if (f.words.length > 0 && f.words.length <= 8 && !f.types.has("object")) return ` <${[...(f.types.has("number") ? ["number"] : []), ...f.words].join("|")}>`;
  if (f.entries) return " <a,b,…>";
  if (f.types.size === 0 || f.types.has("object") || f.types.has("array")) return " <json>";
  return f.types.has("number") ? " <number>" : " <text>";
}

function option(c: Command, f: Field): string {
  const secret = c.owner?.secrets?.includes(f.name);
  const kind = secret ? "secret" : f.required ? "required" : "";
  const about = plain(short(f.description, 160));
  return `- ${code(`${f.option}${secret ? " <-|@file>" : kindOf(f)}`)}${kind ? ` (${kind})` : ""}${about ? `: ${about}` : ""}`;
}

function command(c: Command): string {
  const shorts = SHORT.filter(([, tool]) => tool === c.name).map(([word]) => code(word));
  const fields = fieldsOf(c.inputSchema).filter((f) => !isAutoConfirm(f));
  const levels = consentLevels(c);
  const consent = c.annotations.readOnlyHint ? "" : ` It ${levels.map((l) => CONSENT[l] ?? l).join(", or ")}.`;
  return [
    `### ${commandOf(c.name)}`,
    "",
    `${plain(c.title)}. ${plain(short(c.description, 300))}${consent}${shorts.length > 0 ? ` For people also ${shorts.join(", ")}.` : ""}`,
    ...(fields.length > 0 ? ["", ...fields.map((f) => option(c, f))] : []),
    "",
  ].join("\n");
}

export function cliDoc(commands: readonly Command[], ownHelp: Record<string, string>): string {
  const groups = GROUPS.map(([who, title, about]) => ({ title, about, in: commands.filter((c) => whoOf(c) === who) }));
  const missed = commands.length - groups.reduce((n, g) => n + g.in.length, 0);
  if (missed > 0) throw new Error(`${missed} commands need a key no group of docs/CLI.md is for.`);
  const block = (text: string) => ["```text", text.trimEnd(), "```", ""].join("\n");
  return [
    "# diversify: every command",
    "",
    "<!-- Made from the commands themselves by `pnpm contracts:update`. Do not edit: a test compares it. -->",
    "",
    "What the program knows about itself, for reading and searching. How it is meant to be used: [apps/mcp/README.md](../apps/mcp/README.md);",
    "why it is so, and what the exit codes promise: [design/cli.md](design/cli.md); for an AI agent: `diversify guide`.",
    "`diversify help <command> --full` has the complete text of a command, `--json` its schemas.",
    "",
    block(mainHelp(commands.length)),
    "## The program's own commands",
    "",
    "`login`, `logout`, `status`, `profiles`, `mcp`, `watch`, `apply`, `guide`, `help`, `commands`, `completion`, `version`.",
    "",
    ...Object.values(ownHelp).map(block),
    ...groups.flatMap((g) => [`## ${g.title}`, "", `${g.about}`, "", ...g.in.map(command)]),
  ]
    .join("\n")
    .trimEnd()
    .concat("\n");
}
