import { mkdtempSync, readdirSync, readFileSync, statSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIVE_CONFIRM_PHRASE } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { configFiles } from "../src/cli/config-files.ts";
import { consentFor, consentLevels } from "../src/cli/consent.ts";
import type { ConfigFiles } from "../src/cli/credentials.ts";
import { ownerCommands, valueText } from "../src/cli/owner-commands.ts";
import { allCommands, runCli, type CliIo } from "../src/cli/run.ts";
import { createTools } from "../src/tools.ts";
import { fakeApi } from "./helpers.ts";

const PASSWORD = "canary-password-never-printed";
const TOKEN = "canary-session-never-printed";
const URL_ = "http://127.0.0.1:1";
const owner = (over = {}) => ({
  body: {
    kind: "owner",
    scope: "admin",
    permissions: { read: true, control: true, manageStrategies: true, trade: true, transfer: true, withdraw: true },
    vaultUnlocked: true,
    tradingMode: "paper",
    killSwitch: false,
    ...over,
  },
});
const wallet = {
  id: "w1",
  chain: "ethereum",
  address: `0x${"a".repeat(40)}`,
  label: "Main",
  role: "deposit",
  hasKey: true,
  keySource: "seed",
  vault: null,
  derivationPath: null,
  enabled: true,
  createdAt: "2026-12-01T00:00:00Z",
};
const TO = `0x${"b".repeat(40)}`;

function memory(initial: Record<string, string> = {}): ConfigFiles & { all: Record<string, string> } {
  const all = { ...initial };
  return {
    all,
    read: (n) => all[n] ?? null,
    write: (n, t) => {
      all[n] = t;
    },
  };
}
const signedIn = (credential: object = { kind: "session", token: TOKEN, address: "0xowner", expiresAt: "2026-12-24T10:00:00Z" }) =>
  memory({ "credentials.json": JSON.stringify({ version: 1, current: URL_, engines: { [URL_]: credential } }) });

async function cli(argv: string[], routes: Parameters<typeof fakeApi>[0] = {}, over: Partial<CliIo> & { answers?: string[]; secrets?: string[] } = {}) {
  const { fetchMock, calls } = fakeApi(routes);
  const { answers = [], secrets = [], ...io } = over;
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
    canAsk: answers.length + secrets.length > 0,
    ask: async () => answers.shift() ?? "",
    askSecret: async () => secrets.shift() ?? null,
    files: signedIn(),
    saveFile: () => {},
    deviceName: "me@laptop",
    wait: async () => {},
    readFile: () => {
      throw new Error("no such file");
    },
    readStdin: async () => "",
    fetch: fetchMock as unknown as typeof fetch,
    ...io,
  });
  expect(out + err).not.toContain(PASSWORD);
  expect(out + err).not.toContain(TOKEN);
  return { code, out, err, calls, writes: calls.filter((c) => c.method !== "GET") };
}

describe("signing in", () => {
  const start = { body: { deviceCode: "d".repeat(43), userCode: "BCDF-GHJK", expiresAt: "2999-01-01T00:00:00Z", intervalSeconds: 2 } };
  it("in the panel: shows the code and its page, waits, and keeps the session for this engine", async () => {
    let asked = 0;
    const files = memory();
    const r = await cli(
      ["login", "--panel", "--url", "http://127.0.0.1:1/"],
      {
        "POST /api/auth/device/start": start,
        "POST /api/auth/device/token": () => ({
          body: ++asked < 3 ? { status: "pending" } : { status: "approved", token: TOKEN, address: "0xowner", expiresAt: "2026-12-24T10:00:00Z" },
        }),
      },
      { files },
    );
    expect(r).toMatchObject({ code: 0, out: "" });
    expect(r.err).toContain("http://127.0.0.1:1/settings/account#terminal=BCDF-GHJK");
    expect(r.calls[0]).toMatchObject({ body: { name: "me@laptop" }, headers: { "user-agent": expect.stringMatching(/^diversify-cli\//) } });
    const next = await cli(["get-watchlist"], { "GET /api/watchlist": { body: { tokens: [] } }, "GET /api/whoami": owner() }, { files });
    expect(next).toMatchObject({ code: 0 });
    expect(next.calls.at(-1)!.headers).toMatchObject({ cookie: `diversify_session=${TOKEN}` });
  });
  it("an expired code keeps nothing", async () => {
    const files = memory();
    const r = await cli(
      ["login", "--panel"],
      { "POST /api/auth/device/start": start, "POST /api/auth/device/token": { body: { status: "expired" } } },
      { files },
    );
    expect(r.code).toBe(4);
    expect(files.all).toEqual({});
  });
  it("with an API key: typed when asked, checked first, never taken as an option", async () => {
    const files = memory();
    const whoami = { "GET /api/whoami": owner({ kind: "apikey", scope: "control" }) };
    expect((await cli(["login", "--url", URL_], whoami, { files, answers: ["2"], secrets: [TOKEN] })).err).toContain("API key (control)");
    expect(files.all["credentials.json"]).toContain(TOKEN);
    expect((await cli(["login", "--key", TOKEN], whoami)).code).toBe(2);
    const refused = memory();
    const bad = await cli(
      ["login", "--key"],
      { "GET /api/whoami": { status: 401, body: { error: "unauthorized", message: "no" } } },
      { files: refused, readStdin: async () => TOKEN },
    );
    expect(bad.code).toBe(4);
    expect(refused.all).toEqual({});
  });
  it("DIVERSIFY_API_KEY wins over the owner's session, and goes to the environment's engine only", async () => {
    const files = memory({
      "credentials.json": JSON.stringify({
        version: 1,
        current: "http://elsewhere.test",
        engines: { "http://elsewhere.test": { kind: "session", token: TOKEN, address: "0x", expiresAt: "" } },
      }),
    });
    const seen: string[] = [];
    const spy = (async (input: string | URL, init?: RequestInit) => {
      seen.push(`${new URL(String(input)).origin} ${JSON.stringify(init?.headers)}`);
      return new Response("{}", { status: 401 });
    }) as unknown as typeof fetch;
    await cli(["get-overview"], {}, { files, env: { DIVERSIFY_API_KEY: "k-env" }, fetch: spy });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^http:\/\/127\.0\.0\.1:8787 .*Bearer k-env/);
    expect(seen[0]).not.toContain(TOKEN);
  });
  it("an ended session says so; logout ends it on the engine and here", async () => {
    const ended = await cli(["get-vault"], { "GET /api/vault": { status: 401, body: { error: "unauthorized", message: "Sign in required" } } });
    expect(ended.code).toBe(4);
    expect(ended.err).toMatch(/sign-in to .* has ended.*\nNext: Run diversify login/);
    const files = signedIn();
    expect((await cli(["logout"], { "POST /api/auth/logout": { body: { ok: true } } }, { files })).writes).toHaveLength(1);
    expect(files.all["credentials.json"]).not.toContain(TOKEN);
  });
  it("the file is the owner's alone, and one that others can read is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "diversify-cli-"));
    try {
      const files = configFiles({ DIVERSIFY_CONFIG_DIR: join(dir, "c") });
      files.write("credentials.json", "{}");
      const path = join(dir, "c", "credentials.json");
      expect([statSync(path).mode & 0o777, statSync(join(dir, "c")).mode & 0o777]).toEqual([0o600, 0o700]);
      expect(files.read("credentials.json")).toBe("{}");
      chmodSync(path, 0o644);
      expect(() => files.read("credentials.json")).toThrow("chmod 600");
      expect(readdirSync(join(dir, "c"))).toEqual(["credentials.json"]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("the owner's commands", () => {
  it("cover every write of the engine that the shared tools don't", () => {
    // By a browser only: signing in, passkeys; and the terminal's own sign-in (login.ts).
    const elsewhere = /^\/api\/(auth\/(challenge|verify|logout|device\/.*)|vault\/passkeys\/(register|unlock).*)$/;
    const read = (dir: string) => {
      const at = new URL(dir, import.meta.url);
      return readdirSync(at)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => readFileSync(new URL(f, at), "utf8"))
        .join("\n");
    };
    const routes = [...read("../../server/src/api/").matchAll(/\br\.(post|put|patch|delete)\(\s*"(\/api\/[^"]+)"/g)].map((m) => ({
      method: m[1]!,
      path: m[2]!,
    }));
    expect(routes.length).toBeGreaterThan(80);
    const sources = read("../src/") + read("../src/cli/");
    const uncovered = routes.filter(({ method, path }) => {
      if (elsewhere.test(path)) return false;
      const shape = path.split(/:\w+/).map((s) => s.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&"));
      const asRoute = new RegExp(`"${method.toUpperCase()} ${shape.join(":\\w+")}"`);
      const asCall = new RegExp(`\\.${method}\\(\\s*[\`"]${shape.join("\\$\\{[^`]*?\\}")}[\`"]`);
      return !asRoute.test(sources) && !asCall.test(sources);
    });
    // Reached by a tool that builds the address from its argument (manage_execution), or measured in one go (refresh_token_analysis).
    expect(uncovered.map((r) => `${r.method} ${r.path}`).filter((r) => !/executions\/:id\/|tradability|tokens\/:chain\/:address\/refresh/.test(r))).toEqual([]);
  });
  it("are never MCP tools, and no name is used twice", () => {
    const mcp = new Set(createTools().map((t) => t.name));
    expect(ownerCommands().filter((c) => mcp.has(c.name))).toEqual([]);
    const names = allCommands().map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
  });
  it("a key is refused before anything is sent", async () => {
    const r = await cli(["get-vault"], {}, { env: { DIVERSIFY_API_KEY: "k", DIVERSIFY_URL: URL_ } });
    expect(r.code).toBe(4);
    expect(r.err).toContain("no API key may do it");
    expect(r.calls.map((c) => c.path)).toEqual(["/api/whoami"]);
  });

  const money = {
    "GET /api/whoami": owner({ tradingMode: "live" }),
    "GET /api/wallets": { body: [wallet] },
    "POST /api/withdraw": { body: { id: "e1", status: "pending" } },
  };
  const send = ["withdraw", "--wallet-id", "w1", "--asset", "native", "--amount", "0.25", "--to", TO];
  it("a withdrawal shows what goes out and takes a yes", async () => {
    expect(await cli(send, money)).toMatchObject({ code: 3, calls: [] });
    const no = await cli(send, money, { answers: ["y"] });
    expect(no).toMatchObject({ code: 3, writes: [] });
    expect(no.err).toMatch(/250000000000000000[\s\S]*REAL MONEY/);
    const yes = await cli(send, money, { answers: ["yes"] });
    expect(yes.writes).toMatchObject([
      {
        path: "/api/withdraw",
        body: { walletId: "w1", asset: "native", amount: "250000000000000000", to: TO, confirm: true, idempotencyKey: expect.any(String) },
      },
    ]);
    expect((await cli([...send, "--yes"], money)).writes).toHaveLength(1);
  });
  it("a new address takes the master password: asked for, piped in, never on the command line", async () => {
    const fresh = [...send, "--new-address", "--save-as", "Cold"];
    const asked = await cli(fresh, money, { answers: ["yes"], secrets: [PASSWORD] });
    expect(asked.writes[0]!.body).toMatchObject({ confirmNewAddress: { password: PASSWORD, saveAs: "Cold" } });
    expect((await cli([...fresh, "--yes"], money)).err).toContain("--password -");
    expect((await cli([...fresh, "--yes", "--password", "-"], money, { readStdin: async () => `${PASSWORD}\n` })).writes[0]!.body).toMatchObject({
      confirmNewAddress: { password: PASSWORD },
    });
    for (const typed of [["--password", PASSWORD], [`--password=${PASSWORD}`], ["--args", JSON.stringify({ password: PASSWORD })]])
      expect(await cli([...fresh, "--yes", ...typed], money)).toMatchObject({ code: 2, calls: [] });
    // Given up at the password: nothing is sent.
    expect(await cli(fresh, money, { answers: ["yes"] })).toMatchObject({ code: 3, writes: [] });
  });
  it("live trading takes its phrase, and --yes is not enough", async () => {
    const live = ["set-trading-mode", "--mode", "live"];
    const routes = { "GET /api/whoami": owner(), "POST /api/settings/trading-mode": { body: {} } };
    expect(await cli([...live, "--yes"], routes)).toMatchObject({ code: 3, calls: [] });
    expect((await cli(live, routes, { answers: ["yes"] })).writes).toEqual([]);
    expect((await cli(live, routes, { answers: [LIVE_CONFIRM_PHRASE] })).writes[0]!.body).toEqual({ mode: "live", confirmPhrase: LIVE_CONFIRM_PHRASE });
    // Back to test trading is a stop: it never asks.
    expect((await cli(["set-trading-mode", "--mode", "paper"], routes)).writes[0]!.body).toEqual({ mode: "paper" });
  });
  it("the server's request for the password is passed on, once", async () => {
    let tries = 0;
    const r = await cli(
      ["set-key-buy-limit", "--daily-usd", "900"],
      {
        "GET /api/whoami": owner(),
        "PATCH /api/settings/key-buys": () =>
          ++tries === 1 ? { status: 400, body: { error: "password_required", message: "Enter the master password" } } : { body: {} },
      },
      { answers: ["yes"], secrets: [PASSWORD] },
    );
    expect(r.code).toBe(0);
    expect(r.writes.map((w) => w.body)).toEqual([{ dailyUsd: 900 }, { dailyUsd: 900, password: PASSWORD }]);
  });
  it("a payment whose answer was lost can be repeated safely", async () => {
    const lost = (async (url: string | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (init?.method === "POST") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      return new Response(JSON.stringify(path.endsWith("whoami") ? owner().body : [wallet]));
    }) as unknown as typeof fetch;
    const r = await cli([...send, "--yes"], {}, { fetch: lost });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/may have gone through.*--idempotency-key [0-9a-f-]{36}/);
  });
  it("a wrong master password is called that, not a lost sign-in", async () => {
    const r = await cli(
      ["unlock-vault"],
      { "GET /api/whoami": owner(), "POST /api/vault/unlock": { status: 401, body: { error: "wrong_password", message: "Wrong password" } } },
      { secrets: [PASSWORD] },
    );
    expect(r).toMatchObject({ code: 1 });
    expect(r.err).toContain("Wrong master password");
  });
  it("every command that takes a secret names it as one", () => {
    const leaky = ownerCommands().flatMap((c) =>
      Object.keys(c.inputSchema)
        .filter((f) => /password|secret|privateKey|mnemonic|botToken|^current$|^next$/i.test(f) && !c.owner!.secrets.includes(f))
        .map((f) => `${c.name}.${f}`),
    );
    expect(leaky).toEqual([]);
  });
  it("whatever moves money asks as such", () => {
    const spending = ownerCommands()
      .filter((c) => consentLevels(c).includes("spend"))
      .map((c) => c.name);
    for (const name of ["withdraw", "trade", "approve_transfer", "approve_bridge", "set_trading_mode", "resume_trading", "release_held_buys", "repair_books"])
      expect(spending).toContain(name);
    const laneTransfers = ownerCommands().find((c) => c.name === "set_lane_transfers")!;
    expect([consentFor(laneTransfers, { on: true }), consentFor(laneTransfers, { on: false })]).toEqual(["spend", "none"]);
  });
});

describe("any request", () => {
  it("reads at once and asks before anything else", async () => {
    const r = await cli(["api", "GET", "/api/events?limit=2"], { "GET /api/events": { body: [{ a: 1 }] } });
    expect(r).toMatchObject({ code: 0, calls: [{ path: "/api/events", query: { limit: "2" } }] });
    expect(await cli(["api", "POST", "/api/vault/lock"], {})).toMatchObject({ code: 3, calls: [] });
    const locked = await cli(["api", "post", "/api/vault/lock", "--body", '{"a":1}', "--yes"], { "POST /api/vault/lock": { body: {} } });
    expect(locked.writes).toMatchObject([{ path: "/api/vault/lock", body: { a: 1 } }]);
  });
  it("stays on the engine's API", async () => {
    for (const path of ["https://evil.test/api/x", "//evil.test/api/", "/api/../admin", "/etc/passwd"])
      expect((await cli(["api", "GET", path])).calls.filter((c) => c.path !== "/api/whoami")).toEqual([]);
  });
});

describe("results", () => {
  it("--out saves the answer and prints none of it", async () => {
    const saved: Record<string, string> = {};
    const r = await cli(
      ["backup-vault", "--out", "b.json"],
      { "GET /api/whoami": owner(), "POST /api/vault/backup": { body: { format: "x", seed: "cipher" } } },
      { secrets: [PASSWORD], saveFile: (p, t) => Object.assign(saved, { [p]: t }) },
    );
    expect(r).toMatchObject({ code: 0, out: "" });
    expect(JSON.parse(saved["b.json"]!)).toEqual({ format: "x", seed: "cipher" });
  });
  it("any answer is readable, and moves no cursor", () => {
    expect(valueText({ a: 1, b: [{ c: "x\u001b[2J" }], d: { e: null }, f: [] })).toBe("a: 1\nb:\n  - c: x [2J\nd:\n  e: none\nf: none");
  });
});
