import { describe, expect, it } from "vitest";
import { resolveCredentials, saveCredential, type ConfigFiles } from "../src/cli/credentials.ts";
import { runCli, type CliIo } from "../src/cli/run.ts";

/** Several sign-ins side by side: one per engine, one per agent (docs/design/cli.md, "Profiles"). */
const HOME = "http://127.0.0.1:8787";
const AWAY = "https://engine.example";

function disk(text: string | null = null): ConfigFiles & { text: () => string | null } {
  let now = text;
  return {
    read: () => now,
    write: (_, t) => {
      now = t;
    },
    text: () => now,
  };
}
/** An engine that takes any key and says which one came. */
const seen: { url: string; key: string | null }[] = [];
const engine = (async (input: string | URL | Request, init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  seen.push({ url: String(input), key: headers.get("authorization") ?? headers.get("x-api-key") });
  const rights = { read: true, control: false, manageStrategies: false, trade: false, transfer: false, withdraw: false };
  return Response.json({ kind: "apikey", scope: "read", permissions: rights, vaultUnlocked: true, tradingMode: "paper", killSwitch: false });
}) as typeof fetch;

async function cli(argv: string[], files: ConfigFiles, over: Partial<CliIo> = {}) {
  let out = "";
  let err = "";
  seen.length = 0;
  const code = await runCli(argv, {
    env: {},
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
    readStdin: async () => "acr_new",
    files,
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "test",
    wait: async () => {},
    fetch: engine,
    ...over,
  });
  return { code, out, err };
}
const keyed = (key: string) => ({ kind: "key" as const, key });
/** The owner here, two agents beside, one of them on another engine. */
function three() {
  const files = disk();
  saveCredential(files, HOME, { kind: "session", token: "owner-token", address: "0xowner", expiresAt: "2099-01-01T00:00:00.000Z" });
  saveCredential(files, HOME, keyed("acr_buyer"), "buyer");
  saveCredential(files, AWAY, keyed("acr_far"), "far");
  return files;
}

describe("a profile", () => {
  it("is another sign-in for the same engine, or for another one, and leaves the usual one as it was", () => {
    const files = three();
    expect(resolveCredentials({}, files)).toMatchObject({ baseUrl: HOME, source: "session", session: "owner-token", profile: null });
    expect(resolveCredentials({ DIVERSIFY_PROFILE: "buyer" }, files)).toMatchObject({ baseUrl: HOME, source: "key", apiKey: "acr_buyer" });
    expect(resolveCredentials({ DIVERSIFY_PROFILE: "far" }, files)).toMatchObject({ baseUrl: AWAY, apiKey: "acr_far" });
  });

  it("that is missing, or was made for another engine, never becomes the owner's sign-in", async () => {
    const files = three();
    for (const env of [{ DIVERSIFY_PROFILE: "nobody" }, { DIVERSIFY_PROFILE: "far", DIVERSIFY_URL: HOME }, { DIVERSIFY_PROFILE: "constructor" }]) {
      expect(resolveCredentials(env, files)).toMatchObject({ source: "none" });
      const r = await cli(["status"], files, { env });
      expect(r).toMatchObject({ code: 4, err: expect.stringContaining("buyer (http://127.0.0.1:8787)") });
      expect(seen).toEqual([]);
    }
  });

  it("an empty name, a strange one, and a key beside it are refused", async () => {
    const files = three();
    for (const env of [{ DIVERSIFY_PROFILE: "" }, { DIVERSIFY_PROFILE: "../x" }, { DIVERSIFY_PROFILE: "buyer", DIVERSIFY_API_KEY: "acr_env" }]) {
      expect((await cli(["status"], files, { env })).code).toBe(2);
    }
    expect((await cli(["status", "--profile"], files)).code).toBe(2);
    expect(seen).toEqual([]);
  });

  it("--profile works at any place of the line, wins over the environment, and reaches the interactive mode", async () => {
    const files = three();
    for (const argv of [
      ["status", "--profile", "buyer", "--json"],
      ["--profile=buyer", "status", "--json"],
    ]) {
      const r = await cli(argv, files, { env: { DIVERSIFY_PROFILE: "far" } });
      expect(JSON.parse(r.out)).toMatchObject({ engine: HOME, profile: "buyer", signedInBy: "key" });
      expect(seen).toEqual([{ url: `${HOME}/api/whoami`, key: expect.stringContaining("acr_buyer") }]);
    }
    const io = { env: {} } as { env: Record<string, string | undefined> };
    await runCli(["--profile", "buyer"], Object.assign(io, { interactive: async () => 0, out: () => {}, err: () => {} }) as unknown as CliIo);
    expect(io.env.DIVERSIFY_PROFILE).toBe("buyer");
  });

  it("login makes one, profiles lists them without a key, logout forgets that one only", async () => {
    const files = three();
    expect(await cli(["login", "--key", "--profile", "new", "--url", AWAY], files)).toMatchObject({ code: 0, err: expect.stringContaining("(profile new)") });
    const listed = await cli(["profiles", "--json"], files);
    expect(JSON.parse(listed.out).profiles).toContainEqual({ name: "new", engine: AWAY, signedInBy: "key" });
    expect(listed.out + (await cli(["profiles"], files)).out).not.toContain("acr_");
    expect(resolveCredentials({}, files)).toMatchObject({ baseUrl: HOME, session: "owner-token" });
    expect((await cli(["logout", "--profile", "buyer"], files)).code).toBe(0);
    expect(resolveCredentials({ DIVERSIFY_PROFILE: "buyer" }, files).source).toBe("none");
    expect(resolveCredentials({}, files).source).toBe("session");
    expect(resolveCredentials({ DIVERSIFY_PROFILE: "far" }, files).source).toBe("key");
  });

  it("a file from before profiles is read as it is", () => {
    const files = disk(JSON.stringify({ version: 1, current: HOME, engines: { [HOME]: keyed("acr_old") } }));
    expect(resolveCredentials({}, files)).toMatchObject({ apiKey: "acr_old" });
    saveCredential(files, HOME, keyed("acr_x"), "x");
    expect(JSON.parse(files.text()!)).toMatchObject({ version: 1, current: HOME, engines: { [HOME]: keyed("acr_old") }, profiles: { x: { url: HOME } } });
  });

  it("Tab offers their names, and names of the engine the line is for", async () => {
    const files = three();
    expect((await cli(["__complete", "bash", "status", "--profile", "b"], files)).out).toBe("buyer\thttp://127.0.0.1:8787\n");
    await cli(["__complete", "bash", "off", "--profile", "far", "W"], files);
    expect(seen.map((s) => new URL(s.url).origin)).toEqual([AWAY]);
  });
});
