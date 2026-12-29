import { LIVE_CONFIRM_PHRASE } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createClient } from "../src/client.ts";
import type { ConfigFiles } from "../src/cli/credentials.ts";
import { allCommands, type CliIo } from "../src/cli/run.ts";
import { runInteractive } from "../src/cli/ui/app.ts";
import { entriesFor, findEntry, hintAt, match, quoted } from "../src/cli/ui/catalogue.ts";
import { splitLine } from "../src/cli/words.ts";
import { edit, EMPTY, layout, lineOf, type Line } from "../src/cli/ui/editor.ts";
import type { Mood } from "@diversify/shared/mascot";
import { mascot } from "../src/cli/ui/mascot.ts";
import { newsOf } from "../src/cli/ui/news.ts";
import { sourceOf, TYPED_IDS } from "../src/cli/ui/sources.ts";
import { box, cut, safeLines, theme, width, wrap } from "../src/cli/ui/text.ts";
import { fakeApi, overviewFixture, strategyFixture, tokenFixture } from "./helpers.ts";
import { bought, buy, liveEngine, STRATEGY } from "./live-engine.ts";
import { terminal } from "./terminal.ts";

const PASSWORD = "canary-password-never-shown";
const TOKEN = "canary-session-never-shown";
const URL_ = "http://127.0.0.1:1";
const TO = `0x${"b".repeat(40)}`;
const who = (over = {}) => ({
  kind: "owner",
  scope: "admin",
  permissions: { read: true, control: true, manageStrategies: true, trade: true, transfer: true, withdraw: true },
  vaultUnlocked: true,
  tradingMode: "paper",
  killSwitch: false,
  ...over,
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
const balance = { asset: "native", symbol: "ETH", decimals: 18, amount: "2000000000000000000", usdValue: 6000, priceUsd: 3000 };

type Routes = Parameters<typeof fakeApi>[0];
const leave: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of leave.splice(0)) await f();
});

/** The interactive mode in a terminal of its own, signed in unless `files` says otherwise. */
async function app(
  routes: Routes = {},
  over: {
    files?: Record<string, string>;
    env?: Record<string, string>;
    size?: [number, number];
    fetch?: typeof fetch;
    read?: Record<string, string>;
    open?: { watch: string | null };
  } = {},
) {
  const term = terminal(...(over.size ?? [90, 30]));
  const all: Record<string, string> = over.files ?? {
    "credentials.json": JSON.stringify({
      version: 1,
      current: URL_,
      engines: { [URL_]: { kind: "session", token: TOKEN, address: "0xowner", expiresAt: "2999-01-01T00:00:00Z" } },
    }),
  };
  const files: ConfigFiles = {
    read: (n) => all[n] ?? null,
    write: (n, t) => {
      all[n] = t;
    },
  };
  const { fetchMock, calls } = fakeApi({
    "GET /api/whoami": { body: who() },
    "GET /api/overview": { body: overviewFixture },
    "GET /api/wallets": { body: [wallet] },
    "GET /api/wallets/w1/balances": { body: [balance] },
    "GET /api/strategies": { body: [] },
    "GET /api/address-book": { body: [] },
    "GET /api/stream": { status: 401 },
    ...routes,
  });
  const io: CliIo = {
    // Nothing moves unless a test is about that.
    env: { DIVERSIFY_REDUCED_MOTION: "1", ...over.env },
    out: () => {},
    err: () => {},
    outIsTerminal: true,
    inIsTerminal: true,
    canAsk: true,
    ask: async () => "",
    askSecret: async () => null,
    files,
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "me@laptop",
    wait: () => new Promise((r) => setTimeout(r, 5)),
    readFile: (path) => {
      if (over.read?.[path] === undefined) throw new Error("no such file");
      return over.read[path];
    },
    readStdin: async () => "",
    fetch: over.fetch ?? (fetchMock as unknown as typeof fetch),
  };
  let code: number | null = null;
  const running = runInteractive(allCommands(), io, term.tty, over.open).then((c) => {
    code = c;
  });
  leave.push(async () => {
    for (let i = 0; i < 8 && code === null; i++) await term.key("c", { ctrl: true });
    await running;
    expect(term.raw()).not.toContain(PASSWORD);
    expect(term.raw()).not.toContain(TOKEN);
    expect(all["history.json"] ?? "").not.toContain(PASSWORD);
  });
  await term.settled();
  return { ...term, calls, files: all, code: () => code, writes: () => calls.filter((c) => c.method !== "GET") };
}

describe("text of a terminal", () => {
  it("counts columns, not characters", () => {
    expect([width("abc"), width("日本"), width("👨‍👩‍👧"), width("e\u0301"), width("\x1b[1mhi\x1b[22m")]).toEqual([3, 4, 2, 1, 2]);
    expect(width(cut("日本語", 4))).toBeLessThanOrEqual(4);
    for (const l of wrap(`one two ${"x".repeat(50)} 日本語日本語`, 11)) expect(width(l)).toBeLessThanOrEqual(11);
    for (const l of box(["日本", "a".repeat(99)], 20, (s) => s, "a very long title indeed")) expect(width(l)).toBe(20);
  });
  it("takes from others' text what moves the cursor or turns its direction", () => {
    expect(safeLines("a\x1b[2Jb\u202ec\u009bd\r\ne")).toBe("a[2Jbcd\ne");
  });
  it("NO_COLOR is obeyed", () => {
    expect(theme({ NO_COLOR: "1" }).bad("x")).toBe("x");
  });
});

describe("the whole window", () => {
  it("the prompt stays at the bottom, the wheel and PgUp go back through the answers, typing comes to the newest", async () => {
    const a = await app({}, { size: [90, 24] });
    expect(a.window().split("\n").at(-1)).toContain("vault open");
    expect(a.behind()).toBe("");
    for (let i = 0; i < 4; i++) await a.enter("/wallets");
    const newest = a.window();
    await a.key("wheelup");
    expect(a.window()).toMatch(/↓ \d+ more lines · PgDn/);
    await a.key("pageup");
    await a.key("pageup");
    await a.key("pageup");
    expect(a.window().trimStart()).toMatch(/^❯ \/wallets/);
    await a.key("x");
    await a.key("backspace");
    expect(a.window()).toBe(newest);
  });
  it("a long text on it is moved by the wheel too", async () => {
    const a = await app({}, { size: [90, 24] });
    await a.enter("/help");
    await a.key("wheeldown");
    expect(a.window()).toMatch(/ 4-\d+ of /);
  });
});

describe("typing", () => {
  const press = (l: Line, name: string, over = {}): Line => edit(l, { name, text: "", ctrl: false, meta: false, shift: false, ...over }) ?? l;
  it("moves and deletes by letter, word and line", () => {
    const l = lineOf("one two three");
    expect(press(l, "w", { ctrl: true }).text).toBe("one two ");
    expect(press(l, "u", { ctrl: true }).text).toBe("");
    expect(press(press(l, "a", { ctrl: true }), "k", { ctrl: true })).toEqual(EMPTY);
    expect(press(press(l, "b", { meta: true }), "backspace").text).toBe("one twothree");
    // One press takes a whole emoji, however many characters it is made of.
    expect(press(lineOf("a👨‍👩‍👧"), "backspace").text).toBe("a");
  });
  it("a long line goes on in the next row, the cursor with it", () => {
    expect(layout(lineOf("abcdef"), 4)).toMatchObject({ row: 1, col: 2 });
    expect(layout(lineOf("ab\ncd"), 10)).toMatchObject({ rows: ["ab", "cd"], row: 1, col: 2 });
  });
});

describe("the / menu", () => {
  const commands = allCommands();
  const mine = entriesFor(commands, who() as never);
  it("no two entries share a name, and every short name leads to a command", () => {
    const words = mine.map((e) => e.word);
    expect(new Set(words).size).toBe(words.length);
    expect(mine.filter((e) => !e.command && !e.own)).toEqual([]);
    for (const w of ["portfolio", "history", "send", "live", "paper", "stop", "keys"]) expect(findEntry(mine, `/${w}`)?.command).toBeDefined();
  });
  it("a key sees only what it may do", () => {
    const key = who({
      kind: "apikey",
      scope: "read",
      permissions: { read: true, control: false, manageStrategies: false, trade: false, transfer: false, withdraw: false },
    });
    const words = entriesFor(commands, key as never).map((e) => e.word);
    expect(words).toContain("portfolio");
    for (const w of ["live", "send", "reveal-private-key", "create-api-key", "stop"]) expect(words).not.toContain(w);
  });
  it("the best match is first", () => {
    expect(match(mine, "por")[0]!.word).toBe("portfolio");
    expect(match(mine, "buys")[0]!.word).toBe("buys");
    expect(match(mine, "private key").length + match(mine, "reveal").length).toBeGreaterThan(0);
  });
  it("splits a line as a shell does, and what it quotes it reads back", () => {
    for (const s of ["plain", "two words", "it's", 'a "b" c', "back\\slash", ""]) expect(splitLine(`x ${quoted(s)}`).words[1]?.text ?? "").toBe(s);
    expect(splitLine("a 'b").open).toBe(true);
  });
  it("offers options and never a secret one", () => {
    const line = "/unlock --";
    expect(hintAt(line, line.length, mine)?.options?.map((o) => o.option)).not.toContain("--password");
    const send = "/send --";
    expect(hintAt(send, send.length, mine)?.options?.map((o) => o.option)).toContain("--wallet-id");
  });
  it("every id can be picked from a list", () => {
    const missing = commands.filter((c) => "id" in c.inputSchema && !TYPED_IDS.has(c.name) && !sourceOf(c, "id")).map((c) => c.name);
    expect(missing).toEqual([]);
  });
});

describe("news", () => {
  const execution = { id: "e1", kind: "auto_buy", mode: "paper", status: "failed", chain: "mock", usdValue: 5, error: "No route" };
  it("says each thing once, and test as test", () => {
    const seen = new Set<string>();
    expect(newsOf({ type: "execution", execution }, seen)).toEqual({
      line: "Buy $5.00 on mock failed: No route (test)",
      tone: "bad",
      of: { ids: ["e1"], strategyId: null },
    });
    expect(newsOf({ type: "execution", execution }, seen)).toBeNull();
    expect(newsOf({ type: "event", event: { level: "error", message: "No route" } }, seen)).toBeNull();
    expect(newsOf({ type: "execution", execution: { ...execution, status: "pending" } }, seen)).toBeNull();
    expect(newsOf({ type: "something new" }, seen)).toBeNull();
  });
  it("a token's name moves no cursor", () => {
    const deposit = { id: "d", chain: "mock", symbol: "\x1b[2JX", usdValue: null, status: "confirmed", simulated: false };
    const said = newsOf({ type: "deposit", deposit: { ...deposit, chain: "\x1b]0;x\x07mock" } }, new Set());
    expect(said).not.toBeNull();
    expect(JSON.stringify(said)).not.toMatch(/u001b|u0007/);
  });
});

describe("the interactive mode", () => {
  it("the greeting is there until something is asked, and comes back with /clear", async () => {
    const a = await app();
    expect(a.window()).toMatch(/Diversify v\d/);
    await a.type("/sta");
    expect(a.window()).toMatch(/Diversify v\d/);
    await a.enter("tus");
    expect(a.text()).toContain("Signed in");
    expect(a.text()).not.toMatch(/Diversify v\d/);
    await a.enter("/clear");
    expect(a.window()).toMatch(/Diversify v\d/);
  });
  it("greets, says the mode and who it is, and leaves on Ctrl+C twice", async () => {
    const a = await app();
    expect(a.text()).toContain("owner");
    expect(a.window()).toContain("TEST · vault open · owner");
    await a.key("c", { ctrl: true });
    expect(a.window()).toContain("Press Ctrl+C again to leave");
    expect(a.code()).toBeNull();
    await a.key("c", { ctrl: true });
    expect(a.code()).toBe(0);
  });
  it("redraws in place: what was typed is on the screen once", async () => {
    const a = await app();
    await a.type("/portfolio");
    expect(a.text().match(/❯ \/portfolio/g)).toHaveLength(1);
    expect(a.cursor().col).toBe("❯ /portfolio".length);
    await a.resize(50, 20);
    expect(a.window().match(/❯ \/portfolio/g)).toHaveLength(1);
  });
  it("Esc closes the menu, then clears; two at once clear", async () => {
    const a = await app();
    await a.type("/st");
    expect(a.window()).toContain("/strategies");
    await a.key("escape");
    expect(a.window()).not.toContain("/strategies");
    expect(a.window()).toContain("❯ /st");
    await a.key("escape", { meta: true });
    expect(a.window()).not.toContain("❯ /st");
  });
  it("sends money only after wallet, asset, amount and address were asked, and a yes that is not the default", async () => {
    const sent = { body: { id: "e1", status: "pending", mode: "paper" } };
    const book = [{ id: "b", chain: "ethereum", address: TO, label: "Cold", createdAt: "" }];
    const a = await app({ "POST /api/withdraw": sent, "GET /api/address-book": { body: book } });
    await a.enter("/send");
    expect(a.window()).toContain("Main");
    await a.enter();
    expect(a.window()).toContain("holds 2, $6000.00");
    await a.enter();
    await a.enter("0.5");
    expect(a.window()).toContain("Cold");
    await a.enter();
    await a.enter();
    expect(a.window()).toContain("Do it?");
    expect(a.window()).toContain("Main, ethereum");
    // Enter alone is "No".
    await a.enter();
    expect(a.writes()).toEqual([]);
    await a.enter(`/send --wallet-id w1 --asset native --amount 0.5 --to ${TO}`);
    await a.enter();
    expect(a.window()).toContain("Do it?");
    await a.key("1");
    expect(a.writes()).toHaveLength(1);
    expect(a.writes()[0]!.body).toMatchObject({ walletId: "w1", asset: "native", amount: "500000000000000000", to: TO, confirm: true });
  });
  it("keys typed before a question about money do not answer it", async () => {
    const answers: ((r: Response) => void)[] = [];
    const { fetchMock, calls } = fakeApi({ "GET /api/whoami": { body: who() } });
    let slow = false;
    const a = await app(
      {},
      {
        fetch: ((url: string | URL, init?: RequestInit) =>
          slow && String(url).endsWith("/api/wallets") ? new Promise((r) => answers.push(r)) : fetchMock(url, init)) as unknown as typeof fetch,
      },
    );
    slow = true;
    await a.enter(`/send --wallet-id w1 --asset native --amount 0.5 --to ${TO} --new-address --save-as Cold`);
    await a.key("1");
    await a.key("return");
    for (let i = 0; i < 3; i++) {
      for (const answer of answers.splice(0)) answer(new Response(JSON.stringify([wallet])));
      await a.settled();
    }
    await a.key("escape");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });
  it("live trading asks for the engine's phrase, word for word", async () => {
    const a = await app({ "POST /api/settings/trading-mode": { body: {} } });
    await a.enter("/live");
    expect(a.window()).toContain("REAL MONEY");
    await a.enter("yes");
    expect(a.writes()).toEqual([]);
    expect(a.window()).toContain("Those are not the words.");
    await a.key("u", { ctrl: true });
    await a.enter(LIVE_CONFIRM_PHRASE);
    expect(a.writes()[0]!.body).toEqual({ mode: "live", confirmPhrase: LIVE_CONFIRM_PHRASE });
  });
  it("plan mode sends nothing", async () => {
    const a = await app();
    await a.key("tab", { shift: true });
    expect(a.window()).toContain("plan mode");
    await a.enter("/lock");
    expect(a.window()).toContain("not sent");
    expect(a.writes()).toEqual([]);
  });
  it("a locked vault is offered to be opened; the password is dots", async () => {
    let open = false;
    const a = await app({
      "GET /api/whoami": () => ({ body: who({ vaultUnlocked: open }) }),
      "POST /api/vault/unlock": () => {
        open = true;
        return { body: { ok: true } };
      },
    });
    await a.enter("/unlock");
    if (a.window().includes("Do it?")) await a.key("1");
    await a.paste(`${PASSWORD}\n`);
    expect(a.window()).toContain("•••");
    await a.enter();
    expect(a.writes()[0]!.body).toEqual({ password: PASSWORD });
    expect(a.window()).toContain("vault open");
  });
  it("a secret is shown on the other screen and leaves nothing behind", async () => {
    const key = `0x${"9".repeat(64)}`;
    const a = await app({ "POST /api/wallets/w1/reveal": { body: { privateKey: key, format: "hex" } } });
    await a.enter("/reveal-private-key");
    await a.enter();
    await a.key("1");
    await a.paste(PASSWORD);
    await a.enter();
    expect(a.window()).toContain(key.slice(0, 40));
    await a.key("escape");
    expect(a.text()).not.toContain(key.slice(0, 20));
    await a.key("o", { ctrl: true });
    expect(a.text()).not.toContain(key.slice(0, 20));
    await a.key("escape");
  });
  it("signs in through the panel or with a key, from one menu", async () => {
    let confirmed = false;
    const session = "canary-new-session";
    const start = { deviceCode: "d".repeat(43), userCode: "BCDF-GHJK", expiresAt: "2999-01-01T00:00:00Z", intervalSeconds: 2 };
    const signed = (c: { headers: Record<string, string> }) =>
      c.headers.cookie?.includes(session) || c.headers.authorization ? { body: who() } : { status: 401, body: {} };
    const routes: Routes = {
      "GET /api/whoami": signed,
      "POST /api/auth/device/start": { body: start },
      "POST /api/auth/device/token": () => ({
        body: !confirmed ? { status: "pending" } : { status: "approved", token: session, address: "0xowner", expiresAt: "2999-01-01T00:00:00Z" },
      }),
    };
    const a = await app(routes, { files: {}, env: { DIVERSIFY_URL: URL_ } });
    expect(a.window()).toContain("In the panel");
    expect(a.window()).toContain("API key");
    await a.key("1");
    const until = async (seen: string) => {
      for (let i = 0; i < 100 && !a.text().includes(seen); i++) await new Promise((r) => setTimeout(r, 10));
    };
    await until("BCDF-GHJK");
    expect(a.window()).toContain("BCDF-GHJK");
    confirmed = true;
    await until("Signed in as the owner");
    expect(a.text()).toContain("Signed in as the owner");
    expect(a.files["credentials.json"]).toContain(session);
    expect(a.raw()).not.toContain(session);

    const b = await app(
      { "GET /api/whoami": (c) => (c.headers.authorization ? { body: who({ kind: "apikey", scope: "read" }) } : { status: 401, body: {} }) },
      { files: {}, env: { DIVERSIFY_URL: URL_ } },
    );
    await b.key("2");
    await b.paste("dvk_canary-key");
    await b.enter();
    expect(b.text()).toContain("with an API key: read");
    expect(b.raw()).not.toContain("canary-key");
  });
  it("Esc leaves a slow read; what a refused line held is not kept", async () => {
    const { fetchMock } = fakeApi({ "GET /api/whoami": { body: who() } });
    const a = await app(
      {},
      {
        fetch: ((url: string | URL, init?: RequestInit) =>
          String(url).endsWith("/balances") || String(url).endsWith("/api/wallets") ? new Promise(() => {}) : fetchMock(url, init)) as unknown as typeof fetch,
      },
    );
    await a.enter("/send");
    expect(a.window()).toContain("esc to interrupt");
    await a.key("escape");
    expect(a.window()).toContain("Nothing was changed.");
    await a.enter("/unlock --password hunter2-typed-here");
    expect(a.files["history.json"] ?? "").not.toContain("hunter2");
  });
  it("a share is asked in percent and sent in basis points", async () => {
    const quote = { "GET /api/tokens": { body: { items: [], total: 0 } } };
    const a = await app({ ...quote, "POST /api/trade": { body: { id: "e", status: "pending", mode: "paper" } } });
    await a.enter(`/swap --wallet-id w1 --asset-in native --asset-out ${TO} --amount 1`);
    await a.type("");
    const at = a
      .window()
      .split("\n")
      .findIndex((l) => l.includes("Slippage"));
    expect(at).toBeGreaterThan(0);
    const place = /(\d)\. Slippage/.exec(a.window())![1]!;
    await a.key(place);
    expect(a.window()).toContain("In percent: 0.5 is half a percent.");
    await a.enter("0.5");
    await a.enter();
    expect(a.window()).toMatch(/slippage +0\.5%/);
    await a.key("1");
    expect(a.writes()[0]!.body).toMatchObject({ slippageBps: 50 });
  });
});

describe("what the review of the interactive mode found", () => {
  const strategy = { id: "s1", name: "Weekly", chain: "ethereum", walletId: "w1", enabled: true };
  const live = { "GET /api/whoami": { body: who({ tradingMode: "live" }) } };
  it("a secret from a file is not in the question", async () => {
    const secret = `0x${"7".repeat(64)}`;
    const a = await app({}, { read: { k: secret, b: JSON.stringify({ password: PASSWORD }) } });
    await a.enter("/import-wallet --chain ethereum --label X --role deposit --private-key @k");
    expect(a.window()).toContain("Do it?");
    expect(a.raw()).not.toContain(secret.slice(0, 20));
    await a.key("escape");
    await a.enter("/api POST /api/vault/unlock --body @b");
    expect(a.window()).toContain("Do it?");
    expect(a.window()).toContain("(hidden)");
  });
  it("a long question keeps the mode in sight, and is read to its end before a yes counts", async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ asset: `0x${String(i).padStart(40, "c")}`, amount: "1" }));
    const a = await app({ ...live, "POST /api/x": { body: {} } }, { size: [80, 24], read: { b: JSON.stringify({ items }) } });
    await a.enter("/api POST /api/x --body @b");
    expect(a.window()).toContain("REAL MONEY: live trading is on.");
    expect(a.window()).toContain("Do it?");
    expect(a.window()).toMatch(/lines 1-\d+ of \d+/);
    await a.key("1");
    expect(a.writes()).toEqual([]);
    for (let i = 0; i < 12 && a.writes().length === 0; i++) await a.key("1");
    expect(a.writes()).toHaveLength(1);
  });
  it("deleting a wallet says its key goes too, and Enter alone is no", async () => {
    const a = await app({ "DELETE /api/wallets/w1": { body: {} } });
    await a.enter("/delete-wallet");
    await a.enter();
    expect(a.window()).toContain("Its private key is deleted too.");
    await a.enter();
    expect(a.writes()).toEqual([]);
    expect(a.text()).toContain("Nothing was changed.");
  });
  it("Esc ends the wait for the panel at once", async () => {
    const start = { deviceCode: "d".repeat(43), userCode: "BCDF-GHJK", expiresAt: "2999-01-01T00:00:00Z", intervalSeconds: 2 };
    const a = await app(
      {
        "GET /api/whoami": { status: 401, body: {} },
        "POST /api/auth/device/start": { body: start },
        "POST /api/auth/device/token": { body: { status: "pending" } },
      },
      { files: {}, env: { DIVERSIFY_URL: URL_ } },
    );
    await a.key("1");
    await a.key("escape");
    expect(a.window()).toContain("Interrupted.");
    const asked = a.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(a.calls).toHaveLength(asked);
  });
  it("a damaged sign-in is said, and signing in again repairs it", async () => {
    const signed: Routes = {
      "GET /api/whoami": (c) => (c.headers.authorization ? { body: who({ kind: "apikey", scope: "read" }) } : { status: 401, body: {} }),
    };
    const a = await app(signed, { files: { "credentials.json": "{broken" }, env: { DIVERSIFY_URL: URL_ } });
    expect(a.text()).toContain("can't be read");
    await a.key("2");
    await a.paste("dvk_key");
    await a.enter();
    expect(JSON.parse(a.files["credentials.json"]!).engines[URL_]).toMatchObject({ kind: "key" });
  });
  it("part of a rule is changed from what it is now, not from the defaults", async () => {
    const a = await app({
      "GET /api/strategies": { body: [{ ...strategy, stockRules: { tradingHours: "any", maxPremiumPct: 0.5 } }] },
      "PATCH /api/strategies/s1": { body: {} },
      "PUT /api/strategies/s1": { body: {} },
    });
    await a.enter("/update-strategy --strategy-id s1");
    await a.type("stock rules");
    await a.key("return");
    expect(a.window()).toContain("now any");
    expect(a.window()).toContain("now 0.5");
  });
  it("an address counts as known only on the wallet's own chain; own wallets do", async () => {
    const other = { ...wallet, id: "w2", label: "Second", address: `0x${"c".repeat(40)}` };
    const book = [{ id: "b", chain: "bsc", address: TO, label: "Elsewhere", createdAt: "" }];
    const a = await app({ "GET /api/wallets": { body: [wallet, other] }, "GET /api/address-book": { body: book } });
    await a.enter("/send --wallet-id w1 --asset native --amount 0.5");
    expect(a.window()).toContain("Second");
    expect(a.window()).not.toContain("Elsewhere");
    await a.key("escape");
    await a.enter(`/send --wallet-id w1 --asset native --amount 0.5 --to ${TO}`);
    expect(a.window().toLowerCase()).toContain("save as");
    await a.key("escape");
    await a.enter(`/send --wallet-id w1 --asset native --amount 0.5 --to ${other.address}`);
    expect(a.window().toLowerCase()).not.toContain("save as");
  });
  it("what goes into a strategy is typed in whole units", async () => {
    const usdc = { ...balance, asset: `0x${"d".repeat(40)}`, symbol: "USDC", decimals: 6, amount: "9000000", usdValue: 9 };
    const a = await app({
      "GET /api/strategies": { body: [strategy] },
      "GET /api/wallets/w1/balances": { body: [usdc] },
      "POST /api/strategies/s1/fund": { body: {} },
    });
    await a.enter("/fund-strategy --strategy-id s1");
    expect(a.window()).toContain("holds 9, $9.00, 0xdddd");
    await a.enter();
    expect(a.window()).toContain("In whole units");
    await a.enter("5");
    await a.enter();
    expect(a.window()).toMatch(/amount +5 \(5000000 base units\)/);
    await a.key("1");
    expect(a.writes()[0]!.body).toMatchObject({ asset: usdc.asset, amount: "5000000" });
  });
  it("an amount is converted once, whatever unit was typed, and the question says what is sent", async () => {
    const usdc = { ...balance, asset: `0x${"d".repeat(40)}`, symbol: "USDC", decimals: 6, amount: "9000000", usdValue: 9 };
    const engine = {
      "GET /api/strategies": { body: [strategy] },
      "GET /api/strategies/s1": { body: strategyFixture({ chain: "ethereum" }) },
      "GET /api/wallets/w1/balances": { body: [usdc] },
      [`GET /api/tokens/ethereum/${usdc.asset}`]: { body: tokenFixture({ address: usdc.asset, symbol: "USDC", decimals: 6 }) },
      "POST /api/strategies/s1/fund": { body: {} },
      "POST /api/runs": { body: {} },
    };
    for (const unit of [" --unit token", " --unit base"]) {
      const a = await app(engine);
      await a.enter(`/fund-strategy --strategy-id s1${unit}`);
      await a.enter();
      await a.enter("5");
      expect(a.window()).toMatch(/amount +5 \(5000000 base units\)/);
      await a.key("1");
      expect(a.writes()[0]!.body).toMatchObject({ amount: "5000000" });
      const b = await app(engine);
      await b.enter(`/prepare-run --strategy-id s1${unit}`);
      await b.enter();
      await b.enter("5");
      if (b.writes().length === 0) await b.enter();
      expect(b.writes()[0]!.body).toMatchObject({ amount: "5000000" });
    }
    // Typed in full, in either unit: the box says what the engine gets.
    const whole = await app(engine);
    await whole.enter(`/fund-strategy --strategy-id s1 --asset ${usdc.asset} --amount 5 --unit token`);
    expect(whole.window()).toMatch(/amount +5 \(5000000 base units\)/);
    const base = await app(engine);
    await base.enter(`/fund-strategy --strategy-id s1 --asset ${usdc.asset} --amount 5`);
    await base.enter();
    expect(base.window()).toMatch(/amount +5 base units/);
  });
  it("an amount belongs to the wallet it was asked for: another wallet asks for it again", async () => {
    const sol = { ...wallet, id: "w2", label: "Sol lane", chain: "solana" };
    const coin = (decimals: number) => [{ ...balance, asset: "native", symbol: decimals === 9 ? "SOL" : "ETH", decimals, amount: `9${"0".repeat(decimals)}` }];
    const a = await app({
      "GET /api/strategies": { body: [strategy] },
      "GET /api/wallets": { body: [wallet, sol] },
      "GET /api/wallets/w1/balances": { body: coin(18) },
      "GET /api/wallets/w2/balances": { body: coin(9) },
      "POST /api/runs": { body: {} },
    });
    await a.enter("/prepare-run --strategy-id s1");
    await a.enter();
    await a.enter("0.01");
    await a.key("2");
    expect(a.window()).toContain("Sol lane");
    await a.key("2");
    expect(a.window()).toContain("holds 9");
    await a.enter();
    await a.enter("0.01");
    if (a.writes().length === 0) await a.enter();
    expect(a.writes()[0]!.body).toMatchObject({ walletId: "w2", asset: "native", amount: "10000000" });
  });
  it("/api takes its two words, and what looks like a secret is shown on the other screen only", async () => {
    const key = `0x${"9".repeat(64)}`;
    const a = await app({ "GET /api/overview": { body: overviewFixture }, "POST /api/wallets/w1/reveal": { body: { privateKey: key } } });
    await a.enter("/api GET /api/overview");
    expect(a.text()).not.toContain("takes only named options");
    await a.enter("/api POST /api/wallets/w1/reveal");
    if (!a.window().includes("Do it?")) await a.enter();
    for (let i = 0; i < 4 && !a.window().includes(key.slice(0, 30)); i++) await a.key("1");
    expect(a.window()).toContain(key.slice(0, 30));
    await a.key("escape");
    expect(a.text()).not.toContain(key.slice(0, 20));
  });
  it("plan mode does not sign out", async () => {
    const a = await app();
    await a.key("tab", { shift: true });
    await a.enter("/logout");
    expect(a.writes()).toEqual([]);
    expect(a.window()).toContain("owner");
  });
  const S1 = "5b1e0000-0000-4000-8000-000000000051";
  const residuals = (free: string) => ({
    "GET /api/wallets/w1/residuals": {
      body: {
        walletId: "w1",
        checkedAt: "",
        assets: [{ asset: TO, symbol: "USDC", decimals: 6, balance: "9000000", claimedByPots: "5000000", inFlight: "0", free, usdValue: 9, strategies: [] }],
      },
    },
  });
  it("parts of a sum are parts of what is free, not of what strategies own", async () => {
    const a = await app(residuals("4000001"));
    await a.enter(`/send Main --asset ${TO}`);
    expect(a.window()).toContain("Free on the wallet: 4.000001 USDC.");
    for (const part of ["1", "2", "3", "4.000001"]) {
      await a.key("right");
      expect(a.window()).toContain(`❯ ${part} `);
    }
    await a.key("escape");
    // All of the coin leaves nothing for the fee.
    const own = residuals("4000000");
    own["GET /api/wallets/w1/residuals"].body.assets[0]!.asset = "native";
    const coin = await app(own);
    await coin.enter("/send Main --asset native");
    expect(coin.window()).toContain("75%");
    expect(coin.window()).not.toMatch(/75%.*all/);
    const none = await app(residuals("-5"));
    await none.enter(`/send Main --asset ${TO}`);
    expect(none.window()).toContain("Free on the wallet: 0 USDC.");
    expect(none.window()).not.toContain("50%");
  });
  it("a strategy is changed by its name, and every line starts at what is set now", async () => {
    const now = {
      id: S1,
      name: "Weekly",
      chain: "ethereum",
      walletId: "w1",
      enabled: true,
      slippageBps: 70,
      feeLevel: "fast",
      schedule: { mode: "threshold", minBatchUsd: 500 },
    };
    const a = await app({
      "GET /api/strategies": { body: [now] },
      [`GET /api/strategies/${S1}`]: { body: now },
      [`PATCH /api/strategies/${S1}`]: { body: now },
    });
    await a.enter("/edit-strategy weekly");
    await a.type("slippage");
    await a.key("return");
    expect(a.window()).toContain("◂ 0.7% ▸  as it is now");
    await a.key("return");
    await a.type("fee level");
    await a.key("return");
    expect(a.window()).toMatch(/○─+○─+●/);
    await a.key("return");
    await a.type("schedule");
    await a.key("return");
    await a.key(/(\d)\. Threshold/i.exec(a.window())![1]!);
    const row = /(\d)\. Min batch usd/.exec(a.window())!;
    await a.key(row[1]!);
    expect(a.window()).toContain("◂ $500 ▸  as it is now");
  });
  it("a schedule on several days is picked by the days' names, and what is missing is said before it is sent", async () => {
    const now = { id: S1, name: "Weekly", chain: "ethereum", walletId: "w1", enabled: true, schedule: { mode: "per_deposit" } };
    const a = await app({ "GET /api/strategies": { body: [now] }, [`GET /api/strategies/${S1}`]: { body: now } });
    const pick = async (label: string) => {
      const row = new RegExp(`(\\d)\\. ${label}`).exec(a.window());
      expect(row, `${label} in\n${a.window()}`).not.toBeNull();
      await a.key(row![1]!);
    };
    await a.enter("/edit-strategy weekly");
    await a.type("schedule");
    await a.key("return");
    await pick("Calendar");
    await pick("week");
    await a.enter("09:00");
    await pick("Done");
    await pick("Continue");
    expect(a.window()).toContain('Not complete yet: weekdays: every "week" needs weekdays');
    await pick("Weekdays");
    await pick("Thursday");
    await pick("Monday");
    expect(a.window()).toMatch(/Thursday +chosen/);
    await pick("Done");
    expect(a.window()).toContain("now Monday; Thursday");
    expect(a.window()).not.toContain("Not complete");
  });
  it("a slip offers the command it meant, without what was typed after it", async () => {
    const a = await app();
    await a.enter(`/unlok ${PASSWORD.slice(0, 6)}zzz`);
    expect(a.window()).toContain("❯ /unlock");
    expect(a.window().split("⎿").at(-1)).not.toContain("zzz");
  });
  it("a token added to weights set by hand gets what is left", async () => {
    const found = (symbol: string, c: string) => ({
      ...tokenFixture({ symbol, name: symbol, address: `0x${c.repeat(40)}` }),
    });
    let n = 0;
    const tokens = [found("AAA", "1"), found("BBB", "2")];
    const { fetchMock } = fakeApi({
      "GET /api/whoami": { body: who() },
      "GET /api/overview": { body: overviewFixture },
      "GET /api/wallets": { body: [wallet] },
      "GET /api/strategies": { body: [] },
    });
    const a = await app(
      {},
      {
        fetch: (async (url: string | URL | Request, init?: RequestInit) =>
          String(url).includes("/api/tokens?")
            ? new Response(JSON.stringify({ items: [tokens[n++]], total: 1 }))
            : (fetchMock as unknown as typeof fetch)(url, init)) as typeof fetch,
      },
    );
    await a.enter("/new-basket --name X --chain ethereum");
    await a.enter("a");
    await a.key("return");
    expect(a.window()).toMatch(/AAA +100%/);
    await a.type("70");
    await a.key("return");
    await a.key("a");
    await a.enter("b");
    await a.key("return");
    expect(a.window()).toMatch(/AAA +70%/);
    expect(a.window()).toMatch(/BBB +30%/);
  });
  it("/clear leaves nothing behind, itself included", async () => {
    const a = await app();
    await a.enter("/status");
    await a.enter("/clear");
    expect(a.window()).not.toContain("/clear");
    expect(a.window()).toContain("Diversify v");
  });
  it("a window made shorter keeps what is below the cursor", async () => {
    const a = await app({}, { size: [80, 24] });
    for (let i = 0; i < 5; i++) await a.enter("/status");
    await a.resize(80, 22);
    expect(a.window()).toContain("TEST · vault open · owner");
    await a.enter("/live");
    expect(a.window()).toContain("Enter to confirm");
    await a.resize(80, 20);
    expect(a.window()).toContain("Enter to confirm");
    expect(a.window()).toContain("╰");
  });
  it("waves once to whoever has signed in, then shows how things stand", async () => {
    const routes: Routes = {
      "GET /api/whoami": (c) => (c.headers.authorization ? { body: who({ kind: "apikey", killSwitch: true }) } : { status: 401, body: {} }),
    };
    const a = await app(routes, { files: {}, env: { DIVERSIFY_URL: URL_, DIVERSIFY_REDUCED_MOTION: "" } });
    await a.key("2");
    await a.paste("dvk_x");
    await a.enter();
    const alarm = "  ! ▄██▄ !";
    expect(a.window()).not.toContain(alarm);
    for (let i = 0; i < 300 && !a.window().includes(alarm); i++) await new Promise((r) => setTimeout(r, 10));
    expect(a.window()).toContain(alarm);
  });
  it("the mascot looks at the menu while it is open, and hides its eyes from a secret", async () => {
    const face = (mood: Mood) => mascot(theme({ DIVERSIFY_REDUCED_MOTION: "1" }), { mood, ms: 0 }).map((l) => l.replace(/\x1b\[[\d;]*m/g, "").trimEnd());
    const wears = (window: string, mood: Mood) => face(mood).every((row) => window.includes(row));
    const a = await app();
    expect([wears(a.window(), "rest"), wears(a.window(), "menu")]).toEqual([true, false]);
    await a.type("/");
    expect([wears(a.window(), "rest"), wears(a.window(), "menu")]).toEqual([false, true]);
    await a.key("backspace");
    expect(wears(a.window(), "rest")).toBe(true);
    const b = await app({ "GET /api/whoami": { status: 401, body: {} } }, { files: {}, env: { DIVERSIFY_URL: URL_ } });
    expect(wears(b.window(), "guest")).toBe(true);
    await b.key("2");
    expect(b.window()).not.toContain("dvk_");
    expect([wears(b.window(), "guest"), wears(b.window(), "shy")]).toEqual([false, true]);
  });
  it("leaving does not wait for the news", async () => {
    const a = await app({ "GET /api/stream": { status: 500 } });
    const from = Date.now();
    await a.enter("/exit");
    expect(a.code()).toBe(0);
    expect(Date.now() - from).toBeLessThan(500);
  });
});

describe("watching in the interactive mode", () => {
  const engine = (routes: Parameters<typeof liveEngine>[0] = {}) =>
    liveEngine({
      "GET /api/whoami": () => ({ body: who() }),
      "GET /api/overview": () => ({ body: overviewFixture }),
      "GET /api/wallets": () => ({ body: [wallet] }),
      ...routes,
    });
  const until = async (a: Awaited<ReturnType<typeof app>>, text: string) => {
    for (let i = 0; i < 400 && !a.window().includes(text); i++) await new Promise((r) => setTimeout(r, 10));
    expect(a.window()).toContain(text);
  };
  it("/watch shows a buy step by step, leaves it in the scrollback, and Esc leaves without stopping anything", async () => {
    const e = engine();
    const a = await app({}, { fetch: e.fetch });
    await a.enter("/watch");
    await until(a, "Nothing is being bought.");
    e.batch("b1", [buy()]);
    await until(a, "getting a quote");
    e.step("x1", { status: "submitted" });
    await until(a, "confirming");
    e.step("x1", bought);
    await until(a, "0.00037 mBTC");
    await until(a, "Nothing is being bought.");
    await a.key("escape");
    expect(a.text()).toContain("0.00037 mBTC");
    expect(a.window()).not.toContain("Esc leaves");
    expect(e.calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
  });
  it("/watch shows what is under way already", async () => {
    const e = engine();
    e.batch("b1", [buy()]);
    const a = await app({}, { fetch: e.fetch });
    await a.enter("/watch");
    await until(a, "getting a quote");
    e.step("x1", bought);
    await until(a, "1 of 1 bought");
  });
  it("a retry is followed from the moment it was sent, and is no feast while another part of its basket failed", async () => {
    const e: ReturnType<typeof liveEngine> = engine({
      "POST /api/executions/x1/retry": () => {
        e.step("x1", { status: "pending", error: null });
        return { body: buy() };
      },
    });
    const failed = { status: "failed", error: "No route" };
    e.batch("b1", [buy(failed), buy({ id: "x2", ...failed })]);
    const a = await app({}, { fetch: e.fetch, env: { DIVERSIFY_REDUCED_MOTION: "" } });
    await until(a, "? for shortcuts");
    await a.enter("/manage-execution --execution-id x1 --action retry --yes");
    await until(a, "getting a quote");
    e.step("x1", bought);
    await until(a, "1 of 2 bought");
    await until(a, "Partly done");
    expect(a.text()).not.toContain("Nothing was started");
  });
  it("a command that starts a buy opens the screen by itself, and the prompt comes back when it is over", async () => {
    const e: ReturnType<typeof liveEngine> = engine({
      [`POST /api/strategies/${STRATEGY}/run-now`]: () => {
        e.batch("b1", [buy()]);
        return { body: { executions: 1 } };
      },
    });
    const a = await app({}, { fetch: e.fetch });
    await a.enter(`/run-strategy-now --strategy-id ${STRATEGY} --yes`);
    await until(a, "getting a quote");
    e.step("x1", { status: "failed", error: "No route" });
    await until(a, "0 of 1 bought");
    await until(a, "? for shortcuts");
    expect(a.text()).toContain("No route");
  });
  it("the end of several buys is told as all of them went, and what is typed meanwhile is kept", async () => {
    const e: ReturnType<typeof liveEngine> = engine({
      [`POST /api/strategies/${STRATEGY}/run-now`]: () => {
        e.batch("b1", [buy()]);
        e.batch("b2", [buy({ id: "x2", batchId: "b2" })]);
        return { body: { executions: 2 } };
      },
    });
    const a = await app({}, { fetch: e.fetch, size: [90, 50], env: { DIVERSIFY_REDUCED_MOTION: "" } });
    await until(a, "? for shortcuts");
    await a.enter(`/run-strategy-now --strategy-id ${STRATEGY} --yes`);
    await until(a, "getting a quote");
    e.step("x1", { status: "failed", error: "No route" });
    await until(a, "0 of 1 bought");
    e.step("x2", bought);
    await until(a, "Partly done");
    await Promise.all([..."/buys"].map((c) => a.key(c)));
    await until(a, "❯ /buys");
  });
  it("says beside the prompt that something is under way", async () => {
    const e = engine();
    const a = await app({}, { fetch: e.fetch });
    e.batch("b1", [buy()]);
    await until(a, "1 under way: /watch");
    e.step("x1", bought);
    for (let i = 0; i < 100 && a.window().includes("under way"); i++) await new Promise((r) => setTimeout(r, 10));
    expect(a.window()).not.toContain("under way");
  });
  it("diversify watch opens it at once and goes back to the shell", async () => {
    const a = await app({}, { fetch: engine().fetch, open: { watch: "weekly mix" } });
    await until(a, "Nothing is being bought.");
    await a.key("escape");
    await a.settled();
    expect(a.code()).toBe(0);
  });
  it("what is wrong with its words is said before it leaves", async () => {
    const a = await app({}, { fetch: engine().fetch, open: { watch: "nobody" } });
    for (let i = 0; i < 100 && a.code() === undefined; i++) await new Promise((r) => setTimeout(r, 10));
    expect(a.code()).toBe(2);
    expect(a.text()).toContain("No strategy, batch or transaction like that.");
  });
  it("Esc leaves while the engine has not answered yet", async () => {
    const e = engine();
    const a = await app({}, { fetch: e.fetch });
    await until(a, "? for shortcuts");
    const open = e.hold();
    await a.enter("/watch");
    await until(a, "Looking at what goes on");
    await a.key("escape");
    await until(a, "? for shortcuts");
    open();
  });
  it("nothing moves while a command is awaited", async () => {
    const a = await app({}, { env: { DIVERSIFY_REDUCED_MOTION: "", TERM: "xterm-256color" }, fetch: engine().fetch });
    await until(a, "? for shortcuts");
    await a.settled();
    // The mascot looks up from what it read, once; then for longer than it goes without a blink where something is under way.
    await new Promise((r) => setTimeout(r, 250));
    const before = a.raw().length;
    await new Promise((r) => setTimeout(r, 2_200));
    expect(a.raw().length).toBe(before);
  });
});

describe("answers and questions people can read", () => {
  it("wallets are a table that fits the window", async () => {
    const a = await app({}, { size: [70, 30] });
    await a.enter("/list-wallets");
    expect(a.window()).toMatch(/Wallet +Network +Address/);
    expect(a.window()).toMatch(/Main +ethereum +0xaaaa/);
  });
  it("an address is never cut, however narrow the window", async () => {
    const address = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV7";
    const a = await app({ "GET /api/wallets": { body: [{ ...wallet, chain: "solana", address }] } }, { size: [60, 30] });
    await a.enter("/list-wallets");
    expect(a.window()).toContain(address);
  });
  it("approving by an id shows what is approved, or approves nothing", async () => {
    const request = {
      id: "tr1",
      fromWalletId: "w1",
      toWalletId: "w2",
      toAddress: TO,
      chain: "ethereum",
      assets: [{ asset: "native", amount: "500000000000000000" }],
      note: null,
      status: "pending",
      requestedBy: "agent",
      createdAt: "2026-12-24T00:00:00Z",
      expiresAt: "2999-01-01T00:00:00Z",
      decidedAt: null,
      groupId: null,
    };
    const routes = { "GET /api/transfer-requests": { body: [request] }, "POST /api/transfer-requests/tr1/approve": { body: {} } };
    const a = await app(routes);
    await a.enter("/approve-transfer --id tr1");
    expect(a.window()).toContain(TO);
    expect(a.window()).toContain("500000000000000000");
    await a.key("escape");
    await a.enter("/approve-transfer --id other");
    expect(a.window()).toContain("There is no such request waiting");
    expect(a.writes()).toEqual([]);
  });
  it("what a request holds beside what was typed is in the question", async () => {
    const a = await app({ "GET /api/wallets/w1/balances": { body: [balance] } });
    await a.enter(`/trade --wallet-id w1 --asset-in native --asset-out ${TO} --amount 1`);
    expect(a.window()).toMatch(/slippage/i);
    await a.key("escape");
    expect(a.writes()).toEqual([]);
  });
  it("a command that is done says so even when its answer can't be shown as asked", async () => {
    const a = await app({ "POST /api/settings/kill-switch": { body: { killSwitch: false } }, "GET /api/overview": { body: overviewFixture } });
    await a.enter("/resume --yes --pick nothing.like.it");
    expect(a.window()).toContain("not to be repeated");
  });
  it("a wallet typed by its id is named, and the request itself waits behind d", async () => {
    const a = await app({ "GET /api/address-book": { body: [] }, "POST /api/withdraw": { body: {} } });
    await a.enter(`/send --wallet-id w1 --asset native --amount 0.5 --to ${TO} --new-address --save-as Cold`);
    expect(a.window()).toContain("Main");
    expect(a.window()).not.toContain("POST /api/withdraw");
    await a.key("d");
    expect(a.window()).toContain("POST /api/withdraw");
    await a.key("escape");
    expect(a.writes()).toEqual([]);
  });
});

describe("lists to pick from", () => {
  const pick = async (name: string, field: string, routes: Routes, args: Record<string, unknown> = {}) => {
    const { fetchMock } = fakeApi(routes);
    const api = createClient({ baseUrl: URL_, apiKey: "k" } as never, fetchMock as unknown as typeof fetch);
    return sourceOf(allCommands().find((c) => c.name === name)!, field)!(api, args);
  };
  it("each says what tells one thing from another", async () => {
    expect(
      await pick("delete_passkey", "id", { "GET /api/vault/passkeys": { body: [{ id: "p1", name: null, label: "Laptop", createdAt: "2026-12-01" }] } }),
    ).toEqual([{ value: "p1", label: "Laptop", note: "2026-12-01" }]);
    const book = { "GET /api/address-book": { body: [{ id: "a1", chain: "ethereum", address: TO, label: "Cold", createdAt: "" }] } };
    for (const name of ["delete_address", "set_address_icon"]) expect(await pick(name, "id", book)).toEqual([{ value: "a1", label: "Cold", note: TO }]);
    expect(await pick("revoke_api_key", "id", { "GET /api/api-keys": { body: [{ id: "k1", name: "Bot", scope: "read" }] } })).toEqual([
      { value: "k1", label: "Bot", note: "read" },
    ]);
    const sessions = [
      { id: "s1", userAgent: null, current: true, lastSeenAt: "2026-12-24T05:00:00Z" },
      { id: "s2", userAgent: "Firefox", current: false, lastSeenAt: "2026-12-23T05:00:00Z" },
    ];
    expect((await pick("end_session", "id", { "GET /api/auth/sessions": { body: sessions } })).map((c) => [c.label, c.note])).toEqual([
      ["unknown browser", "this one, seen 2026-12-24T05:00"],
      ["Firefox", "seen 2026-12-23T05:00"],
    ]);
    const services = [
      { id: "jupiter", label: "Jupiter", source: "none" },
      { id: "relay", label: "Relay", source: "panel" },
    ];
    expect((await pick("test_provider", "id", { "GET /api/providers": { body: { items: services } } })).map((c) => c.note)).toEqual([
      "not set",
      "set in panel",
    ]);
  });
  it("buys and runs, which have no name, by what they are", async () => {
    const buys = [
      { id: "e1", kind: "auto_buy", status: "failed", createdAt: "2026-12-24T05:00:00Z", usdValue: 12.5 },
      { id: "e2", kind: "withdraw", status: "confirmed", createdAt: "2026-12-24T05:00:00Z", usdValue: null },
    ];
    expect((await pick("get_activity_trace", "id", { "GET /api/executions": { body: { items: buys } } })).map((c) => `${c.label}|${c.note}`)).toEqual([
      "auto buy, failed|2026-12-24T05:00 $12.50",
      "withdraw, confirmed|2026-12-24T05:00",
    ]);
    const [run] = await pick("execute_run", "runId", { "GET /api/runs": { body: [{ id: "r1", state: "planned", planHash: "h1" }] } });
    expect(run).toMatchObject({ value: "r1", also: { planHash: "h1" } });
    expect(run!.detail).toContain("planned");
  });
  it("where a send may go: the address book and own wallets of the same network, not the wallet itself", async () => {
    const other = { ...wallet, id: "w2", label: "Second", address: `0x${"d".repeat(40)}` };
    const routes = {
      "GET /api/wallets": { body: [wallet, other, { ...wallet, id: "w3", chain: "bsc", label: "Elsewhere" }] },
      "GET /api/address-book": {
        body: [
          { id: "a1", chain: "ethereum", address: TO, label: "Cold", createdAt: "" },
          { id: "a2", chain: "bsc", address: TO, label: "Not here", createdAt: "" },
        ],
      },
    };
    expect((await pick("withdraw", "to", routes, { walletId: "w1" })).map((c) => c.label)).toEqual(["Cold", "Second"]);
  });
  it("what a wallet holds: empty ones left out, an address beside each token", async () => {
    const held = [balance, { ...balance, asset: TO, symbol: "ODD", decimals: 0, amount: "77", usdValue: null }, { ...balance, asset: "x", amount: "0" }];
    const found = await pick(
      "fund_strategy",
      "asset",
      { "GET /api/wallets/w1/balances": { body: held }, "GET /api/strategies": { body: [{ id: "s1", name: "A", enabled: true, walletId: "w1" }] } },
      { strategyId: "s1" },
    );
    expect(found.map((c) => c.note)).toEqual(["holds 2, $6000.00", `holds 77, ${TO}`]);
    expect(await pick("fund_strategy", "asset", { "GET /api/strategies": { body: [] } }, { strategyId: "gone" })).toEqual([]);
  });
});
