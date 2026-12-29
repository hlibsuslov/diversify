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
import { fakeApi, USDC } from "./helpers.ts";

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
  id: "5b1e0000-0000-4000-8000-0000000000a1",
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
    inIsTerminal: answers.length + secrets.length > 0,
    newFile: () => ({ save: () => {}, discard: () => {} }),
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
    expect(JSON.parse(files.all["credentials.json"]!).engines).toEqual({});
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
    // The panel's check of one token (.../check): get_tradability quotes the same at any sizes, and waits for the answer.
    expect(
      uncovered.map((r) => `${r.method} ${r.path}`).filter((r) => !/executions\/:id\/|tradability|tokens\/:chain\/:address\/(refresh|check)/.test(r)),
    ).toEqual([]);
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
  const send = ["withdraw", "--wallet-id", "5b1e0000-0000-4000-8000-0000000000a1", "--asset", "native", "--amount", "0.25", "--to", TO];
  it("a withdrawal shows what goes out and takes a yes", async () => {
    expect(await cli(send, money)).toMatchObject({ code: 3, calls: [] });
    const no = await cli(send, money, { answers: ["y"] });
    expect(no).toMatchObject({ code: 3, writes: [] });
    expect(no.err).toMatch(/250000000000000000[\s\S]*REAL MONEY/);
    const yes = await cli(send, money, { answers: ["yes"] });
    expect(yes.writes).toMatchObject([
      {
        path: "/api/withdraw",
        body: {
          walletId: "5b1e0000-0000-4000-8000-0000000000a1",
          asset: "native",
          amount: "250000000000000000",
          to: TO,
          confirm: true,
          idempotencyKey: expect.any(String),
        },
      },
    ]);
    expect((await cli([...send, "--yes"], money)).writes).toHaveLength(1);
  });
  it("an address taken out of the book says how many withdrawals to it were cancelled, when any were", async () => {
    const remove = async (answer: object) =>
      (await cli(["delete-address", "--id", "a1", "--yes"], { "DELETE /api/address-book/a1": { body: { ok: true, ...answer } } })).out;
    expect(await remove({ cancelled: 2 })).toContain("Withdrawals to it cancelled before anything was signed: 2.");
    expect(await remove({ cancelled: 0 })).toMatch(/Removed\.\s*$/);
    expect(await remove({})).toMatch(/Removed\.\s*$/); // an older engine
  });
  it("several assets go in one request: all of one that has no amount, the amount of the other", async () => {
    const many = ["withdraw-many", "--wallet-id", "5b1e0000-0000-4000-8000-0000000000a1", "--to", TO, "--assets", USDC, "--assets", "native=0.25"];
    const engine = { ...money, "POST /api/withdraw/group": { body: { groupId: "g1", state: "sending" } } };
    expect(await cli(many, engine)).toMatchObject({ code: 3, writes: [] });
    const items = [
      { asset: USDC, amount: "max" },
      { asset: "native", amount: "250000000000000000" },
    ];
    expect((await cli([...many, "--yes", "--idempotency-key", "send-one-1"], engine)).writes).toMatchObject([
      { path: "/api/withdraw/group", body: { to: TO, items, confirm: true, groupId: "send-one-1" } },
    ]);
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
  it("bounds of one key: only what is named is sent, null takes one off", async () => {
    const id = "5b1e0000-0000-4000-8000-0000000000c1";
    const engine = {
      "GET /api/whoami": owner({ tradingMode: "paper" }),
      "POST /api/api-keys": { body: { id, secret: "acr_x" } },
      [`PATCH /api/api-keys/${id}`]: { body: { id } },
    };
    const sent = async (argv: string[]) => (await cli([...argv, "--yes"], engine)).writes.map((w) => w.body);
    const make = ["create-api-key", "--name", "Bot", "--scope", "admin"];
    expect(await sent(make)).toEqual([{ name: "Bot", scope: "admin" }]);
    expect(await sent([...make, "--strategies", "s1", "--strategies", "s2", "--daily-buy-usd", "20"])).toEqual([
      { name: "Bot", scope: "admin", bounds: { strategies: ["s1", "s2"], dailyBuyUsd: 20 } },
    ]);
    expect(await sent([...make, "--strategies", "[]"])).toEqual([{ name: "Bot", scope: "admin", bounds: { strategies: [] } }]);
    const change = ["set-key-bounds", "--id", id];
    expect(await sent([...change, "--daily-buy-usd", "0", "--expires-at", "null"])).toEqual([{ bounds: { dailyBuyUsd: 0, expiresAt: null } }]);
    expect(await sent([...change, "--strategies", "null"])).toEqual([{ bounds: { strategies: null } }]);
    expect((await cli([...change, "--strategies", "s1", "--strategies", "null", "--yes"], engine)).err).toContain("null or a list");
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

describe("what the review of the sign-in found", () => {
  it("an empty key is refused, never replaced by the owner's sign-in", async () => {
    for (const env of [{ DIVERSIFY_API_KEY: "" }, { DIVERSIFY_API_KEY: "  " }]) {
      const r = await cli(["status"], { "GET /api/whoami": owner() }, { env });
      expect(r).toMatchObject({ code: 4, calls: [] });
    }
    // A key under its former name is not skipped for the owner's sign-in either.
    expect(await cli(["status"], { "GET /api/whoami": owner() }, { env: { ACCRUE_API_KEY: "k" } })).toMatchObject({ code: 2, calls: [] });
  });
  it("api: a secret goes in from a file only, and is never shown", async () => {
    const body = JSON.stringify({ deep: [{ password: PASSWORD }] });
    for (const typed of [
      ["--body", body],
      ["--args", JSON.stringify({ body: { password: PASSWORD } })],
    ])
      expect(await cli(["api", "POST", "/api/vault/unlock", ...typed, "--yes"], {})).toMatchObject({ code: 2, calls: [] });
    const dry = await cli(["api", "POST", "/api/vault/unlock?a=1", "--body", "@f", "--dry-run"], {}, { readFile: () => body });
    expect(dry.out).toContain("(hidden)");
    expect(dry.out).toContain("?a=1");
  });
  it("a new password is typed twice, and two different ones change nothing", async () => {
    const routes = { "GET /api/whoami": owner(), "POST /api/vault/password": { body: { ok: true } } };
    const slip = await cli(["change-master-password"], routes, { answers: ["yes"], secrets: ["old-password-1", PASSWORD, `${PASSWORD}x`] });
    expect(slip).toMatchObject({ code: 2, writes: [] });
    const good = await cli(["change-master-password"], routes, { answers: ["yes"], secrets: ["old-password-1", PASSWORD, PASSWORD] });
    expect(good.writes[0]!.body).toEqual({ current: "old-password-1", next: PASSWORD });
  });
  it("logout and status take no address: they would act on another engine", async () => {
    for (const name of ["logout", "status"]) expect(await cli([name, "--url", "http://x.test"], {})).toMatchObject({ code: 2, calls: [] });
  });
  it("update-sources keeps the networks it was not told about, and shows no provider's key", async () => {
    const sources = {
      explorers: {},
      checkers: { disabled: [], custom: [] },
      aiAssistant: { target: "chatgpt", customTemplate: null },
      rpc: { ethereum: ["https://eth.example/v2/K3Y"] },
    };
    const routes = {
      "GET /api/whoami": owner(),
      "GET /api/settings": { body: { sources } },
      "PATCH /api/settings/sources": (c: { body: unknown }) => ({ body: { sources: c.body } }),
    };
    const argv = ["update-sources", "--rpc", '{"solana":["https://sol.example/K3Y"]}'];
    const r = await cli([...argv, "--yes", "--json"], routes);
    expect(r.writes[0]!.body).toEqual({ rpc: { ethereum: ["https://eth.example/v2/K3Y"], solana: ["https://sol.example/K3Y"] } });
    const dry = await cli([...argv, "--dry-run"], routes);
    expect(r.out + dry.out).toContain("https://eth.example/***");
    expect(r.out + r.err + dry.out).not.toContain("K3Y");
  });
  it("the text a new sign-in wallet signs keeps its lines both ways", async () => {
    const message = "Sign in\nNonce: 1\n";
    const who = { "GET /api/whoami": owner() };
    const wallet_ = ["--kind", "evm", "--address", TO];
    const text = await cli(["request-sign-in-wallet", ...wallet_], {
      ...who,
      "POST /api/auth/link/challenge": { body: { message, nonce: "1", expiresAt: "" } },
    });
    expect(text.out).toBe(`${message}\n`);
    const add = await cli(
      ["add-sign-in-wallet", ...wallet_, "--message", "@m", "--signature", "0x1", "--yes"],
      { ...who, "POST /api/auth/link/verify": { body: {} } },
      { readFile: () => message },
    );
    expect(add.writes[0]!.body).toMatchObject({ message });
  });
  it("a backup is saved and printed exactly as the engine gave it", async () => {
    const backup = { v: 1, wallets: [{ label: "\u00abОсновний\u00bb" }] };
    const routes = { "GET /api/whoami": owner(), "POST /api/vault/backup": { body: backup } };
    const r = await cli(["backup-vault"], routes, { secrets: [PASSWORD] });
    expect(JSON.parse(r.out)).toEqual(backup);
    const get = await cli(["api", "GET", "/api/baskets"], { "GET /api/baskets": { body: [backup] } });
    expect(JSON.parse(get.out)).toEqual([backup]);
  });
  it("USDC between networks is given in USDC", async () => {
    const plan = [
      "create-bridge",
      "--source-wallet-id",
      "5b1e0000-0000-4000-8000-0000000000a1",
      "--dest-wallet-id",
      "5b1e0000-0000-4000-8000-0000000000a2",
      "--amount",
      "100",
    ];
    const r = await cli(plan, { "GET /api/whoami": owner(), "POST /api/crosschain/bridges": { body: {} } });
    expect(r.writes[0]!.body).toMatchObject({ amount: "100000000" });
  });
  it("signing in again ends the former session; a folder that can't be written is noticed first", async () => {
    const approved = { status: "approved", token: "new-session", address: "0xowner", expiresAt: "2026-12-24T10:00:00Z" };
    const routes = {
      "POST /api/auth/device/start": { body: { deviceCode: "d".repeat(43), userCode: "BCDF-GHJK", expiresAt: "2999-01-01T00:00:00Z", intervalSeconds: 2 } },
      "POST /api/auth/device/token": { body: approved },
      "POST /api/auth/logout": { body: { ok: true } },
    };
    const r = await cli(["login", "--panel"], routes);
    expect(r.calls.at(-1)).toMatchObject({ path: "/api/auth/logout", headers: { cookie: `diversify_session=${TOKEN}` } });
    const locked = {
      read: () => null,
      write: () => {
        throw Object.assign(new Error("no"), { code: "EROFS" });
      },
    };
    expect(await cli(["login", "--panel"], routes, { files: locked })).toMatchObject({ code: 2, calls: [] });
  });
  it("words of an engine nobody trusts yet move no cursor", async () => {
    const r = await cli(["get-overview"], { "GET /api/overview": { status: 400, body: { error: "x", message: "a\u001b[2Jb\u009b" } } });
    expect(r.err).not.toMatch(/[\u001b\u009b]/);
    const j = await cli(["api", "GET", "/api/x"], { "GET /api/x": { body: { a: "\u202e\u009b" } } });
    expect(j.out).not.toMatch(/[\u202e\u009b]/);
    expect(JSON.parse(j.out)).toEqual({ a: "\u202e\u009b" });
  });
  it("--out is opened before the secret is made, and a secret file's name is not repeated", async () => {
    const full = () => {
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    };
    expect(await cli(["create-seed-phrase", "--yes", "--out", "x"], { "GET /api/whoami": owner() }, { newFile: full })).toMatchObject({
      code: 2,
      writes: [],
      out: "",
    });
    const r = await cli(["unlock-vault", "--password", `@${PASSWORD}`], {});
    expect(r).toMatchObject({ code: 2, calls: [] });
  });
  it('a plan whose answer was lost is not "try later"; a wrong wallet is a wrong call', async () => {
    const lost = (async (url: string | URL, init?: RequestInit) => {
      if (init?.method === "POST") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
      return new Response(JSON.stringify(String(url).endsWith("whoami") ? owner().body : [wallet]));
    }) as unknown as typeof fetch;
    expect(
      (
        await cli(
          [
            "create-bridge",
            "--source-wallet-id",
            "5b1e0000-0000-4000-8000-0000000000a1",
            "--dest-wallet-id",
            "5b1e0000-0000-4000-8000-0000000000a2",
            "--amount",
            "1",
          ],
          {},
          { fetch: lost },
        )
      ).code,
    ).toBe(1);
    expect(
      (
        await cli(["withdraw", "--wallet-id", "nope", "--asset", "native", "--amount", "1", "--to", TO, "--dry-run"], {
          "GET /api/wallets": { body: [wallet] },
        })
      ).code,
    ).toBe(2);
  });
});

describe("results", () => {
  it("--out saves the answer and prints none of it", async () => {
    const saved: Record<string, string> = {};
    const r = await cli(
      ["backup-vault", "--out", "b.json"],
      { "GET /api/whoami": owner(), "POST /api/vault/backup": { body: { format: "x", seed: "cipher" } } },
      { secrets: [PASSWORD], newFile: (p) => ({ save: (t) => Object.assign(saved, { [p]: t }), discard: () => {} }) },
    );
    expect(r).toMatchObject({ code: 0, out: "" });
    expect(JSON.parse(saved["b.json"]!)).toEqual({ format: "x", seed: "cipher" });
  });
  it("any answer is readable, and moves no cursor", () => {
    expect(valueText({ a: 1, b: [{ c: "x\u001b[2J" }], d: { e: null }, f: [] })).toBe("a: 1\nb:\n  - c: x [2J\nd:\n  e: none\nf: none");
  });
});

describe("what each owner command sends", () => {
  const preview = async (name: string, args: Record<string, unknown>) => {
    const { owner: extras } = ownerCommands().find((c) => c.name === name)!;
    return extras!.preview(args, {} as never);
  };
  const id = "5b1e0000-0000-4000-8000-0000000000c1";
  it("wallets and the phrase", async () => {
    expect(await preview("create_seed_phrase", { words: 12 })).toMatchObject({
      method: "POST",
      path: "/api/vault/seed",
      body: { mode: "generate", words: 12 },
    });
    // What is shown before the consent never holds the phrase.
    expect((await preview("import_seed_phrase", { mnemonic: "one two three" })).body).toEqual({ mode: "import" });
    const at = { chain: "ethereum", label: "X", role: "deposit" };
    expect((await preview("create_wallet", at)).body).toEqual({ mode: "generate", ...at });
    expect((await preview("watch_wallet", { ...at, address: TO })).body).toEqual({ mode: "watch", ...at, address: TO });
    expect(await preview("set_primary_wallet", { chain: "bsc", walletId: id })).toMatchObject({
      method: "PUT",
      path: "/api/primary-wallets/bsc",
      body: { walletId: id },
    });
    await expect(preview("set_primary_wallet", { chain: "bsc", walletId: id, address: TO })).rejects.toThrow("either walletId or address");
    const close = (await preview("close_token_accounts", { walletId: id })).body as { idempotencyKey: string };
    expect(close).toEqual({ idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });
  it("transfers between networks say yes to exactly one thing", async () => {
    const plan = "h".repeat(20);
    expect((await preview("approve_bridge", { id, planHash: plan })).body).toEqual({ planHash: plan, confirm: true });
    expect(await preview("requote_bridge", { id, slippageBps: 50 })).toMatchObject({
      path: `/api/crosschain/bridges/${id}/requote`,
      body: { slippageBps: 50, confirm: true },
    });
    expect((await preview("resolve_bridge", { id, outcome: "arrived", amount: "1.5" })).body).toEqual({ outcome: "arrived", amount: "1500000", confirm: true });
  });
  it("services, sessions and tokens; an id is written so that it stays one part of the address", async () => {
    expect((await preview("remove_provider_key", { id: "jupiter" })).body).toEqual({ keys: { jupiter: null } });
    expect(await preview("end_session", { id: "../vault" })).toEqual({ method: "DELETE", path: "/api/auth/sessions/..%2Fvault", body: undefined });
    expect((await preview("watch_token", { chain: "bsc", address: TO })).body).toEqual({ tokens: [{ chain: "bsc", address: TO }] });
    expect(await preview("unwatch_token", { chain: "bsc", address: TO })).toMatchObject({ method: "DELETE", path: `/api/watchlist/bsc/${TO}` });
    expect((await preview("vault_contract_transaction", { walletId: id, action: { action: "pause" } })).body).toEqual({ action: "pause" });
  });
  it("turning money between networks off asks nothing, anything else is spending", () => {
    const of = (name: string, args: object) => consentFor(allCommands().find((c) => c.name === name)!, args as Record<string, unknown>);
    expect(of("update_cross_chain", { enabled: false })).toBe("none");
    expect(of("update_cross_chain", { enabled: true })).toBe("spend");
    expect(of("update_cross_chain", { enabled: false, maxFeeUsd: 5 })).toBe("spend");
    expect(of("apply_pricing_policy", { dryRun: true })).toBe("none");
    expect(of("apply_pricing_policy", { dryRun: false })).toBe("confirm");
  });
  it("a new key: only a full one needs the master password", () => {
    const { needs } = ownerCommands().find((c) => c.name === "create_api_key")!.owner!;
    expect(needs({ scope: "full" })).toEqual(["password"]);
    expect(needs({ scope: "admin" })).toEqual([]);
  });
});
