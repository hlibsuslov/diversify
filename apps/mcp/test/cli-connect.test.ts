import { describe, expect, it } from "vitest";
import { SKILL_MARK } from "../src/cli/agent-guide.ts";
import { resolveCredentials, saveCredential, type ConfigFiles } from "../src/cli/credentials.ts";
import { runCli, type CliIo } from "../src/cli/run.ts";

/** `diversify connect` and `diversify agent setup`: a key by a code the owner approves (docs/design/connect.md, agent-access.md). */
const HOME = "http://127.0.0.1:8787";
const AWAY = "https://engine.example";
const DEVICE = "d".repeat(43);
const LINK = `${HOME}/settings/integrations#connect=BCDF-GHJK`;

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

/** An engine whose owner approves after `after` questions. `started`: what it was asked for. */
function engine(after: number, o: { answer?: object; scope?: string; expiresAt?: string; blockers?: object[]; start?: () => Response } = {}) {
  const started: Record<string, unknown>[] = [];
  const good = new Set<string>();
  const ended: string[] = [];
  let polls = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const headers = new Headers(init?.headers);
    if (pathname === "/api/auth/device/start") {
      if (o.start) return o.start();
      started.push(body);
      const expiresAt = o.expiresAt ?? new Date(Date.now() + 600_000).toISOString();
      return Response.json({ deviceCode: DEVICE, userCode: "BCDF-GHJK", expiresAt, intervalSeconds: 2 });
    }
    if (pathname === "/api/auth/device/token") {
      expect(body).toEqual({ deviceCode: DEVICE });
      if (++polls <= after) return Response.json({ status: "pending" });
      good.add("acr_paired");
      return Response.json(o.answer ?? { status: "approved_key", key: "acr_paired", keyId: "k1", name: "agent", scope: o.scope ?? "full" });
    }
    if (pathname === "/api/auth/logout") {
      ended.push(headers.get("cookie") ?? "");
      return Response.json({ ok: true });
    }
    const key = (headers.get("authorization") ?? "").replace("Bearer ", "");
    if (!good.has(key)) return Response.json({ error: "unauthorized", message: "no" }, { status: 401 });
    const permissions = { read: true, control: true, manageStrategies: true, trade: true, transfer: false, withdraw: false, send: true };
    return Response.json({
      kind: "apikey",
      scope: o.scope ?? "full",
      permissions,
      vaultUnlocked: true,
      tradingMode: "paper",
      killSwitch: false,
      blockers: o.blockers ?? [],
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, started, good, ended, polls: () => polls };
}

async function cli(argv: string[], files: ConfigFiles, fetch: typeof globalThis.fetch, over: Partial<CliIo> = {}) {
  let out = "";
  let err = "";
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
    readStdin: async () => "",
    files,
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "me@laptop",
    wait: async () => {},
    fetch,
    ...over,
  });
  // Neither the key nor what collects it is ever written anywhere but to the files.
  expect(out + err).not.toMatch(/acr_|ddddd|a-session/);
  return { code, out, err };
}
const keyOf = (files: ConfigFiles, profile: string) => resolveCredentials({ DIVERSIFY_PROFILE: profile }, files).apiKey;

describe("diversify connect", () => {
  it("asks for full access by a code, and keeps the key under the profile beside the owner's sign-in", async () => {
    const files = disk();
    saveCredential(files, HOME, { kind: "session", token: "a-session", address: "0xowner", expiresAt: "2099-01-01T00:00:00.000Z" });
    const e = engine(2);
    const r = await cli(["connect"], files, e.fetch);
    expect(r).toMatchObject({ code: 0, out: "" });
    expect(r.err).toContain(LINK);
    expect(e.started).toEqual([{ name: "agent@laptop", grant: "key", scope: "full" }]);
    expect(keyOf(files, "agent")).toBe("acr_paired");
    expect(resolveCredentials({}, files)).toMatchObject({ source: "session" });
    expect(files.all["pending.json"]).not.toContain(DEVICE);
  });

  it("goes on waiting for the same code when an agent's shell ended it, and answers in JSON", async () => {
    const files = disk();
    const e = engine(30);
    // Without a terminal it stops by itself after 50 seconds: 25 questions.
    const first = await cli(["connect", "--json"], files, e.fetch);
    expect(first.code).toBe(75);
    expect(JSON.parse(first.out)).toEqual({ status: "pending", profile: "agent", userCode: "BCDF-GHJK", link: LINK, expiresAt: expect.any(String) });
    expect(JSON.parse(first.err.split("\n").at(-2)!)).toMatchObject({ error: { code: "not_approved_yet", retryable: true } });
    const other = await cli(["connect", "--access", "read"], files, e.fetch);
    expect(other).toMatchObject({ code: 2, err: expect.stringContaining("--cancel") });
    const second = await cli(["connect", "--json"], files, e.fetch);
    expect(second.code).toBe(0);
    expect(e.started).toHaveLength(1);
    expect(
      second.out
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as object),
    ).toEqual([
      expect.objectContaining({ status: "pending", userCode: "BCDF-GHJK" }),
      { status: "connected", profile: "agent", engine: HOME, scope: "full", fresh: true },
    ]);
    // Once more changes nothing.
    expect(JSON.parse((await cli(["connect", "--json"], files, e.fetch)).out)).toMatchObject({ status: "connected", fresh: false });
    expect(e.started).toHaveLength(1);
  });

  it("asks anew after the code expired, after --cancel, and for a key that was revoked", async () => {
    const files = disk();
    expect((await cli(["connect", "--timeout", "2s"], files, engine(9).fetch)).code).toBe(75);
    expect((await cli(["connect"], files, engine(0, { answer: { status: "expired" } }).fetch)).code).toBe(4);
    const e = engine(0);
    expect((await cli(["connect", "--timeout", "2s"], files, engine(9).fetch)).code).toBe(75);
    expect((await cli(["connect", "--cancel"], files, e.fetch)).err).toMatch(/^Forgotten/);
    expect((await cli(["connect"], files, e.fetch)).code).toBe(0);
    e.good.clear();
    const again = await cli(["connect"], files, e.fetch);
    expect(again).toMatchObject({ code: 0, err: expect.stringContaining("revoked or has expired") });
    expect(e.started).toHaveLength(2);
  });

  it("two profiles wait side by side", async () => {
    const files = disk();
    await cli(["connect", "--profile", "one", "--timeout", "2s"], files, engine(9).fetch);
    await cli(["connect", "--profile", "two", "--timeout", "2s"], files, engine(9).fetch);
    expect(Object.keys((JSON.parse(files.all["pending.json"]!) as { requests: object }).requests)).toEqual([`one@${HOME}`, `two@${HOME}`]);
  });

  it("refuses plain http to another machine, a profile that is something else, and what is no access", async () => {
    const files = disk();
    saveCredential(files, HOME, { kind: "session", token: "a-session", address: "0xowner", expiresAt: "2099-01-01T00:00:00.000Z" }, "me");
    saveCredential(files, AWAY, { kind: "key", key: "acr_far" }, "far");
    const e = engine(0);
    expect(await cli(["connect", "--url", "http://box.lan:8787"], files, e.fetch)).toMatchObject({ code: 2, err: expect.stringContaining("unencrypted") });
    expect(await cli(["connect", "--profile", "me"], files, e.fetch)).toMatchObject({ code: 4, err: expect.stringContaining("the owner's sign-in") });
    expect((await cli(["connect", "--profile", "far", "--url", HOME], files, e.fetch)).code).toBe(4);
    expect((await cli(["connect", "--access", "owner"], files, e.fetch)).code).toBe(2);
    expect((await cli(["connect", "acr_pasted"], files, e.fetch)).code).toBe(2);
    expect(e.started).toEqual([]);
    expect((await cli(["connect", "--url", "http://box.lan:8787", "--allow-plain-http"], files, e.fetch)).code).toBe(0);
  });

  it("keeps nothing of a session it did not ask for, and ends it", async () => {
    const files = disk();
    const e = engine(0, { answer: { status: "approved", token: "a-session", address: "0xowner", expiresAt: "2099-01-01T00:00:00Z" } });
    expect((await cli(["connect"], files, e.fetch)).code).toBe(1);
    expect(e.ended).toEqual(["diversify_session=a-session"]);
    expect(files.all["credentials.json"]).not.toContain("a-session");
  });

  it("with an engine that gives no key by a code says how else; a person can type one", async () => {
    const old = { start: () => Response.json({ error: "bad_request", message: "unrecognized key" }, { status: 400 }) };
    expect(await cli(["connect"], disk(), engine(0, old).fetch)).toMatchObject({
      code: 4,
      err: expect.stringContaining("diversify login --key --profile agent"),
    });
    const files = disk();
    const e = engine(0, old);
    e.good.add("acr_typed");
    const typed = await cli(["connect"], files, e.fetch, { canAsk: true, inIsTerminal: true, askSecret: async () => "acr_typed" });
    expect(typed.code).toBe(0);
    expect(keyOf(files, "agent")).toBe("acr_typed");
  });
});

describe("diversify agent setup", () => {
  const home = () => {
    const files: Record<string, string> = {};
    const ran: string[][] = [];
    let registered = false;
    const over: Partial<CliIo> = {
      env: { CLAUDE_CONFIG_DIR: "/home/me/.claude" },
      textFile: {
        read: (path) => files[path] ?? null,
        write: (path, text) => {
          files[path] = text;
        },
      },
      run: async (command, args) => {
        ran.push([command, ...args]);
        if (args[1] === "add") registered = true;
        return args[1] === "get" ? (registered ? 0 : 1) : 0;
      },
    };
    return { files, ran, over };
  };
  const SKILL = "/home/me/.claude/skills/diversify/SKILL.md";

  it("gives Claude Code the key, the server and the skill, says what is in the way, and can be run again", async () => {
    const [disks, me] = [disk(), home()];
    const e = engine(1, { blockers: [{ code: "vault_locked", message: "The vault is locked.", nextAction: "The owner unlocks it." }] });
    const r = await cli(["agent", "setup", "claude-code"], disks, e.fetch, me.over);
    expect(r.code).toBe(0);
    expect(e.started).toEqual([{ name: "claude-code@laptop", grant: "key", scope: "full" }]);
    expect(me.ran.at(-1)!.slice(0, 6)).toEqual(["claude", "mcp", "add", "diversify", "--scope", "user"]);
    expect(me.files[SKILL]).toMatch(/^---\nname: diversify\n/);
    expect(r.err).toContain('"allow": ["mcp__diversify__*"]');
    expect(r.err).toContain("In the way: The vault is locked. The owner unlocks it.");
    const ran = me.ran.length;
    const again = await cli(["agent", "setup", "claude-code"], disks, e.fetch, me.over);
    expect(again).toMatchObject({ code: 0, err: expect.stringContaining("The skill is up to date") });
    expect(e.started).toHaveLength(1);
    expect(me.ran.slice(ran).map((c) => c[2])).toEqual(["get"]);
  });

  it("does nothing before the owner approved, and leaves a skill it did not write", async () => {
    const [disks, me] = [disk(), home()];
    const waiting = engine(99);
    expect((await cli(["agent", "setup", "claude-code"], disks, waiting.fetch, me.over)).code).toBe(75);
    expect(me).toMatchObject({ files: {}, ran: [] });
    me.files[SKILL] = "mine";
    const r = await cli(["agent", "setup", "claude-code"], disks, engine(0).fetch, me.over);
    expect(r).toMatchObject({ code: 0, err: expect.stringContaining("Left as it is") });
    expect(me.files[SKILL]).toBe("mine");
    me.files[SKILL] = `${SKILL_MARK} old`;
    const e = engine(0);
    e.good.add("acr_paired");
    await cli(["agent", "setup", "claude-code"], disks, e.fetch, me.over);
    expect(me.files[SKILL]).toContain("# diversify from a shell");
  });

  it("prints the entry for another client, and from the container what to run here", async () => {
    const r = await cli(["agent", "setup", "cursor", "--access", "read"], disk(), engine(0, { scope: "read" }).fetch, home().over);
    expect(JSON.parse(r.out)).toMatchObject({ mcpServers: { diversify: { args: expect.arrayContaining(["--profile", "cursor"]) } } });
    const docker = await cli(["agent", "setup", "claude-code"], disk(), engine(0).fetch, { env: { DIVERSIFY_LAUNCHER: "/srv/diversify/bin/diversify" } });
    expect(docker.out).toContain("claude mcp add diversify --scope user -- /srv/diversify/bin/diversify mcp serve --profile claude-code");
    expect(docker.err).toContain("/srv/diversify/bin/diversify guide --skill > ~/.claude/skills/diversify/SKILL.md");
  });

  it("refuses what it does not know before it asks for a key", async () => {
    const e = engine(0);
    for (const argv of [["setup"], ["setup", "emacs"], ["remove", "cursor"], ["setup", "cursor", "--scope", "user"], ["setup", "cursor", "--name", "a b"]])
      expect((await cli(["agent", ...argv], disk(), e.fetch)).code, argv.join(" ")).toBe(2);
    expect(e.started).toEqual([]);
  });
});
