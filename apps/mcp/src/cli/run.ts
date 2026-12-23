import { Whoami } from "@diversify/shared";
import { z } from "zod";
import { ConfigError, createClient, DiversifyApiError, isInsecureRemote, parseBaseUrl } from "../client.ts";
import { safeText } from "../format.ts";
import { createTools } from "../tools.ts";
import { ToolError } from "../toolkit.ts";
import { checkArgs, fieldsOf, GLOBAL_OPTIONS, parseArgs, type ArgSources } from "./args.ts";
import { forgetCredential, resolveCredentials, type ConfigFiles, type Credentials } from "./credentials.ts";
import { CliError, EXIT, exitCodeOf, jsonText, usageError } from "./exit.ts";
import { commandHelp, commandList, commandsJson, isAutoConfirm, mainHelp } from "./help.ts";
import { loginInPanel, loginWithKey } from "./login.ts";
import { commandOf, findTool, suggestion } from "./names.ts";
import { apiCommand, ownerCommands, type Command } from "./owner-commands.ts";
import { askWho, isOwner, perform, previewOf, type Person, type Question, type ToolResult, type Who } from "./perform.ts";
import { writeText } from "./preview.ts";
import pkg from "../../package.json" with { type: "json" };

/** Where a result goes. Opened before the command runs: a secret shown once is not lost, or printed, for want of a file. */
export interface NewFile {
  save(text: string): void;
  /** Takes the empty file away again. */
  discard(): void;
}

/** Everything the CLI touches outside itself, so a test can stand in for the terminal, the disk and the engine. */
export interface CliIo extends ArgSources {
  env: Record<string, string | undefined>;
  out(text: string): void;
  err(text: string): void;
  /** stdout is a terminal: JSON is indented for reading. */
  outIsTerminal: boolean;
  /** A person can be asked: stdin and stderr are both a terminal. */
  canAsk: boolean;
  /** stdin is a terminal: a key typed there must not be shown, wherever the prompts go. */
  inIsTerminal: boolean;
  ask(question: string): Promise<string>;
  /** Like `ask`, without showing what is typed. Null: given up. */
  askSecret(question: string): Promise<string | null>;
  files: ConfigFiles;
  /** Opens a new file only its owner reads; an existing one is never overwritten. */
  newFile(path: string): NewFile;
  /** What this terminal calls itself in the panel. */
  deviceName: string;
  wait(ms: number): Promise<void>;
  /** The interactive mode; absent where there is no terminal for it. */
  interactive?: ((commands: Command[]) => Promise<number>) | undefined;
  fetch?: typeof fetch;
  tools?: Command[];
}

const anything = z.unknown();
const LOGIN_HELP = `login: sign this terminal in

  --panel      the panel shows who asks and takes the master password: everything the owner can do, until the session ends
  --key        an API key, typed when asked or piped in on stdin: what that key may do
  --url <url>  the engine's address; the last one used, DIVERSIFY_URL or http://127.0.0.1:8787 when left out

The sign-in is kept in a file only you can read (~/.config/diversify). diversify logout ends it.
`;
const OWN_COMMANDS = ["login", "logout", "status", "help", "commands", "version"];

export const allCommands = (): Command[] => [...createTools(), ...ownerCommands(), apiCommand()];

/** An engine nobody trusts yet may answer anything: its words keep their lines and nothing else. */
const plainLines = (text: string): string => text.replace(/[^\P{C}\n]/gu, " ");

function printJson(io: CliIo, value: unknown): void {
  io.out(`${jsonText(value, io.outIsTerminal ? 2 : undefined)}\n`);
}

export const textOf = (result: ToolResult): string => result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");

function credentialsOf(io: CliIo): Credentials {
  const c = resolveCredentials(io.env, io.files);
  for (const line of c.warnings) io.err(`diversify: warning: ${line}\n`);
  return c;
}

/** Commands that need neither settings nor the network. */
function offlineCommand(name: string, words: readonly string[], tools: Command[], io: CliIo): number {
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
  } else if (rest[0] === "login") io.out(LOGIN_HELP);
  else if (rest[0] === undefined || OWN_COMMANDS.includes(rest[0])) io.out(mainHelp(tools.length));
  else io.out(commandHelp(known(rest[0], tools), flags.includes("--full")));
  return EXIT.ok;
}

function known(typed: string, tools: Command[]): Command {
  const tool = findTool(tools, typed);
  if (tool) return tool;
  const names = [...tools.map((t) => commandOf(t.name)), ...OWN_COMMANDS];
  // What was typed is not repeated: it may be a key pasted in the wrong place.
  throw usageError(`No such command.${suggestion(typed, names)}`, "diversify commands lists them all.");
}

/** The options of an own command: switches, and --url with its value. */
function ownOptions(name: string, words: readonly string[], switches: readonly string[]): { on: Set<string>; url: string | null } {
  const on = new Set<string>();
  let url: string | null = null;
  for (let i = 0; i < words.length; i++) {
    const [option, inline] = words[i]!.split(/=(.*)/s) as [string, string | undefined];
    if (option === "--url" && name === "login") {
      url = inline ?? words[++i] ?? null;
      if (!url) throw usageError("--url needs a value.");
    } else if (switches.includes(option) && inline === undefined) on.add(option);
    else if (option.startsWith("-")) throw usageError(`Unknown option ${option} for ${name}.`);
    // Not repeated: most likely a key pasted in the wrong place.
    else throw usageError(`${name} takes no values.`, name === "login" ? "A key is typed when asked, or piped in: diversify login --key < file." : null);
  }
  return { on, url };
}

export const rightsText = (who: Who): string => (isOwner(who) ? "the owner, with every right" : `an API key with the "${who.scope}" scope`);

async function login(words: readonly string[], io: CliIo): Promise<number> {
  const { on, url } = ownOptions("login", words, ["--panel", "--key", "--help", "-h"]);
  if (on.has("--help") || on.has("-h")) {
    io.out(LOGIN_HELP);
    return EXIT.ok;
  }
  if (on.has("--panel") && on.has("--key")) throw usageError("Choose one: --panel or --key.");
  const baseUrl = url
    ? parseBaseUrl(url, "--url")
    : resolveCredentials({ ...io.env, DIVERSIFY_API_KEY: undefined, ACCRUE_API_KEY: undefined }, io.files).baseUrl;
  if (isInsecureRemote(baseUrl)) io.err(`diversify: warning: ${baseUrl} is plain http on a non-local host, so your sign-in travels unencrypted. Use https.\n`);
  let withKey = on.has("--key");
  if (!withKey && !on.has("--panel")) {
    if (!io.canAsk) throw usageError("Say how to sign in: --panel, or --key with the key on stdin.");
    io.err(`Sign in to ${baseUrl}\n  1. In the panel: everything the owner can do\n  2. With an API key: what that key may do\n`);
    const choice = (await io.ask("Choose 1 or 2: ")).trim();
    if (choice !== "1" && choice !== "2") throw new CliError(EXIT.usage, "cancelled", "Nothing was changed.");
    withKey = choice === "2";
  }
  if (withKey) {
    const key = io.inIsTerminal ? await io.askSecret("API key: ") : await io.readStdin();
    if (!key?.trim()) throw usageError("No key was given.");
    const { scope } = await loginWithKey({ baseUrl, key, files: io.files, fetch: io.fetch });
    io.err(`Signed in to ${baseUrl} with an API key (${scope}).\n`);
  } else {
    const { address, expiresAt } = await loginInPanel({
      baseUrl,
      name: io.deviceName,
      files: io.files,
      fetch: io.fetch,
      wait: io.wait,
      show: ({ userCode, url: page }) =>
        io.err(`Open ${safeText(page, 500)}\nand confirm the code ${safeText(userCode, 20)} with the master password. Waiting…\n`),
    });
    io.err(`Signed in to ${baseUrl} as the owner ${safeText(address, 100)}, until ${safeText(expiresAt.slice(0, 16).replace("T", " "), 16)} UTC.\n`);
    await offerUnlock(io, resolveCredentials({ DIVERSIFY_URL: baseUrl }, io.files));
  }
  if (io.env.DIVERSIFY_API_KEY) io.err("diversify: warning: DIVERSIFY_API_KEY is set and wins over this sign-in. Unset it to use the sign-in.\n");
  return EXIT.ok;
}

/** A locked vault signs nothing, so the owner who just came in is asked for its password once. An empty answer leaves it locked. */
async function offerUnlock(io: CliIo, c: Credentials): Promise<void> {
  const api = createClient(c, io.fetch);
  if (!io.canAsk || (await askWho(api))?.vaultUnlocked !== false) return;
  const password = await io.askSecret("The vault is locked. Master password to open it (Enter to skip): ");
  if (!password) return;
  await api.post("/api/vault/unlock", { password }, anything);
  io.err("The vault is open.\n");
}

/** Ends the session on the engine too, then forgets it here. */
export async function logout(io: Pick<CliIo, "files" | "fetch">, c: Credentials): Promise<void> {
  if (c.session) {
    try {
      await createClient(c, io.fetch).post("/api/auth/logout", {}, anything);
    } catch (error) {
      if (!(error instanceof DiversifyApiError)) throw error;
      forgetCredential(io.files, c.baseUrl);
      throw new CliError(
        EXIT.failed,
        "not_ended",
        "Forgotten here, but the engine did not answer, so the session may still be open.",
        "End it in the panel: Settings > Account.",
      );
    }
  }
  forgetCredential(io.files, c.baseUrl);
}

async function status(words: readonly string[], io: CliIo): Promise<number> {
  const { on } = ownOptions("status", words, ["--json"]);
  const c = credentialsOf(io);
  const who = await createClient(c, io.fetch).get("/api/whoami", Whoami);
  if (on.has("--json")) printJson(io, { engine: c.baseUrl, signedInBy: c.source, address: c.address, ...who });
  else
    io.out(
      `${c.baseUrl}: ${rightsText(who)}${c.address ? ` (${c.address})` : ""}\n${who.tradingMode === "live" ? "Real trading" : "Test trading"}, vault ${who.vaultUnlocked ? "open" : "locked"}${who.killSwitch ? ", EMERGENCY STOP on" : ""}\n`,
    );
  return EXIT.ok;
}

/** What a change means, before it is agreed to. */
export function questionText(q: Question): string {
  const lines = [q.write ? writeText(q.write) : commandOf(q.command.name)];
  if (q.level === "spend")
    lines.push(
      q.command.name === "set_trading_mode"
        ? "REAL MONEY: from now on the engine buys with it."
        : q.who === null
          ? "This moves money, or lets it move."
          : q.who.tradingMode === "live"
            ? "REAL MONEY: live trading is on."
            : "Test mode: simulated, nothing real is sent.",
    );
  return lines.join("\n");
}

/** `api GET /api/overview`: its two values may be given without their options. */
function apiWords(words: readonly string[]): string[] {
  const plain: string[] = [];
  let i = 0;
  while (i < words.length && i < 2 && !words[i]!.startsWith("-")) plain.push(words[i++]!);
  const [path, method] = [...plain].reverse();
  return [...(method ? ["--method", method.toUpperCase()] : []), ...(path ? ["--path", path] : []), ...words.slice(i)];
}

async function runTool(tool: Command, words: readonly string[], io: CliIo, onJson: () => void): Promise<number> {
  const secrets = tool.owner?.secrets ?? [];
  const { flags, args } = await parseArgs(tool.name === "api" ? apiWords(words) : words, tool.inputSchema, io, { secrets, files: tool.owner?.files ?? [] });
  if (flags.json) onJson();
  if (flags.help) {
    io.out(commandHelp(tool, flags.full));
    return EXIT.ok;
  }
  if (flags.full) throw usageError("--full goes with help.");
  if (flags.dryRun && tool.annotations.readOnlyHint) throw usageError("--dry-run is for commands that change something; this one only reads.");
  prepareArgs(tool, args);

  const c = credentialsOf(io);
  if (flags.dryRun) {
    const write = await previewOf(tool, args, createClient(c, io.fetch));
    if (flags.json) printJson(io, { dryRun: true, request: write });
    else io.out(write ? `Not sent (--dry-run):\n${writeText(write)}\n` : "Nothing would be sent.\n");
    return EXIT.ok;
  }
  const person: Person = {
    agrees: async (q) => {
      io.err(`${questionText(q)}\n`);
      const answer = (await io.ask(q.phrase ? `Do it? Type: ${q.phrase}\n> ` : "Do it? Type yes: ")).trim();
      return q.phrase ? answer === q.phrase : answer.toLowerCase() === "yes";
    },
    secret: (label) => io.askSecret(`${label}: `),
  };
  const file = flags.out === null ? null : openNew(io, flags.out);
  try {
    const { result } = await perform(tool, args, { credentials: c, fetch: io.fetch, agreed: flags.yes, person: io.canAsk && !flags.noInput ? person : null });
    if (file) {
      file.save(`${jsonText(result.structuredContent, 2)}\n`);
      io.err(`Saved to ${safeText(flags.out!, 300)}\n`);
    } else if (flags.json) printJson(io, result.structuredContent);
    else io.out(`${textOf(result)}\n`);
  } catch (error) {
    file?.discard();
    throw error;
  }
  return EXIT.ok;
}

export function openNew(io: Pick<CliIo, "newFile">, path: string): NewFile {
  try {
    return io.newFile(path);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    throw usageError(`--out: ${code === "EEXIST" ? "the file exists" : `can't write there (${code})`}. Nothing was done.`);
  }
}

/** Fills in what the CLI answers itself and checks the rest; secrets still to be asked for are not missing yet. */
export function prepareArgs(tool: Command, args: Record<string, unknown>): void {
  // The CLI's consent stands for the tool's own "confirm: true".
  if (fieldsOf(tool.inputSchema).some(isAutoConfirm) && args.confirm === undefined) args.confirm = true;
  const later = (tool.owner?.secrets ?? []).filter((s) => args[s] === undefined);
  // The words of a phrase are asked for as the consent.
  if (tool.name === "close_strategy" && args.confirm === undefined) later.push("confirm");
  checkArgs(args, Object.fromEntries(Object.entries(tool.inputSchema).filter(([name]) => !later.includes(name))));
}

/** Any failure as the CLI's own, with its exit code. */
export function asCliError(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof ConfigError) return new CliError(error.reason === "key" ? EXIT.access : EXIT.usage, "config", error.message);
  if (error instanceof DiversifyApiError) {
    const known = new CliError(exitCodeOf(error), error.code ?? error.kind, error.message, error.nextAction);
    known.info.kind = error.kind;
    return known;
  }
  if (error instanceof ToolError) return new CliError(EXIT.usage, "invalid_input", error.message, error.nextAction);
  if (error instanceof z.ZodError)
    return new CliError(EXIT.usage, "invalid_arguments", error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return new CliError(EXIT.failed, "unexpected", `Unexpected error: ${error instanceof Error ? error.message : String(error)}`);
}

/** One command line to one exit code. Data goes to stdout, everything else to stderr. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  // Known before parsing too: a wrong call with --json still answers in JSON.
  let json = argv.includes("--json");
  try {
    const tools = io.tools ?? allCommands();
    const [first, ...rest] = argv;
    if (first === undefined && io.interactive) return await io.interactive(tools);
    if (first === undefined || first === "--help" || first === "-h") {
      io.out(mainHelp(tools.length));
      return EXIT.ok;
    }
    if (first === "--version") return offlineCommand("version", rest, tools, io);
    if (first === "login") return await login(rest, io);
    if (first === "logout") {
      ownOptions("logout", rest, []);
      const c = resolveCredentials({ ...io.env, DIVERSIFY_API_KEY: undefined, ACCRUE_API_KEY: undefined }, io.files);
      await logout(io, c);
      io.err(`Signed out of ${c.baseUrl}.\n`);
      return EXIT.ok;
    }
    if (first === "status") return await status(rest, io);
    if (OWN_COMMANDS.includes(first)) return offlineCommand(first, rest, tools, io);
    if (first.startsWith("-")) {
      const option = first.split("=")[0]!;
      throw usageError(GLOBAL_OPTIONS.includes(option) ? `The command comes first: diversify <command> ${option}.` : `Unknown option ${option}.`);
    }
    return await runTool(known(first, tools), rest, io, () => {
      json = true;
    });
  } catch (error) {
    const known = asCliError(error);
    if (json) io.err(`${jsonText({ error: known.info })}\n`);
    else
      io.err(
        `diversify: ${plainLines(known.message)}${known.info.nextAction && !known.message.includes(known.info.nextAction) ? `\nNext: ${plainLines(known.info.nextAction)}` : ""}\n`,
      );
    return known.exit;
  }
}
