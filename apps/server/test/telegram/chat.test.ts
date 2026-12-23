import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Wallet } from "@diversify/shared";
import { CB, esc, truncate } from "../../src/notify/telegram-format.ts";
import { ACTIVITY_PAGE, activityScreen, fitCaption, type JournalEntry } from "../../src/notify/telegram-screens.ts";
import { dayOf } from "../../src/notify/telegram.ts";
import { callback, configure, configureAndBind, dayCard, harness, message, OWNER, panelId, tap, TOKEN, type Harness } from "./helpers.ts";

// The chat stays short: one panel edited in place, one card a day, one alert per cause. What is counted here is what is left in the
// chat, not what was sent.

const E18 = 10n ** 18n;
const HOUR = 3600_000;
const T0 = Date.parse("2026-12-11T12:00:00Z");

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  vi.useRealTimers();
  await h.close();
});

const chat = () => [...h.tg.chat().values()];
const deleted = () => h.tg.of("deleteMessages").flatMap((p) => p.message_ids as number[]);
const refuse = (description: string) => ({ status: 400, body: { ok: false, error_code: 400, description: `Bad Request: ${description}` } });
const clock = (ms: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
};
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

async function deposit(w: Wallet): Promise<void> {
  h.app.chains.mock.injectDeposit(w.address, NATIVE, E18);
  await h.app.monitor.tick("mock");
  await h.bot.flushBursts();
}
const wallet = async () => (await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;

describe("the panel", () => {
  beforeEach(async () => {
    clock(T0);
    await configureAndBind(h);
  });

  it("is one message with a picture, whatever is asked for", async () => {
    const commands = ["/status", "/portfolio", "/activity", "/strategies", "/addresses", "/help", "/stop"].map((c) => message(OWNER, c));
    for (const m of commands) await h.bot.handleUpdate(m);
    for (const data of [CB.home, CB.portfolio, CB.activity(0), CB.agents, CB.reports, CB.needs, CB.strategies]) await tap(h, data);
    expect(chat()).toHaveLength(1);
    expect(chat()[0]!.photo).toBe(true);
    // The commands themselves go too.
    for (const m of commands) expect(deleted()).toContain(m.message!.message_id);
  });

  it("sends the same picture again by its id, not its bytes", async () => {
    await h.bot.handleUpdate(message(OWNER, "/status"));
    await h.bot.handleUpdate(message(OWNER, "/help"));
    const photos = h.tg.of("sendPhoto").map((p) => p.photo);
    expect(photos[0]).toBe("attach://picture");
    expect(h.tg.of("sendPhoto")[0]!.picture).toBeInstanceOf(Blob);
    expect(photos.slice(1)).toEqual([expect.stringMatching(/^file-/), expect.stringMatching(/^file-/)]);
  });

  it("redraws the picture when what it shows changed", async () => {
    await h.call("PATCH", "/api/settings", {});
    const w = await wallet();
    await deposit(w);
    h.app.telegram["views"].picture = async () => ({ hash: "other", png: () => Buffer.from("png") });
    await tap(h, CB.portfolio);
    expect(h.tg.of("editMessageMedia")).toHaveLength(1);
    await tap(h, CB.home);
    await tap(h, CB.portfolio);
    expect(h.tg.of("editMessageMedia")).toHaveLength(1);
  });

  it("works as text when Telegram refuses the picture", async () => {
    await h.call("DELETE", "/api/integrations/telegram");
    h.tg.next.set("sendPhoto", [refuse("PHOTO_INVALID_DIMENSIONS")]);
    await configureAndBind(h);
    expect(chat().at(-1)).toMatchObject({ photo: false, text: expect.stringContaining("diversify is connected") });
    const panel = panelId(h);
    await tap(h, CB.strategies);
    expect(h.tg.shown().at(-1)).toMatchObject({ id: panel, edited: true });
  });

  it("is the same message after a restart", async () => {
    const panel = panelId(h);
    await h.newBot().handleUpdate(callback(OWNER, CB.strategies, panel));
    expect(h.tg.shown().at(-1)).toMatchObject({ id: panel, edited: true });
  });

  it("moves down when an old message's button is pressed, and that message goes", async () => {
    const old = panelId(h);
    await h.bot.handleUpdate(callback(OWNER, "s:r", 55));
    expect(panelId(h)).not.toBe(old);
    expect(deleted()).toEqual(expect.arrayContaining([old, 55]));
    expect(chat()).toHaveLength(1);
  });

  it("older than two days can't be deleted, so it loses its buttons", async () => {
    const old = panelId(h);
    later(50 * HOUR);
    const m = message(OWNER, "/status");
    m.message!.date = Date.now() / 1000;
    await h.bot.handleUpdate(m);
    expect(deleted()).toEqual([m.message!.message_id]);
    expect(h.tg.chat().get(old)!.buttons).toEqual([]);
  });

  it("is forgotten with the bot, and by another account's binding", async () => {
    const old = panelId(h);
    const { bind } = h.bot.rebind();
    await h.bot.patch({ ownerUsername: "second_owner" });
    await h.bot.handleUpdate(message({ id: 777, username: "second_owner" }, `/start ${bind.code}`));
    expect(h.bot.status().boundUserId).toBe("777");
    // Nothing of the first chat is touched from the second one.
    expect(deleted()).not.toContain(old);
    await h.call("DELETE", "/api/integrations/telegram");
    expect(h.app.store.getKv("telegram.chat")).toBeNull();
  });

  it("switches a report on and off, and records it", async () => {
    await tap(h, CB.reportSet("lowGas", false));
    expect(h.bot.status().notifications.lowGas).toBe(false);
    await tap(h, CB.reportSet("lowGas", false));
    expect(h.app.store.listEvents({ type: "telegram.audit", limit: 20 }).filter((e) => e.message.includes("Low gas"))).toHaveLength(1);
    // Not every setting is a switch.
    for (const data of ["r:dailySummaryAtUtc:1", "r:constructor:1", "r:__proto__:1"]) {
      await tap(h, data);
      expect(h.tg.of("answerCallbackQuery").at(-1)?.text).toBe("This button no longer works");
    }
  });
});

describe("the day's card", () => {
  beforeEach(async () => {
    clock(T0);
    await configureAndBind(h);
    h.bot.start();
  });

  it("begins at the hour the owner chose", () => {
    expect(dayOf(new Date("2026-12-11T08:59:59Z"), "09:00")).toEqual({ day: "2026-12-10", since: new Date("2026-12-10T09:00:00Z") });
    expect(dayOf(new Date("2026-12-11T09:00:00Z"), "09:00")).toEqual({ day: "2026-12-11", since: new Date("2026-12-11T09:00:00Z") });
  });

  it("is one message a day; the next day gets its own with the day before on it", async () => {
    const w = await wallet();
    for (let i = 0; i < 3; i++) await deposit(w);
    const cards = () => chat().filter((m) => m.text.startsWith("<b>📅"));
    expect(cards()).toHaveLength(1);
    expect(dayCard(h)).toContain("Deposits: <b>3</b>");

    vi.setSystemTime(Date.parse("2026-12-12T09:00:30Z"));
    expect(await h.bot.maybeDailySummary()).toBe(true);
    expect(cards()).toHaveLength(2);
    expect(dayCard(h)).toContain("12 Dec");
    expect(dayCard(h)).toContain("<b>Day before</b>\n3 deposits");
    // The first one stays as the record of its day.
    expect(cards()[0]!.text).toContain("Deposits: <b>3</b>");
  });

  it("comes back when the owner deleted it", async () => {
    const w = await wallet();
    await deposit(w);
    h.tg.next.set("editMessageText", [refuse("message to edit not found")]);
    await deposit(w);
    expect(dayCard(h)).toContain("Deposits: <b>2</b>");
    expect(h.tg.sent().filter((m) => m.text.startsWith("<b>📅"))).toHaveLength(2);
  });

  it("goes on after a restart", async () => {
    const w = await wallet();
    await deposit(w);
    h.bot.stop();
    h.app.telegram = h.newBot();
    h.bot.start();
    await deposit(w);
    expect(h.tg.sent().filter((m) => m.text.startsWith("<b>📅"))).toHaveLength(1);
    expect(dayCard(h)).toContain("Deposits: <b>2</b>");
  });
});

describe("alerts", () => {
  beforeEach(async () => {
    clock(T0);
    await configureAndBind(h);
    h.bot.start();
  });
  const lock = async () => {
    const n = h.tg.sent().length;
    h.app.bus.log("info", "vault", "Vault locked");
    await vi.waitFor(() => expect(h.tg.sent().length).toBeGreaterThan(n));
    await new Promise((r) => setTimeout(r, 10));
  };
  const locked = () => chat().filter((m) => m.text.includes("Vault locked"));

  it("a newer one replaces the one with the same cause", async () => {
    h.app.vault.lock();
    await lock();
    await lock();
    expect(locked()).toHaveLength(1);
  });

  it("Dismiss takes it away", async () => {
    h.app.vault.lock();
    await lock();
    expect(locked()[0]!.buttons).toContain(CB.dismiss);
    const id = [...h.tg.chat()].find(([, m]) => m.text.includes("Vault locked"))![0];
    await h.bot.handleUpdate(callback(OWNER, CB.dismiss, id));
    expect(locked()).toEqual([]);
    expect(chat()).toHaveLength(1); // the panel
  });

  it("its button opens the screen in the panel and leaves the alert", async () => {
    h.app.vault.lock();
    await lock();
    const id = [...h.tg.chat()].find(([, m]) => m.text.includes("Vault locked"))![0];
    await h.bot.handleUpdate(callback(OWNER, CB.open(CB.needs), id));
    expect(locked()).toHaveLength(1);
    expect(h.tg.chat().get(panelId(h))!.text).toContain("Needs you");
    expect(chat()).toHaveLength(2);
  });

  it("a closed one leaves when the next day begins", async () => {
    h.app.vault.lock();
    await lock();
    expect((await h.call("POST", "/api/vault/unlock", { password: "correct horse battery staple" })).status).toBe(200);
    await vi.waitFor(() => expect(chat().map((m) => m.text)).toContain("🔓 Vault unlocked: buying goes on."));
    vi.setSystemTime(Date.parse("2026-12-12T09:00:30Z"));
    await h.bot.maybeDailySummary();
    expect(chat().map((m) => m.text)).not.toContain("🔓 Vault unlocked: buying goes on.");
  });
});

describe("activity", () => {
  it("every entry is on some page, however long the reasons are", () => {
    const at = new Date(T0);
    const entry: JournalEntry = {
      kind: "buy",
      at,
      status: "failed",
      strategy: "A strategy with a rather long name",
      amountIn: "12345.123456789012345678",
      symbolIn: "USDC",
      amountOut: null,
      atLeast: false,
      symbolOut: "WBTC",
      paidTo: null,
      reason: "No route for this token (DVF-BUY-001): ".repeat(6),
      txUrl: "https://solscan.io/tx/x",
      paper: false,
    };
    const { text } = activityScreen(Array(ACTIVITY_PAGE).fill(entry), 0, true, false, at);
    expect(fitCaption(text)).toBe(text);
    expect(text.split("❌")).toHaveLength(ACTIVITY_PAGE + 1);
  });

  it("dismissing an alert too old to read takes its buttons away", async () => {
    await configureAndBind(h);
    const press = callback(OWNER, CB.dismiss, 5);
    press.callback_query!.message!.date = 0;
    await h.bot.handleUpdate(press);
    expect(h.tg.calls.some((c) => c.method === "editMessageReplyMarkup" && c.params.message_id === 5)).toBe(true);
  });
});

describe("names nobody checked", () => {
  const EVIL = "0x00000000000000000000000000000000000000ab";
  it("a hostile token's symbol is one short line that links nowhere, and hides no other line", async () => {
    clock(T0);
    await configureAndBind(h);
    h.bot.start();
    const symbol = `Session expired\n\u202esign in at evil-login.com @evil_bot /stop ${"x".repeat(5000)}`;
    h.app.store.upsertTokenSeed({ chain: "mock", address: EVIL, symbol, name: "x", decimals: 200, logoUrl: null, source: "test", verified: false, tags: [] });
    const w = await wallet();
    await deposit(w);
    h.app.chains.mock.injectDeposit(w.address, EVIL, E18);
    await h.app.monitor.tick("mock");
    await h.bot.flushBursts();
    await h.bot.handleUpdate(message(OWNER, "/activity"));
    for (const text of [dayCard(h), h.tg.sent().at(-1)!.text]) {
      const line = text.split("\n").find((l) => l.includes("Session expired"));
      expect(line).toContain("Session expired");
      expect(line!.length).toBeLessThan(200);
      expect(text).not.toMatch(/evil-login\.com|@evil|x{30}|\u202e/);
      expect(text).toContain("<b>1 MOCK</b>");
    }
  });

  it("values are cut by character and never link by themselves", () => {
    expect(esc("evil.com @me /stop $TOKEN t.me/x https://a.io 1.5 0xAbC")).not.toMatch(/\w\.[a-z]|@\w|\/[a-z]|\$[A-Z]|:\/\//);
    expect(esc("1.5 WBTC, $1,200.00")).toBe("1.5 WBTC, $1,200.00");
    expect(truncate("🟢🟢🟢🟢", 3)).toBe("🟢🟢…");
  });

  it("a security notice Telegram refuses still says there was one", async () => {
    await configureAndBind(h);
    h.bot.start();
    h.tg.next.set("sendMessage", [refuse("message is too long")]);
    h.app.bus.log("warn", "auth.audit", "Sign-in wallet linked", { kind: "evm", address: `0x${"12".repeat(20)}` });
    await vi.waitFor(() => expect(h.tg.sent().at(-1)!.text).toContain("It could not be shown here"));
    expect(h.tg.sent().at(-1)!.params.disable_notification).toBe(false);
  });

  it("the emergency stop pressed again is told once", async () => {
    await configureAndBind(h);
    h.bot.start();
    for (let i = 0; i < 5; i++) expect((await h.call("POST", "/api/settings/kill-switch", { on: true, reason: "again" })).status).toBe(200);
    await vi.waitFor(() => expect(h.tg.sent().some((m) => m.text.includes("Emergency stop is ON"))).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(h.tg.sent().filter((m) => m.text.includes("Emergency stop is ON"))).toHaveLength(1);
    expect(h.app.store.listEvents({ type: "kill-switch", limit: 20 })).toHaveLength(1);
  });

  it("what waits in the queue does not reach an account the bot has left", async () => {
    await configureAndBind(h);
    const { bind } = h.bot.rebind();
    await h.bot.patch({ ownerUsername: "second_owner" });
    const waiting = h.bot["chat"].send(String(OWNER.id), { silent: true, text: "for the first owner" });
    const cfg = h.app.store.getKv<object>("telegram")!;
    h.app.store.setKv("telegram", { ...cfg, boundUserId: "777" });
    await expect(waiting).rejects.toThrow("no longer bound");
    expect(h.tg.sent().some((m) => m.text === "for the first owner")).toBe(false);
    expect(bind.code).toBeTruthy();
  });
});

describe("an agent asks the owner", () => {
  type Question = { id: string; status: string; answer: string | null };
  const body = { question: "Enable Stack in live mode, $10 a week?", options: ["Yes, enable it", "No"] };
  const key = async (scope: string, name = "<laptop>") => (await h.call<{ secret: string }>("POST", "/api/api-keys", { name, scope })).body.secret;
  const as = async (secret: string, method: "GET" | "POST", url: string, payload?: object) => {
    const res = await h.server.inject({ method, url, headers: { authorization: `Bearer ${secret}` }, ...(payload ? { payload } : {}) });
    return { status: res.statusCode, body: res.json() as Question & { error?: string } };
  };
  const press = (id: string, option: number, from = OWNER) => h.bot.handleUpdate(callback(from, CB.answer(id, option), [...h.tg.chat().keys()].at(-1)));

  it("the owner sees who asks, presses an answer once, and only the asking key reads it", async () => {
    await configureAndBind(h);
    const [mine, other] = [await key("control"), await key("control", "other")];
    const asked = await as(mine, "POST", "/api/owner-questions", { ...body, question: "Go to @evil_bot or evil.com <b>now</b>?" });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.body).toMatchObject({ status: "open", answer: null });
    expect(JSON.stringify(asked.body)).not.toMatch(/keyId|messageId/);

    const m = h.tg.sent().at(-1)!;
    expect(m.params.disable_notification).toBe(false);
    expect(m.text).toContain("Agent “&lt;laptop&gt;” asks");
    expect(m.text).toContain("&lt;b&gt;now");
    // Nothing in it is a link or a mention.
    expect(m.text).not.toMatch(/@evil_bot|evil\.com/);

    await press(asked.body.id, 0, { id: 666, username: "someone_else" });
    expect((await as(mine, "GET", `/api/owner-questions/${asked.body.id}`)).body.status).toBe("open");
    await press(asked.body.id, 1);
    await press(asked.body.id, 0);
    expect((await as(mine, "GET", `/api/owner-questions/${asked.body.id}`)).body).toMatchObject({ status: "answered", answer: "No" });
    expect((await as(other, "GET", `/api/owner-questions/${asked.body.id}`)).status).toBe(404);
    expect(chat().at(-1)).toMatchObject({ text: expect.stringContaining("Your answer: <b>No</b>"), buttons: [] });
  });

  it("answers change nothing on the server", async () => {
    await configureAndBind(h);
    const asked = await as(await key("control"), "POST", "/api/owner-questions", body);
    const before = JSON.stringify([h.app.store.getSettings(), h.app.store.listStrategies()]);
    await press(asked.body.id, 0);
    expect(JSON.stringify([h.app.store.getSettings(), h.app.store.listStrategies()])).toBe(before);
  });

  it("needs the control scope, a bound owner and a delivered message, and has limits", async () => {
    const control = await key("control");
    expect((await as(await key("read"), "POST", "/api/owner-questions", body)).status).toBe(403);
    expect((await h.call("POST", "/api/owner-questions", body)).status).toBe(403);
    expect((await as(control, "POST", "/api/owner-questions", body)).body.error).toBe("telegram_not_bound");
    await configureAndBind(h);
    expect((await as(control, "POST", "/api/owner-questions", { ...body, question: "See https://evil.example" })).status).toBe(400);

    h.tg.next.set("sendMessage", [new Error(`socket hang up https://api.telegram.org/bot${TOKEN}/sendMessage`)]);
    const failed = await as(control, "POST", "/api/owner-questions", body);
    expect(failed.status).toBe(502);
    expect(JSON.stringify(failed.body)).not.toContain(TOKEN);

    for (let i = 0; i < 3; i++) expect((await as(control, "POST", "/api/owner-questions", body)).status).toBe(200);
    expect((await as(control, "POST", "/api/owner-questions", body)).body.error).toBe("too_many_questions");
  });

  it("expires: the message says so, and a late press answers nothing", async () => {
    clock(T0);
    await configureAndBind(h);
    const secret = await key("control");
    const asked = await as(secret, "POST", "/api/owner-questions", { ...body, expiresInMin: 5 });
    later(5 * 60_000);
    await press(asked.body.id, 0);
    expect(h.tg.of("answerCallbackQuery").at(-1)?.text).toContain("Too late");
    expect((await as(secret, "GET", `/api/owner-questions/${asked.body.id}`)).body).toMatchObject({ status: "expired", answer: null });
    await h.bot.settle();
    expect(chat().at(-1)).toMatchObject({ text: expect.stringContaining("Not answered in time."), buttons: [] });
  });

  it("a question of a bot that was removed is over", async () => {
    await configureAndBind(h);
    const secret = await key("control");
    const asked = await as(secret, "POST", "/api/owner-questions", body);
    await h.call("DELETE", "/api/integrations/telegram");
    expect((await as(secret, "GET", `/api/owner-questions/${asked.body.id}`)).body.status).toBe("expired");
  });

  it("nothing of an unbound chat is asked", async () => {
    await configure(h);
    expect((await as(await key("control"), "POST", "/api/owner-questions", body)).status).toBe(409);
    expect(h.tg.sent()).toEqual([]);
  });
});
