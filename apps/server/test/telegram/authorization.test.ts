import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEvent, Strategy, Wallet } from "@diversify/shared";
import { analytics } from "../../src/api/routes-strategies.ts";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { CB } from "../../src/notify/telegram-format.ts";
import { TELEGRAM_KV, TelegramBot, type TgUpdate } from "../../src/notify/telegram.ts";
import { callback, configure, configureAndBind, harness, message, OWNER, STRANGER, tap, type Harness } from "./helpers.ts";

// The bot is a second control surface next to the panel. Only the bound account may use it, every write waits for a
// fresh confirmation button, a button does its job once, and it reaches no further than a "control" API key.

const T0 = Date.parse("2026-12-11T12:00:00Z");
/** The issue time a confirmation button carries: unix seconds in base 36. */
const stamp = (ms: number) => Math.floor(ms / 1000).toString(36);

type Button = { text: string; callback_data: string };

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await h.close();
});

function buttons(params: Record<string, unknown> | undefined): Button[] {
  return ((params?.reply_markup as { inline_keyboard: Button[][] } | undefined)?.inline_keyboard ?? []).flat();
}
const lastSent = () => h.tg.sent().at(-1)!;
const lastShown = () => h.tg.shown().at(-1)?.text ?? "";
/** Buttons that change something at once, without asking. */
const confirms = (params: Record<string, unknown> | undefined) => buttons(params).filter((b) => /^(ks:[01]|st:y):/.test(b.callback_data));
const lastAck = () => h.tg.of("answerCallbackQuery").at(-1)?.text;
const events = (type: string) => h.app.store.listEvents({ type, limit: 100 });
/** Telegram calls other than the ones setup makes on its own. */
const replies = () => h.tg.calls.filter((c) => c.method !== "getMe" && c.method !== "deleteWebhook");

/** Everything a stray update could change: mode, kill switch, strategies, wallets, executions, the binding. */
function snapshot(): string {
  const { store } = h.app;
  return JSON.stringify({
    settings: store.getSettings(),
    strategies: store.listStrategies().map((s) => [s.id, s.enabled]),
    wallets: store.listWallets().map((w) => [w.id, w.enabled]),
    executions: store.listExecutions({ limit: 100, offset: 0 }).total,
    telegram: store.getKv(TELEGRAM_KV),
  });
}

async function strategy(name = "Stack"): Promise<Strategy> {
  const w = await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
  expect(w.status, w.raw).toBe(200);
  const basket = await h.call<{ id: string }>("POST", "/api/baskets", {
    name: "Majors",
    chain: "mock",
    items: [{ token: MOCK_TOKENS[1]!.address, weightBps: 10_000 }],
  });
  expect(basket.status, basket.raw).toBe(200);
  const res = await h.call<Strategy>("POST", "/api/strategies", {
    name,
    enabled: true,
    walletId: w.body.id,
    percentBps: 5000,
    allocation: { mode: "basket", basketId: basket.body.id },
  });
  expect(res.status, res.raw).toBe(200);
  return res.body;
}

/** The "Turn on/off" button the bot offers for a strategy, through /strategies and its screen. */
async function toggleButton(s: Strategy): Promise<Button> {
  await h.bot.handleUpdate(message(OWNER, "/strategies"));
  for (const data of [CB.strategy(s.id), CB.toggleAsk(s.id)]) {
    expect(buttons(h.tg.shown().at(-1)?.params).map((b) => b.callback_data)).toContain(data);
    await tap(h, data);
  }
  const [yes] = confirms(h.tg.shown().at(-1)?.params);
  if (!yes) throw new Error("No confirmation offered");
  return yes;
}

async function stopButton(): Promise<Button> {
  await h.bot.handleUpdate(message(OWNER, "/stop"));
  const [yes] = buttons(lastSent().params);
  expect(yes!.callback_data).toMatch(/^ks:1:/);
  return yes!;
}

describe("only the bound account is answered", () => {
  let code: string;
  beforeEach(async () => {
    code = await configure(h);
  });

  it("before anyone is bound, commands and buttons from the owner's account do nothing", async () => {
    await h.bot.handleUpdate(message(OWNER, "/stop"));
    await h.bot.handleUpdate(message(OWNER, "/status"));
    await h.bot.handleUpdate(callback(OWNER, `ks:1:${stamp(Date.now())}`));
    await h.bot.handleUpdate(callback(OWNER, CB.refresh));
    expect(replies()).toEqual([]);
    expect(h.app.store.getSettings().killSwitch).toBe(false);
  });

  it("after binding, a stranger's commands and buttons are dropped without a reply, whatever they carry", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    const s = await strategy();
    await h.call("POST", "/api/settings/kill-switch", { on: true });
    const before = { calls: h.tg.calls.length, state: snapshot() };

    const now = stamp(Date.now());
    // The owner's username on another account is still a stranger: the binding is by numeric id.
    for (const who of [STRANGER, { id: 9999, username: "owner_name" }]) {
      for (const text of ["/status", "/strategies", "/addresses", "/help", "/stop", "/resume", `/start ${code}`, "hello"]) {
        await h.bot.handleUpdate(message(who, text));
      }
      for (const data of [`ks:0:${now}`, `ks:1:${now}`, `st:y:${s.id}:0:${now}`, CB.toggleAsk(s.id), CB.refresh, CB.strategies, CB.addresses, CB.cancel]) {
        await h.bot.handleUpdate(callback(who, data));
      }
    }

    expect(h.tg.calls.length).toBe(before.calls);
    expect(snapshot()).toBe(before.state);
    expect(h.app.store.getSettings().killSwitch).toBe(true);
  });

  it("a bot account using the owner's id and a message with no sender are ignored", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    const before = { calls: h.tg.calls.length, state: snapshot() };
    const asBot = (u: TgUpdate): TgUpdate => {
      if (u.message?.from) u.message.from.is_bot = true;
      if (u.callback_query) u.callback_query.from.is_bot = true;
      return u;
    };

    await h.bot.handleUpdate(asBot(message(OWNER, "/status")));
    await h.bot.handleUpdate(asBot(callback(OWNER, `ks:1:${stamp(Date.now())}`)));
    // A channel post has no "from".
    await h.bot.handleUpdate({ update_id: 1, message: { message_id: 1, chat: { id: OWNER.id, type: "private" }, text: "/status" } });

    expect(h.tg.calls.length).toBe(before.calls);
    expect(snapshot()).toBe(before.state);
  });

  it("the owner's commands in a group or channel are ignored", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    const before = h.tg.calls.length;
    for (const type of ["group", "supergroup", "channel"]) {
      await h.bot.handleUpdate(message(OWNER, "/status", type));
      await h.bot.handleUpdate(message(OWNER, "/stop", type));
    }
    expect(h.tg.calls.length).toBe(before);
  });

  it("an account without a Telegram username can't redeem the code, and is told why", async () => {
    await h.bot.handleUpdate(message({ id: OWNER.id }, `/start ${code}`));
    expect(h.bot.status().boundUserId).toBeNull();
    expect(h.tg.sent()).toHaveLength(1);
    expect(lastSent().text).toContain("This link is for @owner_name");
  });

  it("once the bot is removed, nothing is answered and nothing throws", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    await h.call("DELETE", "/api/integrations/telegram");
    const before = h.tg.calls.length;
    await expect(h.bot.handleUpdate(message(OWNER, `/start ${code}`))).resolves.toBeUndefined();
    await expect(h.bot.handleUpdate(callback(OWNER, `ks:1:${stamp(Date.now())}`))).resolves.toBeUndefined();
    expect(h.tg.calls.length).toBe(before);
    expect(h.app.store.getSettings().killSwitch).toBe(false);
  });
});

describe("every change waits for a fresh confirmation", () => {
  beforeEach(async () => {
    await configureAndBind(h);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  });

  it("/stop and /resume only ask; a command that would change nothing offers no button", async () => {
    await h.bot.handleUpdate(message(OWNER, "/resume"));
    expect(lastSent().text).toContain("Trading is already running.");
    expect(confirms(lastSent().params)).toEqual([]);

    const yes = await stopButton();
    expect(h.app.store.getSettings().killSwitch).toBe(false);
    await h.bot.handleUpdate(callback(OWNER, yes.callback_data));
    expect(h.app.store.getSettings().killSwitch).toBe(true);

    await h.bot.handleUpdate(message(OWNER, "/stop"));
    expect(lastSent().text).toContain("Emergency stop is already on");
    expect(confirms(lastSent().params)).toEqual([]);
  });

  it("an emergency-stop button works for ten minutes and not a second longer", async () => {
    const stale = await stopButton();
    vi.setSystemTime(T0 + 601_000);
    await h.bot.handleUpdate(callback(OWNER, stale.callback_data));
    expect(lastAck()).toBe("Expired");
    expect(lastShown()).toContain("This button has expired");
    expect(h.app.store.getSettings().killSwitch).toBe(false);
    expect(events("kill-switch")).toEqual([]);

    const fresh = await stopButton();
    vi.setSystemTime(T0 + 601_000 + 600_000);
    await h.bot.handleUpdate(callback(OWNER, fresh.callback_data));
    expect(lastAck()).toBe("Stopped");
    expect(h.app.store.getSettings().killSwitch).toBe(true);
  });

  it("a button stamped in the future is refused beyond a minute of clock skew", async () => {
    await h.bot.handleUpdate(callback(OWNER, `ks:1:${stamp(T0 + 61_000)}`));
    await h.bot.handleUpdate(callback(OWNER, `ks:1:${"z".repeat(12)}`));
    expect(h.app.store.getSettings().killSwitch).toBe(false);
    expect(h.tg.of("answerCallbackQuery").map((a) => a.text)).toEqual(["Expired", "Expired"]);

    await h.bot.handleUpdate(callback(OWNER, `ks:1:${stamp(T0 + 60_000)}`));
    expect(h.app.store.getSettings().killSwitch).toBe(true);
  });

  it("an expired strategy confirmation leaves the strategy as it was", async () => {
    const s = await strategy();
    const off = await toggleButton(s);
    expect(off.callback_data).toBe(`st:y:${s.id}:0:${stamp(T0)}`);

    vi.setSystemTime(T0 + 11 * 60_000);
    await h.bot.handleUpdate(callback(OWNER, off.callback_data));
    expect(lastAck()).toBe("Expired");
    expect(lastShown()).toContain("This button has expired");
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(true);
    expect(events("strategies").filter((e) => e.message.includes("from Telegram"))).toEqual([]);
  });

  it("asking about a strategy never changes it; cancel changes nothing", async () => {
    const s = await strategy();
    const before = snapshot();
    await toggleButton(s);
    expect(lastShown()).toContain("Turn this strategy off?");
    await h.bot.handleUpdate(callback(OWNER, CB.cancel));
    expect(lastAck()).toBe("Cancelled");
    expect(lastShown()).toContain("Cancelled. Nothing changed.");
    expect(snapshot()).toBe(before);
  });
});

describe("a button does its job once", () => {
  beforeEach(async () => {
    await configureAndBind(h);
  });

  it("pressing emergency stop twice stops once: one audit entry, one state update, then 'it already was'", async () => {
    const states: StreamEvent[] = [];
    const off = h.app.bus.subscribe((e) => void (e.type === "state" && states.push(e)));
    const yes = await stopButton();

    await tap(h, yes.callback_data);
    // The first press takes the confirmation off the panel.
    expect(h.tg.shown().at(-1)).toMatchObject({ edited: true });
    expect(confirms(h.tg.shown().at(-1)?.params)).toEqual([]);
    await h.bot.handleUpdate(callback(OWNER, yes.callback_data));
    off();

    expect(h.app.store.getSettings().killSwitch).toBe(true);
    const audit = events("kill-switch");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ level: "error", message: "EMERGENCY STOP by Telegram", data: { source: "telegram" } });
    expect(states).toHaveLength(1);
    expect(lastShown()).toContain("Emergency stop is ON</b> (it already was)");
  });

  it("pressing a strategy button twice changes it once", async () => {
    const s = await strategy("Weekly <BTC>");
    const off = await toggleButton(s);
    await h.bot.handleUpdate(callback(OWNER, off.callback_data));
    await h.bot.handleUpdate(callback(OWNER, off.callback_data));

    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(false);
    const audit = events("strategies").filter((e) => e.message.includes("from Telegram"));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ message: "Strategy 'Weekly <BTC>' disabled from Telegram", data: { strategyId: s.id, source: "telegram" } });
    expect(lastAck()).toBe("Turned off");
    expect(lastShown()).toContain("<b>Weekly &lt;BTC&gt;</b> is now off (it already was)");
  });

  it("turning a strategy on waits for its button too, and is recorded as coming from Telegram", async () => {
    const s = await strategy();
    expect((await h.call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
    const on = await toggleButton(s);
    expect(lastShown()).toContain("Turn this strategy on?");
    expect(on).toMatchObject({ text: "Turn on", callback_data: expect.stringMatching(new RegExp(`^st:y:${s.id}:1:`)) });
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(false);

    await h.bot.handleUpdate(callback(OWNER, on.callback_data));
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(true);
    expect(lastAck()).toBe("Turned on");
    expect(lastShown()).toContain("is now on");
    expect(events("strategies")[0]).toMatchObject({ message: "Strategy 'Stack' enabled from Telegram", data: { source: "telegram" } });
  });

  it("turning on picks up what arrived meanwhile, like the panel", async () => {
    const s = await strategy();
    expect((await h.call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
    const asset = MOCK_TOKENS[0]!.address;
    h.app.chains.mock.injectDeposit(h.app.store.getWallet(s.walletId)!.address, asset, 10_000_000n);
    await h.app.monitor.tick("mock");
    expect(h.app.store.openCredits(s.id)).toEqual([]);
    await h.bot.handleUpdate(callback(OWNER, (await toggleButton(s)).callback_data));
    await vi.waitFor(() => expect(h.app.store.openCredits(s.id)).toMatchObject([{ asset }]));
  });

  it("never turns on a closed strategy, and doesn't list it", async () => {
    const s = await strategy();
    h.app.store.setStrategyEnabled(s.id, false);
    const on = await toggleButton(s);
    h.app.store.setStrategyLifecycle(s.id, "archived");
    await h.bot.handleUpdate(callback(OWNER, on.callback_data));
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(false);
    expect(lastShown()).toContain("is closed");
    // Nor is it asked about from an older list.
    const shown = h.tg.shown().length;
    await h.bot.handleUpdate(callback(OWNER, `st:t:${s.id}`));
    expect(h.tg.shown()).toHaveLength(shown + 1);
    expect(lastShown()).toContain("is closed");
    await h.bot.handleUpdate(message(OWNER, "/strategies"));
    expect(JSON.stringify(lastSent())).not.toContain(s.id);
  });

  it("does not turn on a strategy that would take more than 100% of the same deposits with another", async () => {
    const s = await strategy("Second");
    expect((await h.call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
    const { id: _id, ...first } = h.app.store.getStrategy(s.id)!;
    h.app.store.saveStrategy(null, s.chain, { ...first, name: "First", enabled: true, percentBps: 10_000 });
    const on = await toggleButton(s);
    await h.bot.handleUpdate(callback(OWNER, on.callback_data));
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(false);
    expect(lastShown()).toContain("<b>Second</b> stays off: with <b>First</b> it would take");
  });

  it("a confirmation sets a value, it doesn't flip one: an old 'turn off' never turns a strategy back on", async () => {
    const s = await strategy();
    const off = await toggleButton(s);
    // The owner turns it off in the panel, then taps the old button.
    expect((await h.call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
    await h.bot.handleUpdate(callback(OWNER, off.callback_data));
    expect(h.app.store.getStrategy(s.id)!.enabled).toBe(false);
    expect(lastShown()).toContain("is now off (it already was)");
  });

  it("a button for a strategy that is gone says so and changes nothing", async () => {
    const s = await strategy();
    const off = await toggleButton(s);
    await h.call("PATCH", `/api/strategies/${s.id}`, { enabled: false });
    expect((await h.call("DELETE", `/api/strategies/${s.id}`)).status).toBe(200);
    const before = snapshot();

    await h.bot.handleUpdate(callback(OWNER, off.callback_data));
    expect(lastAck()).toBe("Not found");
    expect(lastShown()).toContain("This strategy no longer exists.");
    await h.bot.handleUpdate(callback(OWNER, CB.toggleAsk(s.id)));
    expect(lastAck()).toBe("Not found");
    expect(lastShown()).toContain("No strategies yet");
    expect(snapshot()).toBe(before);
  });

  it("a button on a message the bot can't edit answers in a new message to the owner", async () => {
    const yes = await stopButton();
    const sent = h.tg.sent().length;
    const u = callback(OWNER, yes.callback_data);
    delete u.callback_query!.message;
    await h.bot.handleUpdate(u);
    expect(h.app.store.getSettings().killSwitch).toBe(true);
    expect(h.tg.sent()).toHaveLength(sent + 1);
    expect(lastSent().params.chat_id).toBe(OWNER.id);
    expect(lastSent().text).toContain("Emergency stop is ON");

    const cancel = callback(OWNER, CB.cancel);
    delete cancel.callback_query!.message;
    await h.bot.handleUpdate(cancel);
    expect(lastSent().text).toContain("Cancelled. Nothing changed.");
  });
});

describe("no further than a control API key", () => {
  beforeEach(async () => {
    await configureAndBind(h);
  });

  it("malformed, unknown and old buttons change nothing, even with the kill switch on", async () => {
    const s = await strategy();
    await h.call("POST", "/api/settings/kill-switch", { on: true });
    const before = snapshot();
    const now = stamp(Date.now());

    for (const data of [
      `ks:2:${now}`,
      `ks:on:${now}`,
      "ks:0:",
      `ks:0:${now}:x`,
      `st:y:${s.id}:2:${now}`,
      `st:y:${s.id}:1`,
      "tm:live",
      "w:all",
      `run:${s.id}`,
      "",
    ]) {
      await h.bot.handleUpdate(callback(OWNER, data));
    }
    const noData = callback(OWNER, "");
    delete noData.callback_query!.data;
    await h.bot.handleUpdate(noData);

    expect(snapshot()).toBe(before);
    expect(new Set(h.tg.of("answerCallbackQuery").map((a) => a.text))).toEqual(new Set(["This button no longer works"]));
  });

  it("no command changes the trading mode, spends, withdraws or edits configuration", async () => {
    await strategy();
    const before = snapshot();
    const sent = h.tg.sent().length;
    const attempts = ["/live", "/mode live", "/trading_mode live", "/withdraw all", "/buy BTC", "/run", "/settings", "/export", "/start live", "go live now"];
    for (const text of attempts) await h.bot.handleUpdate(message(OWNER, text));

    expect(snapshot()).toBe(before);
    expect(events("settings.mode")).toEqual([]);
    const answers = h.tg.sent().slice(sent);
    expect(answers).toHaveLength(attempts.length);
    // "/start <anything>" from the owner is a plain /start; everything else is a hint.
    for (const a of answers) expect(a.text).toMatch(/^I only understand buttons and commands|^<b>diversify · PAPER/);
    expect(answers.flatMap((a) => confirms(a.params))).toEqual([]);
  });

  it("resuming from Telegram keeps the trading mode the panel set", async () => {
    await h.call("POST", "/api/settings/kill-switch", { on: true });
    await h.bot.handleUpdate(message(OWNER, "/resume"));
    const [resume] = buttons(lastSent().params);
    await h.bot.handleUpdate(callback(OWNER, resume!.callback_data));
    expect(h.app.store.getSettings()).toMatchObject({ killSwitch: false, tradingMode: "paper" });
    expect(events("kill-switch")[0]).toMatchObject({ level: "warn", message: "Trading resumed by Telegram", data: { source: "telegram" } });
  });

  it("/status says PAPER unless the server allows live trading and the mode is live", async () => {
    // A database switched to live on a server that has since lost DIVERSIFY_ALLOW_LIVE: still paper.
    h.app.store.updateSettings({ tradingMode: "live" });
    expect(h.app.config.allowLive).toBe(false);
    await h.bot.handleUpdate(message(OWNER, "/status"));
    expect(lastSent().text).toContain("diversify · PAPER");

    const live = new TelegramBot(
      {
        config: { ...h.app.config, allowLive: true },
        store: h.app.store,
        bus: h.app.bus,
        vault: h.app.vault,
        chains: h.app.chains,
        prices: h.app.prices,
        scheduler: h.app.scheduler,
        monitor: h.app.monitor,
        analytics: (p) => analytics(h.app, "all", p),
      },
      { fetch: h.tg.fetch, minIntervalMs: 0, sleep: async () => undefined },
    );
    await live.handleUpdate(message(OWNER, "/status"));
    expect(lastSent().text).toContain("diversify · LIVE");
    await live.patch({ notifications: { dailySummaryAtUtc: new Date().toISOString().slice(11, 16) } });
    expect(await live.maybeDailySummary()).toBe(true);
    expect(lastSent().text).toContain("<b>📅");
    expect(lastSent().text).not.toContain("PAPER");

    h.app.store.updateSettings({ tradingMode: "paper" });
    await live.handleUpdate(message(OWNER, "/status"));
    expect(lastSent().text).toContain("diversify · PAPER");
  });
});
