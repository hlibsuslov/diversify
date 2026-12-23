import type { ClientConfig } from "../client.ts";
import { ConfigError, createClient, isInsecureRemote, loadConfig } from "../client.ts";
import { readScope } from "../scope.ts";
import { allowedFor, createToolContext, createTools, type Tool } from "../tools.ts";
import { checkArgs, fieldsOf, GLOBAL_OPTIONS, parseArgs, type ArgSources } from "./args.ts";
import { consentFor, phraseGiven } from "./consent.ts";
import { CliError, EXIT, exitCodeOf, outcomeUnknown, usageError, type ErrorInfo } from "./exit.ts";
import { commandHelp, commandList, commandsJson, isAutoConfirm, mainHelp } from "./help.ts";
import { commandOf, findTool, suggestion } from "./names.ts";
import { previewClient, writeText, type CaughtWrite } from "./preview.ts";
import pkg from "../../package.json" with { type: "json" };

/** Everything the CLI touches outside itself, so a test can stand in for the terminal and the engine. */
export interface CliIo extends ArgSources {
  env: Record<string, string | undefined>;
  out(text: string): void;
  err(text: string): void;
  /** stdout is a terminal: JSON is indented for reading. */
  outIsTerminal: boolean;
  /** A person can be asked: stdin and stderr are both a terminal. */
  canAsk: boolean;
  ask(question: string): Promise<string>;
  fetch?: typeof fetch;
  tools?: Tool[];
}

const OWN_COMMANDS = ["help", "commands", "version"];
const SPEND_NOTE = "Do it in the panel, or through MCP, where the plan is shown first.";

function printJson(io: CliIo, value: unknown): void {
  io.out(`${JSON.stringify(value, null, io.outIsTerminal ? 2 : undefined)}\n`);
}

function config(io: CliIo): ClientConfig {
  try {
    const c = loadConfig(io.env, "Set it in this shell's environment.");
    for (const line of c.deprecatedEnv) io.err(`diversify: warning: ${line}\n`);
    if (isInsecureRemote(c.baseUrl))
      io.err(`diversify: warning: ${c.baseUrl} is plain http on a non-local host, so the API key travels unencrypted. Use https.\n`);
    return c;
  } catch (error) {
    if (error instanceof ConfigError) throw new CliError(error.reason === "key" ? EXIT.access : EXIT.usage, "config", error.message);
    throw error;
  }
}

/** Own commands: none of them reads the settings or the network. */
function ownCommand(name: string, words: readonly string[], tools: Tool[], io: CliIo): number {
  const flags = words.filter((w) => w.startsWith("-"));
  const rest = words.filter((w) => !w.startsWith("-"));
  const allowed = name === "commands" ? ["--json", "--help", "-h"] : name === "help" ? ["--full", "--help", "-h"] : ["--help", "-h"];
  const wrong = flags.find((f) => !allowed.includes(f));
  if (wrong) throw usageError(`Unknown option ${wrong.split("=")[0]} for ${name}.`);
  if (rest.length > (name === "help" ? 1 : 0)) throw usageError(`${name} takes ${name === "help" ? "one command" : "no values"}.`);
  if (name === "version") io.out(`${pkg.version}\n`);
  else if (name === "commands") {
    if (flags.includes("--json")) printJson(io, commandsJson(tools));
    else io.out(commandList(tools));
  } else if (rest[0] === undefined || OWN_COMMANDS.includes(rest[0])) io.out(mainHelp(tools.length));
  else io.out(commandHelp(known(rest[0], tools), flags.includes("--full")));
  return EXIT.ok;
}

function known(typed: string, tools: Tool[]): Tool {
  const tool = findTool(tools, typed);
  if (tool) return tool;
  const names = [...tools.map((t) => commandOf(t.name)), ...OWN_COMMANDS];
  // What was typed is not repeated: it may be a key pasted in the wrong place.
  throw usageError(`No such command.${suggestion(typed, names)}`, "diversify commands lists them all.");
}

/** Runs the tool up to its write and returns that write, or null when it would send none. */
async function preview(tool: Tool, args: Record<string, unknown>, c: ClientConfig, io: CliIo): Promise<CaughtWrite | null> {
  const { api, caught } = previewClient(createClient(c, io.fetch));
  const result = await tool.call(args, createToolContext(api));
  const write = caught();
  if (!write && result.isError) throw failure(result);
  return write;
}

/** `repeatable`: see exitCodeOf. */
function failure(result: Awaited<ReturnType<Tool["call"]>>, repeatable = true): CliError {
  const info = (result.structuredContent as { error: ErrorInfo }).error;
  if (!repeatable && outcomeUnknown(info)) {
    const nextAction = "It may have gone through. Read the state before repeating it.";
    const error = new CliError(EXIT.failed, info.code, info.message);
    Object.assign(error.info, info, { retryable: false, nextAction });
    return error;
  }
  const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  const error = new CliError(exitCodeOf(info, repeatable), info.code, text);
  Object.assign(error.info, info);
  return error;
}

async function runTool(tool: Tool, words: readonly string[], io: CliIo, onJson: () => void): Promise<number> {
  const { flags, args } = await parseArgs(words, tool.inputSchema, io);
  if (flags.json) onJson();
  if (flags.help) {
    io.out(commandHelp(tool, flags.full));
    return EXIT.ok;
  }
  if (flags.full) throw usageError("--full goes with help.");
  if (flags.dryRun && tool.annotations.readOnlyHint) throw usageError("--dry-run is for commands that change something; this one only reads.");
  // The CLI's consent below stands for the tool's own "confirm: true".
  if (fieldsOf(tool.inputSchema).some(isAutoConfirm) && args.confirm === undefined) args.confirm = true;
  checkArgs(args, tool.inputSchema);

  const name = commandOf(tool.name);
  const consent = consentFor(tool, args);
  // Refused before the key or the network is touched, whatever --yes says.
  if (consent === "spend" && !flags.dryRun)
    throw new CliError(EXIT.consent, "owner_consent_required", `${name} spends money, and the CLI does not. ${SPEND_NOTE}`);
  const agreed = consent !== "confirm" || flags.yes || phraseGiven(tool, args);
  const ask = io.canAsk && !flags.noInput;
  if (!agreed && !ask && !flags.dryRun) {
    throw new CliError(
      EXIT.consent,
      "owner_consent_required",
      `${name} changes how the engine works, so it needs the owner's consent.`,
      "Show the change with --dry-run; once the owner agrees, repeat with --yes.",
    );
  }

  const c = config(io);
  if (flags.dryRun) {
    const write = await preview(tool, args, c, io);
    if (flags.json) printJson(io, { dryRun: true, request: write });
    else io.out(write ? `Not sent (--dry-run):\n${writeText(write)}\n` : "Nothing would be sent.\n");
    return EXIT.ok;
  }

  const api = createClient(c, io.fetch);
  if (tool.scope !== "read") {
    // An unanswered question about the scope is not a "read" key: the command goes on, and the server decides.
    const scope = await readScope(api);
    if (scope !== null && !allowedFor(scope, tool)) {
      throw new CliError(
        EXIT.access,
        "forbidden",
        `${name} needs a key with the "${tool.scope}" scope; this key has "${scope}".`,
        "Ask the owner for such a key (panel: Settings > API keys), or to do it in the panel.",
      );
    }
  }
  if (!agreed) {
    const write = await preview(tool, args, c, io);
    if (write) io.err(`${writeText(write)}\n`);
    if ((await io.ask(`Do it? Type yes: `)).trim().toLowerCase() !== "yes") throw new CliError(EXIT.consent, "owner_consent_required", "Nothing was changed.");
  }

  const result = await tool.call(args, createToolContext(api));
  if (result.isError) throw failure(result, consent === "none");
  if (flags.json) printJson(io, result.structuredContent);
  else io.out(`${result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n")}\n`);
  return EXIT.ok;
}

/** One command line to one exit code. Data goes to stdout, everything else to stderr. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  // Known before parsing too: a wrong call with --json still answers in JSON.
  let json = argv.includes("--json");
  try {
    const tools = io.tools ?? createTools();
    const [first, ...rest] = argv;
    if (first === undefined || first === "--help" || first === "-h") {
      io.out(mainHelp(tools.length));
      return EXIT.ok;
    }
    if (first === "--version") return ownCommand("version", rest, tools, io);
    if (OWN_COMMANDS.includes(first)) return ownCommand(first, rest, tools, io);
    if (first.startsWith("-")) {
      const option = first.split("=")[0]!;
      throw usageError(GLOBAL_OPTIONS.includes(option) ? `The command comes first: diversify <command> ${option}.` : `Unknown option ${option}.`);
    }
    return await runTool(known(first, tools), rest, io, () => {
      json = true;
    });
  } catch (error) {
    const known =
      error instanceof CliError
        ? error
        : new CliError(EXIT.failed, "unexpected", `Unexpected error: ${error instanceof Error ? error.message : String(error)}`);
    if (json) io.err(`${JSON.stringify({ error: known.info })}\n`);
    else
      io.err(
        `diversify: ${known.message}${known.info.nextAction && !known.message.includes(known.info.nextAction) ? `\nNext: ${known.info.nextAction}` : ""}\n`,
      );
    return known.exit;
  }
}
