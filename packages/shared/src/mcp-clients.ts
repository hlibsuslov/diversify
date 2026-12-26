/**
 * How an MCP client is told to start diversify: one entry per client, made from the command that starts the server. The panel and
 * `diversify mcp config` show the same text (docs/design/connect.md).
 */

/** Formats read 2026-12-24 in the clients' own docs or source through Context7; Claude Desktop's is older (apps/mcp/README.md). */
export const MCP_CLIENTS = ["claude-code", "claude-desktop", "cursor", "vscode", "codex", "gemini"] as const;
export type McpClientId = (typeof MCP_CLIENTS)[number];

export const MCP_CLIENT_NAMES: Record<McpClientId, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  cursor: "Cursor",
  vscode: "VS Code",
  codex: "Codex CLI",
  gemini: "Gemini CLI",
};

/** Where the entry goes; null: it is a command for a terminal. */
export const MCP_CLIENT_FILES: Record<McpClientId, string | null> = {
  "claude-code": null,
  "claude-desktop": "claude_desktop_config.json",
  cursor: "mcp.json",
  vscode: "mcp.json",
  codex: "config.toml",
  gemini: "settings.json",
};

/** The command a client starts and talks to over stdio. */
export interface McpLaunch {
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
}

/** One word for a POSIX shell: as it is when nothing in it means anything there, in single quotes otherwise. */
export const shellWord = (word: string): string => (/^[\w./:=@,+-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
const shellLine = (words: readonly string[]): string => words.map(shellWord).join(" ");

/** What an entry may be called: every client takes it, and it can't be read as an option. */
export const MCP_ENTRY_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,39}$/;

/** The arguments of `claude`. The name comes before --env, which takes every word up to the next option. */
export function claudeMcpAdd(launch: McpLaunch, name: string, scope?: string): string[] {
  const env = Object.entries(launch.env ?? {}).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
  return ["mcp", "add", name, ...(scope ? ["--scope", scope] : []), ...env, "--", launch.command, ...launch.args];
}

/** The entry as it is pasted into the client's file, or run in a terminal. */
export function mcpClientEntry(client: McpClientId, launch: McpLaunch, name = "diversify", scope?: string): string {
  if (!MCP_ENTRY_NAME.test(name)) throw new Error("An MCP entry's name is 1 to 40 letters, digits, dashes or underscores.");
  if (client === "claude-code") return shellLine(["claude", ...claudeMcpAdd(launch, name, scope)]);
  const env = Object.keys(launch.env ?? {}).length > 0 ? launch.env : undefined;
  if (client === "codex") {
    // A JSON string is a TOML basic string too.
    const table = [`[mcp_servers.${name}]`, `command = ${JSON.stringify(launch.command)}`, `args = [${launch.args.map((a) => JSON.stringify(a)).join(", ")}]`];
    if (env)
      table.push(
        `env = { ${Object.entries(env)
          .map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
          .join(", ")} }`,
      );
    return table.join("\n");
  }
  const entry = { ...(client === "vscode" && { type: "stdio" }), command: launch.command, args: launch.args, ...(env && { env }) };
  return JSON.stringify({ [client === "vscode" ? "servers" : "mcpServers"]: { [name]: entry } }, null, 2);
}

/**
 * The client's own rule that lets it call every tool of the entry without asking; null: not known for this client. Claude Code's from
 * https://code.claude.com/docs/en/permissions.md, read 2026-12-24.
 */
export const mcpAllowRule = (client: McpClientId, name = "diversify"): string | null => (client === "claude-code" ? `mcp__${name}__*` : null);

const remoteWords = ({ command, args, env }: McpLaunch): string[] => {
  const vars = Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`);
  return [...(vars.length > 0 ? ["env", ...vars] : []), command, ...args];
};
/** The launch as one line for a POSIX shell; its environment goes along through `env`. */
export const remoteLine = (launch: McpLaunch): string => shellLine(remoteWords(launch));

/**
 * The remote command as arguments of `ssh`, which joins them with spaces. Words that mean nothing to a shell go one by one, so the line needs
 * no quotes: cmd on Windows takes only double ones, a POSIX shell reads those differently.
 */
export const sshWords = (launch: McpLaunch): string[] => {
  const words = remoteWords(launch);
  return words.every((w) => shellWord(w) === w) ? words : [remoteLine(launch)];
};

/** user@host or a name from ~/.ssh/config. Never something ssh would read as an option. */
export const SSH_DESTINATION = /^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$/;

/**
 * The same server started from another machine: stdio through ssh, so nothing new listens. BatchMode: ssh fails at once instead of asking
 * for a password on the channel that carries the protocol.
 */
export function overSsh(destination: string, remote: McpLaunch): McpLaunch {
  if (!SSH_DESTINATION.test(destination)) throw new Error("Not an SSH destination.");
  return { command: "ssh", args: ["-T", "-o", "BatchMode=yes", destination, "--", ...sshWords(remote)] };
}

/** What stands before the other machine's public key in authorized_keys: that key then starts this server and nothing else (sshd(8)). */
export const forcedCommand = (remote: McpLaunch): string => `command="${remoteLine(remote).replaceAll('"', '\\"')}",restrict`;
