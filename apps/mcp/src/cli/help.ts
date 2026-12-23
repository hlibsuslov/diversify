import { z } from "zod";
import type { Tool } from "../toolkit.ts";
import { fieldsOf, type Field } from "./args.ts";
import { consentLevels } from "./consent.ts";
import { commandOf } from "./names.ts";

const firstSentence = (text: string): string => /^.*?[.:](?=\s|$)/s.exec(text)?.[0].replace(/:$/, ".") ?? text;
const short = (text: string, max: number): string => {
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

export const mainHelp = (count: number): string => `diversify: the engine's API as commands

Usage: diversify <command> [--option value ...]

  diversify get-overview                     mode, emergency stop, vault, networks
  diversify emergency-stop --reason "..."    stop buying now
  diversify commands                         all ${count} commands
  diversify help <command>                   one command and its options

Options for every command:
  --json        the full result as JSON on stdout
  --args JSON   all arguments as one JSON object (or @file, or - for stdin)
  --dry-run     show the request and what would change; send nothing
  --yes, -y     consent to a change without being asked
  --no-input    never ask, even in a terminal

DIVERSIFY_URL and DIVERSIFY_API_KEY say which engine and with which key.
Exit codes: 0 done, 1 refused or failed, 2 wrong call, 3 needs the owner's consent, 4 key missing or too narrow, 75 try later.
`;

export function commandHelp(tool: Tool, full: boolean): string {
  const levels = consentLevels(tool);
  // The CLI answers a tool's "confirm: true" itself, from --yes or the question.
  const fields = fieldsOf(tool.inputSchema).filter((f) => !isAutoConfirm(f));
  const rows = fields.map(
    (f) => [`  ${f.option}${placeholder(f)}`, `${f.required ? "(required) " : ""}${full ? f.description : short(f.description, 90)}`] as const,
  );
  const width = Math.min(34, Math.max(0, ...rows.map(([left]) => left.length)));
  const consent = levels.includes("spend")
    ? levels.length > 1
      ? "\nCan spend money, depending on the options: then the CLI refuses; use the panel or MCP."
      : "\nSpends money: the CLI refuses it; use the panel or MCP."
    : levels.includes("confirm")
      ? `\n${levels.length > 1 ? "May ask" : "Asks"} for consent: type yes, or pass --yes.`
      : "";
  const example = [
    `diversify ${commandOf(tool.name)}`,
    ...fields.filter((f) => f.required).map((f) => `${f.option}${f.types.size === 1 && f.types.has("boolean") ? "" : ` ${f.words[0] ?? "…"}`}`),
  ].join(" ");
  return [
    `${commandOf(tool.name)}: ${tool.title} (${tool.scope} key)`,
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

/** `confirm: true` that a tool only accepts as true: the CLI's own consent stands for it. */
export const isAutoConfirm = (f: Field): boolean => f.name === "confirm" && f.types.size === 1 && f.types.has("boolean");

export function commandList(tools: readonly Tool[]): string {
  const width = Math.max(...tools.map((t) => t.name.length));
  return tools.map((t) => `${commandOf(t.name).padEnd(width)}  ${t.scope.padEnd(7)}  ${t.title}`).join("\n") + "\n";
}

const schemaOf = (shape: Tool["inputSchema"], io: "input" | "output") =>
  z.toJSONSchema(io === "input" ? z.strictObject(shape) : z.object(shape), { io, unrepresentable: "any" });

/** The registry for a program: what to call, with what, which key it takes and whether it asks. */
export function commandsJson(tools: readonly Tool[]): Record<string, unknown> {
  return {
    commands: tools.map((t) => ({
      name: commandOf(t.name),
      tool: t.name,
      title: t.title,
      scope: t.scope,
      readOnly: t.annotations.readOnlyHint === true,
      consent: consentLevels(t),
      inputSchema: schemaOf(t.inputSchema, "input"),
      outputSchema: t.outputSchema ? schemaOf(t.outputSchema, "output") : null,
    })),
  };
}
