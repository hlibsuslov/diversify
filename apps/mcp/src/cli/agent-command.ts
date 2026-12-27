import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ApiKeyScope, MCP_CLIENT_NAMES, MCP_CLIENTS, MCP_ENTRY_NAME, mcpAllowRule, shellWord, type McpClientId, Whoami } from "@diversify/shared";
import { createClient, parseBaseUrl } from "../client.ts";
import { safeText } from "../format.ts";
import { agentGuide, SKILL_MARK } from "./agent-guide.ts";
import { accessOf } from "./connect.ts";
import { resolveCredentials } from "./credentials.ts";
import { EXIT, usageError } from "./exit.ts";
import { atUrl, keyFor, launchOf, register } from "./mcp-command.ts";
import type { CliIo } from "./run.ts";

/** `diversify agent setup`: everything an AI agent needs to work here, in one command and one approval (docs/design/agent-access.md). */
export const AGENT_HELP = `agent: give an AI agent all it needs, in one command

  diversify agent setup <client>   ${MCP_CLIENTS.join(", ")}

  1. asks the owner for an API key by a code, when the profile has none that works
  2. registers the MCP server with the client (Claude Code; for the others it prints what to paste)
  3. writes the skill that teaches the agent the diversify command (Claude Code)
  4. prints the rule that lets the client call the tools without asking at each one, and what is in the way of a buy

  --access <level>    the access to ask for: read, control, admin or full (full). The owner decides
  --profile <name>    the name the key is saved under; the client's when left out
  --url <url>         the engine's address, when it runs somewhere else; as for connect. The entry keeps it
  --name <entry>      what the client calls the server (diversify)
  --scope <scope>     Claude Code's: user (every project, the default), local (this folder) or project
  --skill-dir <dir>   where skills are kept (~/.claude/skills); --no-skill writes none

Safe to run again: what is done already stays. Exit code 75: the owner has not approved yet, run it again.
`;

interface Setup {
  client: McpClientId;
  name: string;
  scope: string | undefined;
  access: ApiKeyScope | null;
  url: string | null;
  skillDir: string | null;
}

const TAKES = ["--access", "--url", "--name", "--scope", "--skill-dir"];

function wordsOf(words: readonly string[]): { plain: string[]; values: Partial<Record<string, string>> } {
  const values: Partial<Record<string, string>> = {};
  const plain: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const [option, inline] = words[i]!.split(/=(.*)/s) as [string, string | undefined];
    if (!option.startsWith("-")) plain.push(words[i]!);
    else if (option === "--no-skill" && inline === undefined) values[option] = "yes";
    else if (TAKES.includes(option)) values[option] = inline ?? words[++i] ?? "";
    else throw usageError(`Unknown option ${option} for agent setup.`, "diversify agent shows them.");
  }
  return { plain, values };
}

function setupOf(words: readonly string[], env: CliIo["env"]): Setup {
  const { plain, values } = wordsOf(words);
  const client = MCP_CLIENTS.find((c) => c === plain[1]);
  if (plain[0] !== "setup" || !client || plain.length > 2) throw usageError(`Say which agent: diversify agent setup <${MCP_CLIENTS.join("|")}>.`);
  const claude = client === "claude-code";
  const { "--name": name = "diversify", "--scope": scope, "--access": access, "--skill-dir": dir } = values;
  if (!MCP_ENTRY_NAME.test(name)) throw usageError("--name takes 1 to 40 letters, digits, dashes or underscores.");
  if (scope !== undefined && !(claude && ["local", "user", "project"].includes(scope))) throw usageError("--scope is Claude Code's: local, user or project.");
  if (dir === "") throw usageError("--skill-dir needs a folder.");
  const usual = claude ? join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills") : null;
  return {
    client,
    name,
    scope: claude ? (scope ?? "user") : undefined,
    access: access === undefined ? null : accessOf(access),
    url: values["--url"] === undefined ? null : parseBaseUrl(values["--url"], "--url"),
    skillDir: values["--no-skill"] ? null : dir ? resolve(dir) : usual,
  };
}

/** The skill file, never over one that somebody else wrote. */
function writeSkill(io: CliIo, dir: string): void {
  // In the container of the launcher there is no home folder of this person.
  if (io.env.DIVERSIFY_LAUNCHER || !io.textFile) {
    io.err(
      `The skill (how to use the diversify command), to be written once:\n  mkdir -p ~/.claude/skills/diversify && ${shellWord(io.env.DIVERSIFY_LAUNCHER ?? "diversify")} guide --skill > ~/.claude/skills/diversify/SKILL.md\n`,
    );
    return;
  }
  const path = join(dir, "diversify", "SKILL.md");
  const text = agentGuide({ full: false, skill: true });
  const there = io.textFile.read(path);
  if (there !== null && !there.includes(SKILL_MARK)) {
    io.err(`Left as it is, because diversify did not write it: ${path}\n`);
    return;
  }
  if (there !== text) io.textFile.write(path, text);
  io.err(`${there === text ? "The skill is up to date" : "The skill was written"}: ${path}\n`);
}

function printRule(io: CliIo, { client, name }: Setup): void {
  const rule = mcpAllowRule(client, name);
  if (rule === null) io.err(`${MCP_CLIENT_NAMES[client]} may ask before each tool: allow the diversify tools in its own settings.\n`);
  else
    io.err(
      `Claude Code asks before each tool. To let it use all of diversify's without asking, add to ~/.claude/settings.json:\n  { "permissions": { "allow": ["${rule}"] } }\nor start it with --allowedTools "${rule}". The key's access and limits still hold.\n`,
    );
}

/** What the first buy would run into, said while the owner is still here. */
async function printBlockers(io: CliIo, profile: string): Promise<void> {
  const c = resolveCredentials({ ...io.env, DIVERSIFY_API_KEY: undefined, ACCRUE_API_KEY: undefined, DIVERSIFY_PROFILE: profile }, io.files);
  const who = await createClient(c, io.fetch)
    .get("/api/whoami", Whoami)
    .catch(() => null);
  if (!who) return;
  io.err(`\nReady: ${who.scope} access, ${who.tradingMode === "live" ? "REAL trading" : "test trading"}.\n`);
  for (const b of who.blockers) io.err(`In the way: ${safeText(`${b.message} ${b.nextAction}`, 400)}\n`);
}

export async function agentCommand(words: readonly string[], shell: CliIo): Promise<number> {
  if (words.length === 0 || words.includes("--help") || words.includes("-h")) {
    shell.out(AGENT_HELP);
    return EXIT.ok;
  }
  const o = setupOf(words, shell.env);
  const io = atUrl(shell, o.url);
  const profile = io.env.DIVERSIFY_PROFILE ?? o.client;
  await keyFor(io, profile, o.client, o.access);
  await register(io, o, launchOf(io.env, profile, o.url), true);
  if (o.skillDir !== null) writeSkill(io, o.skillDir);
  printRule(io, o);
  await printBlockers(io, profile);
  return EXIT.ok;
}

/** What Tab offers after `diversify agent`. */
export function agentWords(before: readonly string[], current: string): string[] {
  if (before.length === 0) return ["setup"];
  if (before.at(-1) === "--access") return [...ApiKeyScope.options];
  if (before.at(-1) === "--scope") return ["user", "local", "project"];
  if (current.startsWith("-")) return [...TAKES, "--no-skill", "--profile"].filter((v) => !before.includes(v));
  return before.length === 1 ? [...MCP_CLIENTS] : [];
}
