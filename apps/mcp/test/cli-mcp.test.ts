import { describe, expect, it } from "vitest";
import { mcpKey, resolveCredentials, saveCredential, type ConfigFiles } from "../src/cli/credentials.ts";
import { launchOf } from "../src/cli/mcp-command.ts";
import { runCli, type CliIo } from "../src/cli/run.ts";

/** `diversify mcp`: connecting an AI client without a key or a path in its settings (docs/design/connect.md). */
const HOME = "http://127.0.0.1:8787";
const AWAY = "https://engine.example";
const LAUNCHER = "/srv/diversify/bin/diversify";

function disk(): ConfigFiles {
  let now: string | null = null;
  return {
    read: () => now,
    write: (_, text) => {
      now = text;
    },
  };
}
function saved(): ConfigFiles {
  const files = disk();
  saveCredential(files, HOME, { kind: "session", token: "owner-token", address: "0xowner", expiresAt: "2099-01-01T00:00:00.000Z" });
  saveCredential(files, HOME, { kind: "session", token: "owner-token", address: "0xowner", expiresAt: "2099-01-01T00:00:00.000Z" }, "me");
  saveCredential(files, HOME, { kind: "key", key: "acr_cursor" }, "cursor");
  saveCredential(files, AWAY, { kind: "key", key: "acr_far" }, "far");
  return files;
}
/** Any key is good; it runs without sign-in, so nobody can be asked for a key by a code (cli-connect.test.ts has one that can). */
const engine = (async (input: string | URL | Request) => {
  if (String(input).endsWith("/api/auth/device/start")) return Response.json({ error: "no_sign_in", message: "nothing to log in to" }, { status: 409 });
  const permissions = { read: true, control: false, manageStrategies: false, trade: false, transfer: false, withdraw: false };
  return Response.json({ kind: "apikey", scope: "read", permissions, vaultUnlocked: true, tradingMode: "paper", killSwitch: false });
}) as unknown as typeof fetch;

async function cli(argv: string[], files: ConfigFiles, over: Partial<CliIo> = {}) {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    env: { DIVERSIFY_LAUNCHER: LAUNCHER },
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    outIsTerminal: false,
    canAsk: false,
    inIsTerminal: false,
    ask: async () => "",
    askSecret: async () => null,
    readFile: () => "",
    readStdin: async () => "",
    files,
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "test",
    wait: async () => {},
    fetch: engine,
    ...over,
  });
  // Whatever it does, no secret is ever written anywhere.
  expect(out + err).not.toMatch(/acr_|owner-token/);
  return { code, out, err };
}

describe("the key an MCP server works with", () => {
  it("is the environment's, or the one saved under the profile", () => {
    expect(mcpKey({ DIVERSIFY_API_KEY: "k" }, saved())).toMatchObject({ baseUrl: HOME, apiKey: "k", profile: null });
    expect(mcpKey({ DIVERSIFY_PROFILE: "far" }, saved())).toMatchObject({ baseUrl: AWAY, apiKey: "acr_far", profile: "far" });
  });

  it("is never the owner's sign-in, nor another one than was asked for", () => {
    expect(() => mcpKey({}, saved())).toThrow(/^DIVERSIFY_API_KEY is not set.*--profile <name>/);
    expect(() => mcpKey({ DIVERSIFY_PROFILE: "me" }, saved())).toThrow(/^The profile me is the owner's sign-in/);
    expect(() => mcpKey({ DIVERSIFY_PROFILE: "nobody" }, saved())).toThrow(/^No API key is saved as the profile nobody/);
    expect(() => mcpKey({ DIVERSIFY_PROFILE: "far", DIVERSIFY_URL: HOME }, saved())).toThrow(/^No API key is saved/);
    expect(() => mcpKey({ DIVERSIFY_PROFILE: "far", DIVERSIFY_API_KEY: "k" }, saved())).toThrow(/both set/);
    expect(() => mcpKey({ DIVERSIFY_PROFILE: "far", DIVERSIFY_API_KEY: "" }, saved())).toThrow(/both set/);
  });
});

describe("diversify mcp config", () => {
  it("prints an entry with the launcher and the profile, ready to paste", async () => {
    const r = await cli(["mcp", "config", "cursor"], saved());
    expect(r).toMatchObject({ code: 0, err: expect.stringContaining("mcp.json") });
    expect(JSON.parse(r.out)).toEqual({ mcpServers: { diversify: { command: LAUNCHER, args: ["mcp", "serve", "--profile", "cursor"] } } });
    const named = await cli(["mcp", "config", "claude-code", "--name", "money", "--profile", "cursor"], saved());
    expect(named.out).toBe(`claude mcp add money -- ${LAUNCHER} mcp serve --profile cursor\n`);
  });

  it("wraps it in ssh for another machine, with the line that holds that machine's key to it", async () => {
    const r = await cli(["mcp", "config", "claude-code", "--profile", "cursor", "--via-ssh", "me@box"], saved());
    expect(r.out).toBe(`claude mcp add diversify -- ssh -T -o BatchMode=yes me@box -- '${LAUNCHER} mcp serve --profile cursor'\n`);
    expect(r.err).toContain(`command="${LAUNCHER} mcp serve --profile cursor",restrict`);
  });

  it("without a key says how to save one, and a key in the shell does not stand for it", async () => {
    const r = await cli(["mcp", "config", "gemini"], saved(), { env: { DIVERSIFY_API_KEY: "acr_shell" } });
    expect(r).toMatchObject({ code: 4, out: "", err: expect.stringContaining("diversify login --key --profile gemini") });
  });

  it("refuses the owner's sign-in and another engine's profile, and overwrites neither", async () => {
    const files = saved();
    const typed = { canAsk: true, inIsTerminal: true, askSecret: async () => "acr_new" };
    expect(await cli(["mcp", "add", "cursor", "--profile", "me"], files, typed)).toMatchObject({
      code: 4,
      err: expect.stringContaining("the owner's sign-in"),
    });
    expect(await cli(["mcp", "add", "cursor", "--profile", "far"], files, { ...typed, env: { DIVERSIFY_URL: HOME } })).toMatchObject({ code: 4 });
    expect(resolveCredentials({ DIVERSIFY_PROFILE: "far" }, files)).toMatchObject({ apiKey: "acr_far" });
    expect(resolveCredentials({ DIVERSIFY_PROFILE: "me" }, files)).toMatchObject({ source: "session" });
  });

  it("refuses what it does not know, before asking for anything", async () => {
    for (const argv of [
      ["what"],
      ["config"],
      ["config", "emacs"],
      ["config", "cursor", "codex"],
      ["config", "cursor", "--name", "a b"],
      ["config", "cursor", "--name"],
    ])
      expect((await cli(["mcp", ...argv], saved())).code, argv.join(" ")).toBe(2);
    for (const argv of [
      ["config", "cursor", "--via-ssh=-oProxyCommand=x"],
      ["add", "cursor", "--via-ssh", "box"],
      ["add", "cursor", "--scope", "user"],
      ["add", "claude-code", "--scope", "all"],
    ])
      expect((await cli(["mcp", ...argv], saved())).code, argv.join(" ")).toBe(2);
  });
});

describe("diversify mcp add", () => {
  const ran: string[][] = [];
  const run = (exit: number | null) => async (command: string, args: readonly string[]) => {
    ran.push([command, ...args]);
    return exit;
  };

  it("asks a person for the key once, saves it and registers the server with Claude Code", async () => {
    const files = disk();
    const asked: string[] = [];
    const typed = { canAsk: true, inIsTerminal: true, askSecret: async (q: string) => (asked.push(q), "acr_new"), run: run(0) };
    ran.length = 0;
    const r = await cli(["mcp", "add", "claude-code", "--scope", "user"], files, typed);
    expect(r).toMatchObject({ code: 0, out: "", err: expect.stringContaining(`${HOME}/settings/integrations#api-keys`) });
    expect(ran).toEqual([["claude", "mcp", "add", "diversify", "--scope", "user", "--", LAUNCHER, "mcp", "serve", "--profile", "claude-code"]]);
    expect(resolveCredentials({ DIVERSIFY_PROFILE: "claude-code" }, files)).toMatchObject({ source: "key", apiKey: "acr_new" });
    await cli(["mcp", "add", "claude-code"], files, typed);
    expect(asked).toHaveLength(1);
  });

  it("changes nothing when no key is typed", async () => {
    ran.length = 0;
    expect((await cli(["mcp", "add", "claude-code"], disk(), { canAsk: true, inIsTerminal: true, run: run(0) })).code).toBe(2);
    expect(ran).toEqual([]);
  });

  it("prints the line where there is no claude, passes its refusal on, and never edits another client's file", async () => {
    const argv = ["mcp", "add", "claude-code", "--profile", "cursor"];
    expect(await cli(argv, saved(), { run: run(null) })).toMatchObject({ code: 0, out: expect.stringMatching(/^claude mcp add diversify -- /) });
    expect((await cli(argv, saved(), { run: run(1) })).code).toBe(1);
    ran.length = 0;
    expect(await cli(["mcp", "add", "cursor"], saved(), { run: run(0) })).toMatchObject({ code: 0, out: expect.stringContaining("mcpServers") });
    expect(ran).toEqual([]);
  });
});

describe("diversify mcp serve and the rest", () => {
  it("starts the server as asked; alone it only explains itself", async () => {
    const modes: unknown[] = [];
    const io = { serveMcp: async (mode: unknown) => void modes.push(mode) };
    expect((await cli(["mcp", "serve"], saved(), io)).code).toBe(0);
    expect((await cli(["mcp", "serve", "--http", "9000"], saved(), io)).code).toBe(0);
    expect(modes).toEqual([{ kind: "stdio" }, expect.objectContaining({ kind: "http", host: "127.0.0.1", port: 9000 })]);
    expect((await cli(["mcp", "serve", "--http", "0.0.0.0"], saved(), io)).code).toBe(2);
    for (const argv of [["mcp"], ["mcp", "serve", "--help"], ["help", "mcp"]]) expect((await cli(argv, saved(), io)).out).toMatch(/^mcp: connect an AI client/);
    expect(modes).toHaveLength(2);
  });

  it("without the launcher starts this very Node and file, and finds sign-ins kept elsewhere", () => {
    const plain = launchOf({}, "p");
    expect(plain).toEqual({ command: process.execPath, args: [expect.stringMatching(/src[\\/]cli\.ts$/), "mcp", "serve", "--profile", "p"] });
    expect(launchOf({ DIVERSIFY_CONFIG_DIR: "/srv/keys", DIVERSIFY_LAUNCHER: "bin/diversify" }, "p").env).toEqual({
      DIVERSIFY_CONFIG_DIR: expect.stringMatching(/keys$/),
    });
  });

  it("Tab offers its words", async () => {
    const tab = async (...words: string[]) => (await cli(["__complete", "bash", "mcp", ...words], saved())).out.trim().split("\n");
    expect(await tab("")).toEqual(["add", "config", "serve"]);
    expect(await tab("add", "claude")).toEqual(["claude-code", "claude-desktop"]);
    expect(await tab("config", "cursor", "--v")).toEqual(["--via-ssh"]);
    expect(await tab("add", "claude-code", "--scope", "u")).toEqual(["user"]);
  });
});
