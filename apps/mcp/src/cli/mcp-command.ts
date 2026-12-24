import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ApiKeyScope,
  claudeMcpAdd,
  forcedCommand,
  MCP_CLIENT_FILES,
  MCP_CLIENT_NAMES,
  MCP_CLIENTS,
  MCP_ENTRY_NAME,
  mcpClientEntry,
  overSsh,
  SSH_DESTINATION,
  type McpClientId,
  type McpLaunch,
} from "@diversify/shared";
import { parseMode } from "../options.ts";
import { configDir } from "./config-files.ts";
import { accessOf, clientHere, ensureKey, patienceHere } from "./connect.ts";
import { CliError, EXIT, usageError } from "./exit.ts";
import type { CliIo } from "./run.ts";

/** `diversify mcp`: the MCP server, and the entry an AI client needs to start it (docs/design/connect.md). */
export const MCP_HELP = `mcp: connect an AI client (${MCP_CLIENTS.join(", ")})

  diversify mcp add <client>      register the server; Claude Code at once, for the others it prints what to paste
  diversify mcp config <client>   only print it
  diversify mcp serve             the server itself, over stdio: what the client starts

  --profile <name>      the API key to use, by the name it is saved under; the client's name when left out. Without one the owner is asked
                        for a key by a code, in the panel
  --access <level>      the access to ask for then: read, control, admin or full (full)
  --name <entry>        what the client calls the server (diversify)
  --scope <scope>       with add claude-code: local (this folder, the default), user (every project) or project
  --via-ssh <me@host>   with config: for a client on another machine, which starts the server here over SSH. Nothing new listens

The key stays in a file only you can read (~/.config/diversify), never in the client's settings.
serve also takes --http [host:port], --allow-remote and --allow-host <name>: one server for many clients, each with its own key.
--door [host] makes it the public door for ChatGPT, Claude and others on the internet (docs/HOSTED_APPS.md).
`;

const SCOPES = ["local", "user", "project"];
const ACTIONS = ["add", "config", "serve"];

/** An entry in a client's settings. */
interface Entry {
  client: McpClientId;
  name: string;
  /** Claude Code's own. */
  scope: string | undefined;
}
interface Options extends Entry {
  access: ApiKeyScope | null;
  destination: string | undefined;
}

const VALUES: Record<string, { on: string; of: (value: string) => boolean; is: string }> = {
  "--name": { on: "add config", of: (v) => MCP_ENTRY_NAME.test(v), is: "1 to 40 letters, digits, dashes or underscores" },
  "--scope": { on: "add", of: (v) => SCOPES.includes(v), is: SCOPES.join(", ") },
  "--access": { on: "add config", of: (v) => ApiKeyScope.safeParse(v).success, is: ApiKeyScope.options.join(", ") },
  "--via-ssh": { on: "config", of: (v) => SSH_DESTINATION.test(v), is: "user@host, or a name from ~/.ssh/config" },
};

function optionsOf(action: string, words: readonly string[]): Options {
  const values: Record<string, string> = {};
  const plain: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const [option, inline] = words[i]!.split(/=(.*)/s) as [string, string | undefined];
    if (!option.startsWith("-")) plain.push(words[i]!);
    else {
      const known = Object.hasOwn(VALUES, option) ? VALUES[option]! : null;
      if (!known?.on.split(" ").includes(action)) throw usageError(`Unknown option ${option} for mcp ${action}.`, "diversify mcp shows them.");
      const value = inline ?? words[++i] ?? "";
      // Not repeated: it goes into a command line somebody runs.
      if (!known.of(value)) throw usageError(`${option} takes ${known.is}.`);
      values[option] = value;
    }
  }
  const client = MCP_CLIENTS.find((c) => c === plain[0]);
  if (!client || plain.length > 1) throw usageError(`mcp ${action} takes one client: ${MCP_CLIENTS.join(", ")}.`);
  if (values["--scope"] && client !== "claude-code") throw usageError("--scope is Claude Code's.");
  const access = values["--access"] === undefined ? null : accessOf(values["--access"]);
  return { client, name: values["--name"] ?? "diversify", scope: values["--scope"], access, destination: values["--via-ssh"] };
}

/**
 * What starts this program again, wherever the client is and whatever its PATH: the launcher for Docker (bin/diversify says so), else this very
 * Node and file. Sign-ins kept in an unusual folder are found there too.
 */
export function launchOf(env: Record<string, string | undefined>, profile: string): McpLaunch {
  const serve = ["mcp", "serve", "--profile", profile];
  if (env.DIVERSIFY_LAUNCHER?.startsWith("/")) return { command: env.DIVERSIFY_LAUNCHER, args: serve };
  const dir = resolve(configDir(env));
  return {
    command: process.execPath,
    args: [fileURLToPath(new URL("../cli.ts", import.meta.url)), ...serve],
    ...(dir !== configDir({ APPDATA: env.APPDATA }) && { env: { DIVERSIFY_CONFIG_DIR: dir } }),
  };
}

/** A client starts with the key saved under the profile. */
export async function keyFor(io: CliIo, profile: string, client: McpClientId, access: ApiKeyScope | null): Promise<void> {
  const { baseUrl, scope, fresh } = await ensureKey(io, {
    profile,
    access,
    patience: patienceHere(io),
    allowPlain: false,
    offline: true,
    client: clientHere(io, client),
    json: false,
  });
  if (fresh) io.err(`Connected to ${baseUrl} (profile ${profile}) with an API key (${scope}).\n`);
}

const whereTo = (client: McpClientId, there: string): string => {
  const file = MCP_CLIENT_FILES[client];
  return file ? `Add to ${file} of ${MCP_CLIENT_NAMES[client]}${there}, then restart it:` : `Run in a terminal${there}:`;
};

function print(io: CliIo, o: Entry, launch: McpLaunch, there = ""): void {
  io.err(`${whereTo(o.client, there)}\n`);
  io.out(`${mcpClientEntry(o.client, launch, o.name, o.scope)}\n`);
}

/** `again`: an entry of that name is left as it is, not a failure. */
export async function register(io: CliIo, o: Entry, launch: McpLaunch, again = false): Promise<number> {
  if (o.client !== "claude-code") {
    print(io, o, launch);
    return EXIT.ok;
  }
  if (again && (await io.run?.("claude", ["mcp", "get", o.name], true)) === 0) {
    io.err(`Claude Code has the server ${o.name} already. To make it anew: claude mcp remove ${o.name}, then run this again.\n`);
    return EXIT.ok;
  }
  const exit = (await io.run?.("claude", claudeMcpAdd(launch, o.name, o.scope))) ?? null;
  if (exit === null) {
    io.err("Claude Code was not found from here.\n");
    print(io, o, launch);
    return EXIT.ok;
  }
  if (exit !== 0) throw new CliError(EXIT.failed, "client_refused", "Claude Code did not take it; its own message is above.");
  io.err(
    `Start a new Claude Code session${(o.scope ?? "local") === "local" ? " in this folder (--scope user: in every project)" : ""} and ask it for an overview.\n`,
  );
  return EXIT.ok;
}

export async function mcpCommand(words: readonly string[], io: CliIo): Promise<number> {
  const [action, ...rest] = words;
  if (action === undefined || words.includes("--help") || words.includes("-h")) {
    io.out(MCP_HELP);
    return EXIT.ok;
  }
  if (!ACTIONS.includes(action)) throw usageError(`mcp takes one of: ${ACTIONS.join(", ")}.`, "diversify mcp shows how.");
  if (action === "serve") {
    const mode = parseMode(rest, "diversify mcp --help");
    if (mode.kind !== "help") await io.serveMcp?.(mode);
    return EXIT.ok;
  }
  const o = optionsOf(action, rest);
  const profile = io.env.DIVERSIFY_PROFILE ?? o.client;
  await keyFor(io, profile, o.client, o.access);
  const launch = launchOf(io.env, profile);
  if (action === "add") return register(io, o, launch);
  if (o.destination === undefined) {
    print(io, o, launch);
    return EXIT.ok;
  }
  print(io, o, overSsh(o.destination, launch), " on the other machine");
  io.err(
    `\nThat machine's SSH key can still run anything here. To hold it to this server alone, put this before its public key in ~/.ssh/authorized_keys here:\n${forcedCommand(launch)}\n`,
  );
  return EXIT.ok;
}

/** What Tab offers after `diversify mcp`. */
export function mcpWords(before: readonly string[], current: string): string[] {
  const [action] = before;
  if (action === undefined) return ACTIONS;
  if (before.at(-1) === "--scope") return SCOPES;
  if (before.at(-1) === "--access") return [...ApiKeyScope.options];
  if (action === "serve") return ["--http", "--allow-remote", "--allow-host"];
  if (current.startsWith("-"))
    return [...Object.keys(VALUES).filter((v) => VALUES[v]!.on.split(" ").includes(action)), "--profile"].filter((v) => !before.includes(v));
  return before.length === 1 ? [...MCP_CLIENTS] : [];
}
