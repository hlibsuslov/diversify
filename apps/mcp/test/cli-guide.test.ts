import { describe, expect, it } from "vitest";
import { mcpKey, saveCredential, type ConfigFiles } from "../src/cli/credentials.ts";
import { runCli, type CliIo } from "../src/cli/run.ts";

/** What the panel's setup guide tells the owner to run (ADR 0030): from another computer by --url or ssh. */
const HOME = "http://127.0.0.1:8787";
const AWAY = "https://engine.example";
const LAUNCHER = "/srv/diversify/bin/diversify";

function disk(): ConfigFiles & { all: Record<string, string> } {
  const all: Record<string, string> = {};
  return {
    all,
    read: (name) => all[name] ?? null,
    write: (name, text) => {
      all[name] = text;
    },
  };
}

/** An engine whose owner approves at once. `calls`: where every request went and under what name. */
function engine() {
  const calls: { url: string; agent: string | null }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, agent: new Headers(init?.headers).get("user-agent") });
    const { pathname } = new URL(url);
    if (pathname === "/api/auth/device/start")
      return Response.json({ deviceCode: "d".repeat(43), userCode: "BCDF-GHJK", expiresAt: new Date(Date.now() + 600_000).toISOString(), intervalSeconds: 2 });
    if (pathname === "/api/auth/device/token") return Response.json({ status: "approved_key", key: "acr_paired", keyId: "k1", name: "a", scope: "full" });
    if (pathname === "/api/auth/logout") return Response.json({ ok: true });
    const permissions = { read: true, control: true, manageStrategies: true, trade: true, transfer: false, withdraw: false, send: true };
    return Response.json({ kind: "apikey", scope: "full", permissions, vaultUnlocked: true, tradingMode: "paper", killSwitch: false, blockers: [] });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

async function cli(argv: string[], files: ConfigFiles, fetch: typeof globalThis.fetch, env: CliIo["env"] = { DIVERSIFY_LAUNCHER: LAUNCHER }) {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    env,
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
    deviceName: "me@laptop",
    wait: async () => {},
    fetch,
  });
  expect(out + err).not.toMatch(/acr_|ddddd/);
  return { code, out, err };
}

describe("--url", () => {
  const ENTRY = { command: LAUNCHER, args: ["mcp", "serve", "--profile", "cursor"], env: { DIVERSIFY_URL: AWAY } };

  it.each([
    ["agent", "setup"],
    ["mcp", "add"],
    ["mcp", "config"],
  ])("%s %s asks that engine, and the entry reaches it later", async (command, action) => {
    const files = disk();
    // The engine used last is another one.
    saveCredential(files, HOME, { kind: "key", key: "acr_home" });
    const e = engine();
    const r = await cli([command, action, "cursor", "--url", `${AWAY}/`], files, e.fetch);
    expect(r.code).toBe(0);
    for (const { url, agent } of e.calls) {
      expect(url.startsWith(`${AWAY}/api/`)).toBe(true);
      // Not the AI calling: that is what the panel waits for.
      expect(agent).toMatch(/^diversify-cli\//);
    }
    expect(JSON.parse(r.out)).toEqual({ mcpServers: { diversify: ENTRY } });
    // What the client starts: the profile's key at that engine, with the entry's environment and without it.
    for (const env of [ENTRY.env, {}]) expect(mcpKey({ ...env, DIVERSIFY_PROFILE: "cursor" }, files)).toMatchObject({ baseUrl: AWAY, apiKey: "acr_paired" });
  });

  it("goes into the command that registers Claude Code", async () => {
    const run: (readonly string[])[] = [];
    const e = engine();
    const files = disk();
    let err = "";
    const code = await runCli(["agent", "setup", "claude-code", "--url", AWAY, "--no-skill", "--profile", "claude-code-laptop"], {
      env: { DIVERSIFY_LAUNCHER: LAUNCHER },
      out: () => {},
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
      deviceName: "me@laptop",
      wait: async () => {},
      fetch: e.fetch,
      run: async (_, args) => {
        run.push(args);
        return args[1] === "get" ? 1 : 0;
      },
    });
    expect([code, err]).toEqual([0, expect.any(String)]);
    expect(run.at(-1)).toContain(`DIVERSIFY_URL=${AWAY}`);
    expect(run.at(-1)).toContain("claude-code-laptop");
  });

  it("is checked like the one of connect", async () => {
    const e = engine();
    const bad = await cli(["agent", "setup", "cursor", "--url", "ftp://x"], disk(), e.fetch);
    expect(bad).toMatchObject({ code: 2, err: expect.stringContaining("--url") });
    const plain = await cli(["mcp", "config", "cursor", "--url", "http://engine.example"], disk(), e.fetch);
    expect(plain).toMatchObject({ code: 2, err: expect.stringContaining("unencrypted") });
    expect(e.calls).toEqual([]);
  });
});

describe("the code a terminal shows", () => {
  const lines = (err: string) => err.split("\n");

  it("comes first, then where to type it, and a loopback link is for this machine's browser", async () => {
    const r = await cli(["connect"], disk(), engine().fetch);
    expect(lines(r.err).slice(0, 3)).toEqual([
      "Code: BCDF-GHJK",
      "Approve it in the panel: Settings > Agents & API keys. Waiting…",
      `In a browser on this machine: ${HOME}/settings/integrations#connect=BCDF-GHJK`,
    ]);
  });

  it("gives the link as it is for an engine at another address", async () => {
    const r = await cli(["connect", "--url", AWAY], disk(), engine().fetch);
    expect(lines(r.err)[2]).toBe(`Or open ${AWAY}/settings/integrations#connect=BCDF-GHJK`);
  });
});
