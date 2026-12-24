import { Whoami } from "@diversify/shared";
import { z } from "zod";
import { ConfigError, createClient, DiversifyApiError, isInsecureRemote, parseBaseUrl } from "../client.ts";
import { safeText } from "../format.ts";
import type { Mode } from "../options.ts";
import { createToolContext, createTools } from "../tools.ts";
import { ToolError } from "../toolkit.ts";
import { agentGuide } from "./agent-guide.ts";
import { apply, APPLY_HELP } from "./apply.ts";
import { checkArgs, fieldsOf, GLOBAL_OPTIONS, parseArgs, takeProfile, type ArgSources, type GlobalFlags } from "./args.ts";
import { checkCommand } from "./check.ts";
import { answerShell, completionScript, COMPLETION_HELP } from "./completion.ts";
import { forgetCredential, resolveCredentials, savedProfiles, type ConfigFiles, type Credentials } from "./credentials.ts";
import { CliError, EXIT, exitCodeOf, jsonText, usageError } from "./exit.ts";
import { about, commandHelp, commandList, commandsBrief, commandsJson, isAutoConfirm, mainHelp } from "./help.ts";
import { loginInPanel, loginWithKey } from "./login.ts";
import { agentCommand, AGENT_HELP } from "./agent-command.ts";
import { connectCommand, CONNECT_HELP } from "./connect.ts";
import { MCP_HELP, mcpCommand } from "./mcp-command.ts";
import { commandOf, findTool, optionOf, suggestion } from "./names.ts";
import { bareOf, resolveNames } from "./resolve.ts";
import { SHORT } from "./short.ts";
import { apiCommand, ownerCommands, type Command } from "./owner-commands.ts";
import { askWho, isOwner, perform, previewOf, type Person, type Question, type ToolResult, type Who } from "./perform.ts";
import { gravity, phraseFor } from "./consent.ts";
import { targetOf } from "./live.ts";
import { pick, pickPaths } from "./output.ts";
import { writeText } from "./preview.ts";
import { checkRows, csvText, idsText, leftOut, type RowForm } from "./rows.ts";
import { fileWords, outWords, setupCommands } from "./setup-commands.ts";
import { cannotWait, exitOf, followLive, idsIn, parseDuration, startedBy, targetFor, wellFor, WATCH_HELP, watchLines, watchOptions } from "./watch.ts";
import { changeLines, type LiveItem } from "./live.ts";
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
  /** Ctrl+C while something is waited for ends the wait, not the program; answers with how to undo that. */
  onInterrupt?: ((listener: () => void) => () => void) | undefined;
  /** The interactive mode; absent where there is no terminal for it. */
  interactive?: ((commands: Command[], open?: { watch: string | null }) => Promise<number>) | undefined;
  /** The MCP server on this process's stdin and stdout, or over HTTP; returns once it serves. */
  serveMcp?: ((mode: Exclude<Mode, { kind: "help" }>) => Promise<void>) | undefined;
  /** A file outside diversify's own folder, for the skill an agent reads. */
  textFile?: { read: (path: string) => string | null; write: (path: string, text: string) => void } | undefined;
  /** Runs another program in this terminal, without a shell. Its exit code; null: there is no such program. `quiet`: what it says is not shown. */
  run?: ((command: string, args: readonly string[], quiet?: boolean) => Promise<number | null>) | undefined;
  /** The width of the terminal stdout is, for tables. */
  columns?: number | undefined;
  fetch?: typeof fetch;
  tools?: Command[];
}

const anything = z.unknown();
const LOGIN_HELP = `login: sign this terminal in

  --panel      the panel shows who asks and takes the master password: everything the owner can do, until the session ends
  --key        an API key, typed when asked or piped in on stdin: what that key may do
  --profile <name>  save it under a name, beside the others: a key per agent, or several engines. Use it with --profile or DIVERSIFY_PROFILE
  --url <url>  the engine's address; the last one used, DIVERSIFY_URL or http://127.0.0.1:8787 when left out

The sign-in is kept in a file only you can read (~/.config/diversify). diversify logout ends it.
`;
const OWN_COMMANDS = [
  "login",
  "connect",
  "agent",
  "logout",
  "status",
  "profiles",
  "mcp",
  "watch",
  "apply",
  "guide",
  "help",
  "commands",
  "completion",
  "version",
];
export const OWN_HELP: Record<string, string> = {
  login: LOGIN_HELP,
  connect: CONNECT_HELP,
  agent: AGENT_HELP,
  mcp: MCP_HELP,
  watch: WATCH_HELP,
  apply: APPLY_HELP,
  completion: COMPLETION_HELP,
};

export const allCommands = (): Command[] => [...createTools(), checkCommand(), ...setupCommands(), ...ownerCommands(), apiCommand()];

/** An engine nobody trusts yet may answer anything: its words keep their lines and nothing else. */
const plainLines = (text: string): string => text.replace(/[^\P{C}\n]/gu, " ");

function printJson(io: CliIo, value: unknown): void {
  io.out(`${jsonText(value, io.outIsTerminal ? 2 : undefined)}\n`);
}

export const textOf = (result: ToolResult): string => result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");

function credentialsOf(io: CliIo): Credentials {
  const c = resolveCredentials(io.env, io.files);
  if (c.profile !== null && c.source === "none") {
    const there = savedProfiles(io.files).map((p) => `${p.name} (${p.engine})`);
    throw new CliError(
      EXIT.access,
      "no_profile",
      `Nothing is saved as the profile ${c.profile} for ${c.baseUrl}.${there.length > 0 ? ` There is ${there.join(", ")}.` : ""}`,
      `diversify login --profile ${c.profile}`,
    );
  }
  for (const line of c.warnings) io.err(`diversify: warning: ${line}\n`);
  return c;
}

/** Commands that need neither settings nor the network. */
function offlineCommand(name: string, words: readonly string[], tools: Command[], io: CliIo): number {
  const flags = words.filter((w) => w.startsWith("-"));
  const rest = words.filter((w) => !w.startsWith("-"));
  const own: Record<string, string[]> = { commands: ["--json", "--full"], help: ["--full", "--json"], guide: ["--full", "--skill"] };
  const allowed = [...(own[name] ?? []), "--help", "-h"];
  const wrong = flags.find((f) => !allowed.includes(f));
  if (wrong) throw usageError(`Unknown option ${wrong.split("=")[0]} for ${name}.`);
  if (rest.length > (name === "help" ? 1 : name === "commands" ? 10 : 0)) throw usageError(`${name} takes ${name === "help" ? "one command" : "no values"}.`);
  if (name === "version") io.out(`${pkg.version}\n`);
  else if (name === "guide") io.out(agentGuide({ full: flags.includes("--full"), skill: flags.includes("--skill") }));
  else if (name === "commands") {
    const found = rest.length > 0 ? about(tools, rest) : tools;
    if (flags.includes("--json")) printJson(io, flags.includes("--full") ? commandsJson(found) : commandsBrief(found));
    else if (found.length === 0) io.err("No command is about that. diversify commands lists them all.\n");
    else io.out(commandList(found));
  } else if (Object.hasOwn(OWN_HELP, rest[0] ?? "")) io.out(OWN_HELP[rest[0]!]!);
  else if (flags.includes("--json") && rest[0] !== undefined && !OWN_COMMANDS.includes(rest[0]))
    printJson(io, (commandsJson([known(rest[0], tools)]).commands as unknown[])[0]);
  else if (rest[0] === undefined || OWN_COMMANDS.includes(rest[0])) io.out(mainHelp(tools.length));
  else io.out(commandHelp(known(rest[0], tools), flags.includes("--full")));
  return EXIT.ok;
}

const shortOf = (typed: string) => SHORT.find(([word]) => word === typed);
function known(typed: string, tools: Command[]): Command {
  const tool = findTool(tools, typed) ?? findTool(tools, shortOf(typed)?.[1] ?? "");
  if (tool) return tool;
  const names = [...SHORT.map(([word]) => word), ...tools.map((t) => commandOf(t.name)), ...OWN_COMMANDS];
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

const under = (profile: string | null): string => (profile === null ? "" : ` (profile ${profile})`);

async function login(words: readonly string[], io: CliIo): Promise<number> {
  const { on, url } = ownOptions("login", words, ["--panel", "--key", "--help", "-h"]);
  if (on.has("--help") || on.has("-h")) {
    io.out(LOGIN_HELP);
    return EXIT.ok;
  }
  if (on.has("--panel") && on.has("--key")) throw usageError("Choose one: --panel or --key.");
  const { baseUrl, profile } = resolveCredentials(
    { ...io.env, DIVERSIFY_API_KEY: undefined, ACCRUE_API_KEY: undefined, ...(url && { DIVERSIFY_URL: parseBaseUrl(url, "--url") }) },
    io.files,
    true,
  );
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
    const { scope } = await loginWithKey({ baseUrl, key, files: io.files, profile, fetch: io.fetch });
    io.err(`Signed in to ${baseUrl}${under(profile)} with an API key (${scope}).\n`);
  } else {
    const { address, expiresAt } = await loginInPanel({
      baseUrl,
      name: io.deviceName,
      files: io.files,
      profile,
      fetch: io.fetch,
      wait: io.wait,
      show: ({ userCode, url: page }) =>
        io.err(`Open ${safeText(page, 500)}\nand confirm the code ${safeText(userCode, 20)} with the master password. Waiting…\n`),
    });
    io.err(
      `Signed in to ${baseUrl}${under(profile)} as the owner ${safeText(address, 100)}, until ${safeText(expiresAt.slice(0, 16).replace("T", " "), 16)} UTC.\n`,
    );
    await offerUnlock(io, resolveCredentials({ DIVERSIFY_URL: baseUrl, DIVERSIFY_PROFILE: profile ?? undefined }, io.files));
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
      forgetCredential(io.files, c.baseUrl, c.profile);
      throw new CliError(
        EXIT.failed,
        "not_ended",
        "Forgotten here, but the engine did not answer, so the session may still be open.",
        "End it in the panel: Settings > Account.",
      );
    }
  }
  forgetCredential(io.files, c.baseUrl, c.profile);
}

async function status(words: readonly string[], io: CliIo): Promise<number> {
  const { on } = ownOptions("status", words, ["--json"]);
  const c = credentialsOf(io);
  const who = await createClient(c, io.fetch).get("/api/whoami", Whoami);
  if (on.has("--json"))
    printJson(io, { engine: c.baseUrl, ...(c.profile !== null && { profile: c.profile }), signedInBy: c.source, address: c.address, ...who });
  else
    io.out(
      `${c.baseUrl}${under(c.profile)}: ${rightsText(who)}${c.address ? ` (${c.address})` : ""}\n${who.tradingMode === "live" ? "Real trading" : "Test trading"}, vault ${who.vaultUnlocked ? "open" : "locked"}${who.killSwitch ? ", EMERGENCY STOP on" : ""}\n${who.blockers.map((b) => `${safeText(`${b.message} ${b.nextAction}`, 400)}\n`).join("")}`,
    );
  return EXIT.ok;
}

async function watch(words: readonly string[], io: CliIo, tools: Command[]): Promise<number> {
  const o = watchOptions(words);
  if (o.help) {
    io.out(WATCH_HELP);
    return EXIT.ok;
  }
  // A person's terminal gets the live screen; a pipe, a script and an agent get lines.
  if (io.interactive && !o.jsonl && !o.untilDone && o.timeout === null) return io.interactive(tools, { watch: o.what });
  const c = credentialsOf(io);
  const api = createClient(c, io.fetch);
  return watchLines({
    api,
    config: c,
    fetch: io.fetch ?? fetch,
    target: o.what === null ? {} : await targetOf(api, o.what),
    options: o,
    out: (l) => io.out(l),
    err: (l) => io.err(l),
  });
}

/** What a short name stands for (`off` is `--enabled false`) can't be typed otherwise: that would be another command. */
export function withPreset(typed: Record<string, unknown>, preset: Record<string, unknown>): Record<string, unknown> {
  const other = Object.keys(preset).find((k) => typed[k] !== undefined && typed[k] !== preset[k]);
  if (other) throw usageError(`This short command sets --${optionOf(other)} itself.`, "Use the full command to set it otherwise.");
  return { ...typed, ...preset };
}

/** What a change means, before it is agreed to. */
export const questionText = (q: Question): string => [q.write ? writeText(q.write) : commandOf(q.command.name), ...gravity(q)].join("\n");

/** `api GET /api/overview`: its two values may be given without their options. */
function apiWords(words: readonly string[]): string[] {
  const plain: string[] = [];
  let i = 0;
  while (i < words.length && i < 2 && !words[i]!.startsWith("-")) plain.push(words[i++]!);
  const [path, method] = [...plain].reverse();
  return [...(method ? ["--method", method.toUpperCase()] : []), ...(path ? ["--path", path] : []), ...words.slice(i)];
}

/** Commands whose first words stand without their options. */
const WORDS: Record<string, (words: readonly string[]) => string[]> = { api: apiWords, plan: fileWords, export_setup: outWords };
export const wordsFor = (tool: Command, words: readonly string[]): readonly string[] => WORDS[tool.name]?.(words) ?? words;

/** The person at the terminal, asked line by line. `names`: what the ids stand for; an id says nothing to a person. */
function personAt(
  io: CliIo,
  c: Credentials,
  tool: Command,
  args: Record<string, unknown>,
  names: Record<string, string>,
  onYes?: () => Promise<void> | undefined,
): Person {
  return {
    agrees: async (q) => {
      const { whatIsApproved } = await import("./ui/sources.ts");
      const about = await whatIsApproved(createClient(c, io.fetch), tool, args);
      if (about) io.err(`${about}\n`);
      for (const [field, name] of Object.entries(names)) io.err(`${optionOf(field.replace(/Id$/, "")).replaceAll("-", " ")}: ${name}\n`);
      io.err(`${questionText(q)}\n`);
      const answer = (await io.ask(q.phrase ? `Do it? Type: ${q.phrase}\n> ` : "Do it? Type yes: ")).trim();
      const yes = q.phrase ? answer === q.phrase : answer.toLowerCase() === "yes";
      if (yes) await onYes?.();
      return yes;
    },
    secret: (label) => io.askSecret(`${label}: `),
  };
}

const rowForm = (flags: GlobalFlags): RowForm | null => (flags.csv ? "csv" : flags.ids ? "ids" : null);
/** The forms of an answer that go together, and with this command. */
function checkForm(tool: Command, flags: GlobalFlags): void {
  const form = rowForm(flags);
  if (form === null) return;
  const other = (["ids", "json"] as const).find((f) => f !== form && flags[f]) ?? (form === "ids" && flags.pick !== null ? "pick" : null);
  if (other) throw usageError(`Choose one: --${form} or --${other}.`);
  checkRows(tool.name, form);
}

/** The answer where it was asked for: a file, or stdout as JSON or text. */
async function deliver(
  io: CliIo,
  c: Credentials,
  tool: Command,
  flags: GlobalFlags,
  result: ToolResult,
  data: Record<string, unknown> | undefined,
  file: NewFile | null,
): Promise<void> {
  let answer: unknown = data;
  const rows = rowForm(flags);
  if (flags.pick !== null)
    try {
      answer = pick(data, flags.pick);
    } catch (error) {
      if (tool.annotations.readOnlyHint) throw error;
      // It is done and stays done: a wrong field must not read as a wrong call, or somebody repeats it.
      const { message, info } = asCliError(error);
      io.err(`Done, not to be repeated. ${message}${info.nextAction ? ` ${info.nextAction}` : ""}\nThe whole answer:\n`);
    }
  const text = rows === "csv" ? csvText(tool.name, answer) : rows === "ids" ? idsText(tool.name, data) : null;
  const left = rows === null ? 0 : leftOut(tool.name, data ?? {});
  if (left > 0) io.err(`diversify: ${left} more are not in this answer (--limit, --offset).\n`);
  if (file) {
    file.save(text ?? `${jsonText(answer, 2)}\n`);
    io.err(`Saved to ${safeText(flags.out!, 300)}\n`);
  } else if (text !== null) io.out(text);
  else if (flags.json || flags.pick !== null) printJson(io, answer);
  else io.out(`${await humanText(io, tool, result, c)}\n`);
}

/** Whether what the command starts is followed, and for how long. */
function waitAsked(tool: Command, args: Record<string, unknown>, flags: GlobalFlags): { waits: "before" | "after" | null; timeout: number } {
  const waits = flags.wait ? startedBy(tool, args) : null;
  if (flags.wait && !waits) throw cannotWait(commandOf(tool.name));
  if (flags.timeout !== null && !flags.wait) throw usageError("--timeout goes with --wait.");
  return { waits, timeout: flags.timeout === null ? 600_000 : parseDuration(flags.timeout, "--timeout") };
}

async function runTool(tool: Command, words: readonly string[], io: CliIo, onJson: () => void, preset: Record<string, unknown> = {}): Promise<number> {
  const secrets = tool.owner?.secrets ?? [];
  const { flags, args: typed } = await parseArgs(wordsFor(tool, words), tool.inputSchema, io, {
    secrets,
    files: tool.owner?.files ?? [],
    bare: bareOf(tool),
  });
  const args = withPreset(typed, preset);
  if (flags.json) onJson();
  if (flags.help) {
    io.out(commandHelp(tool, flags.full));
    return EXIT.ok;
  }
  if (flags.full) throw usageError("--full goes with help.");
  checkForm(tool, flags);
  if (flags.dryRun && tool.annotations.readOnlyHint) throw usageError("--dry-run is for commands that change something; this one only reads.");
  let found: Credentials | null = null;
  // Warned of once, however often it is asked for.
  const credentials = () => (found ??= credentialsOf(io));
  const names = await resolveNames(tool, args, () => createClient(credentials(), io.fetch));
  prepareArgs(tool, args);
  const { waits, timeout } = waitAsked(tool, args, flags);
  if (flags.pick !== null) {
    onJson();
    pickPaths(flags.pick);
  }

  const c = credentials();
  if (flags.dryRun) {
    const write = await previewOf(tool, args, createClient(c, io.fetch));
    if (flags.json) printJson(io, { dryRun: true, request: write });
    else io.out(write ? `Not sent (--dry-run):\n${writeText(write)}\n` : "Nothing would be sent.\n");
    return EXIT.ok;
  }
  let mark: (() => Promise<void>) | null = null;
  const person = personAt(io, c, tool, args, names, () => mark?.());
  const file = flags.out === null ? null : openNew(io, flags.out);
  try {
    const call = async () =>
      (await perform(tool, args, { credentials: c, fetch: io.fetch, agreed: flags.yes, person: io.canAsk && !flags.noInput ? person : null })).result;
    let result!: ToolResult;
    let data: Record<string, unknown> | undefined;
    let exit: number = EXIT.ok;
    if (waits) {
      ({ result, exit, data } = await waitFor(io, c, tool, args, waits, timeout, (m) => {
        mark = m ?? null;
        return call();
      }));
    } else {
      result = await call();
      data = result.structuredContent as Record<string, unknown>;
      exit = tool.exit?.(data) ?? EXIT.ok;
    }
    await deliver(io, c, tool, flags, result, data, file);
    return exit;
  } catch (error) {
    file?.discard();
    throw error;
  }
}

/** In a terminal the common lists are tables; anywhere else, and for the rest, the tool's own text. */
async function humanText(io: CliIo, tool: Command, result: ToolResult, c: Credentials): Promise<string> {
  if (!io.outIsTerminal || !io.columns) return textOf(result);
  const [{ tableView }, { theme }] = await Promise.all([import("./ui/tables.ts"), import("./ui/text.ts")]);
  const lines = await tableView(theme(io.env), tool, result, io.columns - 1, createToolContext(createClient(c, io.fetch)).resolveAssets).catch(() => null);
  return lines ? lines.join("\n") : textOf(result);
}

/** `--wait`: the call, then what it started, to its end. The answer gains `outcome`. */
async function waitFor(
  io: CliIo,
  c: Credentials,
  tool: Command,
  args: Record<string, unknown>,
  waits: "before" | "after",
  timeout: number,
  call: (mark?: () => Promise<void>) => Promise<ToolResult>,
): Promise<{ result: ToolResult; exit: number; data: Record<string, unknown> }> {
  const api = createClient(c, io.fetch);
  // Said at once: whoever stops waiting still knows that it went through.
  const accepted = (r: ToolResult) => {
    const ids = idsIn(r.structuredContent);
    io.err(`Accepted${ids.length > 0 ? `: ${safeText(ids.join(", "), 400)}` : ""}. Following it.\n`);
    return r;
  };
  let result: ToolResult | null = waits === "after" ? accepted(await call()) : null;
  const stop = new AbortController();
  let off: (() => void) | undefined;
  const interruptible = () => {
    off = io.onInterrupt?.(() => stop.abort());
  };
  if (result) interruptible();
  const seen = new Map<string, LiveItem>();
  let followed: Awaited<ReturnType<typeof followLive>>;
  try {
    followed = await followLive({
      api,
      config: c,
      fetch: io.fetch ?? fetch,
      target: targetFor(args, result?.structuredContent),
      until: "over",
      expect: true,
      timeout,
      signal: stop.signal,
      well: wellFor(tool, args),
      onProblem: () => io.err("The engine does not answer; still trying.\n"),
      onChange: (item) => {
        for (const line of changeLines(seen.get(item.id), item)) io.err(`${safeText(line, 600)}\n`);
        seen.set(item.id, structuredClone(item));
      },
      ...(result === null && {
        start: async (mark: () => Promise<void>) => {
          result = accepted(await call(mark));
          interruptible();
          return targetFor(args, result.structuredContent);
        },
      }),
    });
  } catch (error) {
    // The command itself went through: only the watching did not, and the answer must not be lost with it.
    if (result === null) throw error;
    io.err(`Could not follow it: ${plainLines(asCliError(error).message)}\n`);
    return { result, exit: EXIT.going, data: { ...((result as ToolResult).structuredContent as object), outcome: { ending: "unknown", operations: [] } } };
  } finally {
    off?.();
  }
  if (followed.ending === "nothing") io.err("It started nothing that could be followed.\n");
  if (followed.ending === "timeout") io.err("Still going. diversify watch follows it on.\n");
  return {
    result: result!,
    // Not "try later": the same call again would do it twice.
    exit: followed.ending === "timeout" ? EXIT.going : exitOf(followed.ending),
    data: { ...(result!.structuredContent as object), outcome: { ending: followed.ending, operations: followed.over } },
  };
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
  const phrase = phraseFor(tool, args);
  if (phrase && args[phrase.field] === undefined) later.push(phrase.field);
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

/** The CLI's own commands that need the engine or the saved sign-in. */
const OWN: Record<string, (words: readonly string[], io: CliIo, tools: Command[]) => Promise<number>> = {
  login,
  connect: connectCommand,
  agent: agentCommand,
  status,
  mcp: mcpCommand,
  watch,
  logout: async (words, io) => {
    ownOptions("logout", words, []);
    const c = resolveCredentials({ ...io.env, DIVERSIFY_API_KEY: undefined, ACCRUE_API_KEY: undefined }, io.files, true);
    await logout(io, c);
    io.err(`Signed out of ${c.baseUrl}${under(c.profile)}.\n`);
    return EXIT.ok;
  },
  apply: (words, io) =>
    apply(words, io, {
      credentials: () => credentialsOf(io),
      asCliError,
      prepare: prepareArgs,
      personFor: (c, command, args) => personAt(io, c, command, args, {}),
    }),
  __complete: async (words, io, tools) => {
    await answerShell(words, tools, io);
    return EXIT.ok;
  },
  profiles: async (words, io) => {
    const { on } = ownOptions("profiles", words, ["--json"]);
    const all = savedProfiles(io.files);
    if (on.has("--json")) printJson(io, { profiles: all });
    else if (all.length === 0) io.err("No profile yet. diversify login --profile <name> makes one.\n");
    else for (const p of all) io.out(`${p.name}  ${p.engine}  ${p.signedInBy === "key" ? "API key" : "the owner"}\n`);
    return EXIT.ok;
  },
  completion: async (words, io) => {
    io.out(completionScript(words));
    return EXIT.ok;
  },
};

/** One command line to one exit code. Data goes to stdout, everything else to stderr. */
export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  // Known before parsing too: a wrong call with --json still answers in JSON.
  let json = argv.some((a) => a === "--json" || a === "--jsonl" || a.startsWith("--pick"));
  try {
    const tools = io.tools ?? allCommands();
    // What Tab asks about is a line as it is being typed: it reads the profile itself.
    const { words, profile } = argv[0] === "__complete" ? { words: [...argv], profile: null } : takeProfile(argv);
    // On the same object: the interactive mode is started with it.
    if (profile !== null) io.env = { ...io.env, DIVERSIFY_PROFILE: profile };
    const [first, ...rest] = words;
    if (first === undefined && io.interactive) return await io.interactive(tools);
    if (first === undefined || first === "--help" || first === "-h") {
      io.out(mainHelp(tools.length));
      return EXIT.ok;
    }
    if (first === "--version") return offlineCommand("version", rest, tools, io);
    if (Object.hasOwn(OWN, first)) return await OWN[first]!(rest, io, tools);
    if (OWN_COMMANDS.includes(first)) return offlineCommand(first, rest, tools, io);
    if (first.startsWith("-")) {
      const option = first.split("=")[0]!;
      throw usageError(GLOBAL_OPTIONS.includes(option) ? `The command comes first: diversify <command> ${option}.` : `Unknown option ${option}.`);
    }
    const preset = findTool(tools, first) ? undefined : shortOf(first)?.[3];
    return await runTool(
      known(first, tools),
      rest,
      io,
      () => {
        json = true;
      },
      preset,
    );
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
