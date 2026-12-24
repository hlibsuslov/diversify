import { execFileSync } from "node:child_process";
import { claudeMcpAdd, forcedCommand, MCP_CLIENTS, mcpClientEntry, overSsh, shellWord, type McpLaunch } from "@diversify/shared";
import { describe, expect, it } from "vitest";

/** The entries AI clients start the MCP server from (docs/design/connect.md). */
const launch: McpLaunch = { command: "/opt/my tools/diversify", args: ["mcp", "serve", "--profile", "cursor"] };
/** The words a POSIX shell makes of a line. */
const words = (line: string): string[] =>
  execFileSync("sh", ["-c", `for w in ${line}; do printf '%s\\n' "$w"; done`], { encoding: "utf8" })
    .split("\n")
    .slice(0, -1);

describe("an entry for a client", () => {
  it("is what the client's file takes, with the command whole", () => {
    for (const client of ["claude-desktop", "cursor", "gemini"] as const)
      expect(JSON.parse(mcpClientEntry(client, launch))).toEqual({ mcpServers: { diversify: { command: launch.command, args: launch.args } } });
    expect(JSON.parse(mcpClientEntry("vscode", launch, "money"))).toEqual({
      servers: { money: { type: "stdio", command: launch.command, args: launch.args } },
    });
    expect(mcpClientEntry("codex", launch)).toBe(
      '[mcp_servers.diversify]\ncommand = "/opt/my tools/diversify"\nargs = ["mcp", "serve", "--profile", "cursor"]',
    );
  });

  it("carries an environment when there is one", () => {
    const withEnv = { ...launch, env: { DIVERSIFY_URL: "http://127.0.0.1:8787" } };
    expect(JSON.parse(mcpClientEntry("cursor", withEnv)).mcpServers.diversify.env).toEqual(withEnv.env);
    expect(mcpClientEntry("codex", withEnv)).toContain('env = { DIVERSIFY_URL = "http://127.0.0.1:8787" }');
    expect(claudeMcpAdd(withEnv, "diversify").slice(0, 6)).toEqual(["mcp", "add", "diversify", "--env", "DIVERSIFY_URL=http://127.0.0.1:8787", "--"]);
  });

  it("for Claude Code is one line the shell reads back as the same words", () => {
    expect(words(mcpClientEntry("claude-code", launch, "diversify", "user"))).toEqual(["claude", ...claudeMcpAdd(launch, "diversify", "user")]);
  });

  it("refuses a name that is no name, for every client", () => {
    for (const client of MCP_CLIENTS) for (const name of ["", "-x", "a b", "a.b", "x".repeat(41)]) expect(() => mcpClientEntry(client, launch, name)).toThrow();
  });
});

describe("the same over SSH", () => {
  it("reaches the other shell as the same words, whatever is in them", () => {
    const odd: McpLaunch = { command: "/a b/it's", args: ["$(id)", "`id`", '"', "*", "-x"], env: { A: "1 2" } };
    const ssh = overSsh("me@box", odd);
    expect(ssh.args.slice(0, -1)).toEqual(["-T", "-o", "BatchMode=yes", "me@box", "--"]);
    expect(words(ssh.args.at(-1)!)).toEqual(["env", "A=1 2", odd.command, ...odd.args]);
  });

  it("refuses a destination ssh would read as an option, or a shell as more than a word", () => {
    for (const bad of ["", "-oProxyCommand=x", "a b", "a;b", "$(id)", "@box"]) expect(() => overSsh(bad, launch)).toThrow();
  });

  it("holds the other machine's key to this server", () => {
    expect(forcedCommand(launch)).toBe(`command="'/opt/my tools/diversify' mcp serve --profile cursor",restrict`);
    expect(forcedCommand({ command: 'a"b', args: [] })).toBe(`command="'a\\"b'",restrict`);
  });

  it("quotes only what needs it", () => {
    expect([shellWord("/usr/bin/x"), shellWord(""), shellWord("~")]).toEqual(["/usr/bin/x", "''", "'~'"]);
  });
});
