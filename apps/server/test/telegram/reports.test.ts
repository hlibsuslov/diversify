import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Execution, type Strategy, type TelegramSetupResult, type Wallet } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { CB } from "../../src/notify/telegram-format.ts";
import { TELEGRAM_KV, type TelegramConfig } from "../../src/notify/telegram.ts";
import { configure, configureAndBind, dayCard, harness, message, OWNER, panelId, PASSWORD, tap, TOKEN, type Harness, sealInVault } from "./helpers.ts";

// What the owner is told, and what happens when Telegram or the vault gets in the way: reports reach the bound chat
// only, alerts don't repeat, the bot token never leaks into an error, and failures are visible in the panel.

const E18 = 10n ** 18n;
const T0 = Date.parse("2026-12-11T12:00:00Z");
const mBTC = MOCK_TOKENS[1]!.address;
const mETH = MOCK_TOKENS[2]!.address;
const COLD = `0x${"c0".repeat(20)}`;
const ELSEWHERE = `0x${"de".repeat(20)}`;

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await h.close();
});

const lastSent = () => h.tg.sent().at(-1)!;
const textsSince = (n: number) =>
  h.tg
    .sent()
    .slice(n)
    .map((s) => s.text);
const events = (type: string) => h.app.store.listEvents({ type, limit: 100 });
const config = () => h.app.store.getKv<TelegramConfig>(TELEGRAM_KV)!;
const settle = () => new Promise((r) => setTimeout(r, 30));

async function wallet(label = "Deposits", fund = true): Promise<Wallet> {
  const res = await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label });
  expect(res.status, res.raw).toBe(200);
  if (fund) {
    h.app.chains.mock.injectDeposit(res.body.address, NATIVE, E18);
    await h.app.monitor.tick("mock");
  }
  return res.body;
}

async function strategy(walletId: string, name = "Stack & hold"): Promise<Strategy> {
  const basket = await h.call<{ id: string }>("POST", "/api/baskets", {
    name: "Majors",
    chain: "mock",
    items: [
      { token: mBTC, weightBps: 6000 },
      { token: mETH, weightBps: 4000 },
    ],
  });
  expect(basket.status, basket.raw).toBe(200);
  const res = await h.call<Strategy>("POST", "/api/strategies", {
    name,
    enabled: true,
    walletId,
    percentBps: 5000,
    triggerAssets: ["*", NATIVE],
    allocation: { mode: "basket", basketId: basket.body.id },
    maxAssetsPerBuy: 2,
  });
  expect(res.status, res.raw).toBe(200);
  return res.body;
}

/** A simulated deposit the scheduler turns into one paper buy per basket token. */
async function legs(w: Wallet): Promise<Execution[]> {
  const sim = await h.call("POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: (2n * E18).toString() });
  expect(sim.status, sim.raw).toBe(200);
  await h.app.scheduler.tick();
  const items = h.app.store.listExecutions({ kind: "auto_buy", limit: 10, offset: 0 }).items;
  expect(items).toHaveLength(2);
  return items;
}

describe("the connection to Telegram", () => {
  it("never puts the bot token in an error, the status or the event log", async () => {
    await configureAndBind(h);
    const secret = TOKEN.split(":")[1]!;
    // A network error quoting the request URL, an answer that isn't JSON, and a description echoing the token.
    h.tg.next.set("getUpdates", [
      new Error(`request to https://api.telegram.org/bot${TOKEN}/getUpdates failed, reason: ECONNRESET`),
      { status: 502, body: undefined },
      { status: 400, body: { ok: false, error_code: 400, description: `Bad Request: bot${TOKEN} is not allowed` } },
    ]);
    const errors = [await h.bot.pollOnce().catch(String), await h.bot.pollOnce().catch((e: Error) => e), await h.bot.pollOnce().catch(String)];
    expect(errors[0]).toContain("bot<token>/getUpdates failed");
    expect(errors[1]).toMatchObject({ name: "TelegramApiError", code: 502 });
    expect(errors[2]).toContain("Bad Request: bot<token> is not allowed");

    h.tg.next.set("getUpdates", [new Error(`connect ETIMEDOUT https://api.telegram.org/bot${TOKEN}/getUpdates`)]);
    h.bot.start();
    await vi.waitFor(() => expect(events("telegram").some((e) => e.message.startsWith("Polling failed"))).toBe(true));
    expect(JSON.stringify([errors, h.bot.status(), h.app.store.listEvents({ limit: 200 })])).not.toContain(secret);
  });

  it("stops polling when Telegram rejects the token, and says so", async () => {
    await configureAndBind(h);
    h.tg.next.set("getUpdates", [{ status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } }]);
    h.bot.start();
    await vi.waitFor(() => expect(h.bot.status()).toMatchObject({ status: "error", lastError: "Telegram rejected the bot token. Enter a new one." }));
    await settle();
    expect(h.tg.of("getUpdates")).toHaveLength(1);
    expect(events("telegram").filter((e) => e.level === "error")).toHaveLength(1);
  });

  it("reports a second reader of the updates, backs off, and clears the error once polling works again", async () => {
    await configureAndBind(h);
    h.tg.next.set("getUpdates", [
      { status: 409, body: { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request" } },
      { status: 502, body: { ok: false, error_code: 502, description: "Bad Gateway" } },
    ]);
    h.tg.updates.push([]);
    h.bot.start();
    await vi.waitFor(() => expect(h.tg.of("getUpdates").length).toBeGreaterThanOrEqual(4));
    expect(h.sleeps).toEqual([2000, 4000]);
    // Logged once per five minutes, not once per attempt.
    expect(
      events("telegram")
        .filter((e) => e.level === "warn")
        .map((e) => e.message),
    ).toEqual(["Another program is reading this bot's updates (webhook or a second server)."]);
    expect(h.bot.status()).toMatchObject({ status: "active", lastError: null });
  });

  it("shows in the panel that the owner blocked the bot", async () => {
    await configureAndBind(h);
    h.bot.start();
    h.tg.next.set("sendMessage", [{ status: 403, body: { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" } }]);
    h.app.bus.log("warn", "monitor.unexplained", "0.1 MOCK arrived without a visible transfer");
    await vi.waitFor(() => expect(h.bot.status()).toMatchObject({ status: "error", lastError: "The owner blocked the bot. Open it and press Start." }));
  });

  it("retries a rate-limited send at most three times", async () => {
    await configureAndBind(h);
    const tooMany = { status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests: retry after 2", parameters: { retry_after: 2 } } };
    h.tg.next.set("sendPhoto", [tooMany, tooMany, tooMany, tooMany]);
    const sent = h.tg.sent().length;
    await expect(h.bot.handleUpdate(message(OWNER, "/help"))).rejects.toMatchObject({ code: 429, retryAfter: 2 });
    expect(h.tg.sent().length - sent).toBe(4);
    expect(h.sleeps).toEqual([2000, 2000, 2000]);
  });

  it("refuses to poll without a configuration or with its token in the locked vault, and resumes on unlock without a restart", async () => {
    await expect(h.newBot().pollOnce()).rejects.toThrow("Bot token unavailable");
    await configureAndBind(h);
    sealInVault(h);
    await h.call("POST", "/api/vault/lock");

    const restarted = h.newBot();
    await expect(restarted.pollOnce()).rejects.toThrow("Vault is locked");
    await expect(restarted.sendTest()).rejects.toThrow("Vault is locked");
    const polls = h.tg.of("getUpdates").length;
    restarted.start();
    restarted.start();
    await settle();
    expect(h.tg.of("getUpdates")).toHaveLength(polls);
    expect(restarted.status()).toMatchObject({ status: "error", lastError: "Vault is locked" });

    expect((await h.call("POST", "/api/vault/unlock", { password: PASSWORD })).status).toBe(200);
    await vi.waitFor(() => expect(h.tg.of("getUpdates")).toHaveLength(polls + 1));
    expect(restarted.status()).toMatchObject({ status: "active", lastError: null });
    restarted.stop();
  });

  it("configuration calls refuse until the bot is set up, and the test message until it is bound", async () => {
    expect(() => h.bot.rebind()).toThrow("Telegram is not configured");
    await expect(h.bot.patch({ ownerUsername: "owner_name" })).rejects.toThrow("Telegram is not configured");
    await expect(h.bot.sendTest()).rejects.toThrow("not_bound");
    await configure(h);
    await expect(h.bot.sendTest()).rejects.toThrow("not_bound");
    expect(h.tg.sent()).toEqual([]);
  });

  it("a bot without a public username gets no deep link; the typed code still binds", async () => {
    h.tg.next.set("getMe", [{ body: { ok: true, result: { id: 1, is_bot: true } } }]);
    const put = await h.call<TelegramSetupResult>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "owner_name", password: PASSWORD });
    expect(put.status, put.raw).toBe(200);
    expect(put.body).toMatchObject({ botUsername: null, bind: { url: null } });
    expect(events("telegram")[0]!.message).toBe("Telegram bot @? configured for @owner_name");
    await h.bot.handleUpdate(message(OWNER, `/start ${put.body.bind!.code}`));
    expect(h.bot.status().boundUserId).toBe(String(OWNER.id));
    expect(h.bot.rebind().bind.url).toBeNull();
  });

  it("removing the bot clears the owner's command menu; before binding there is no menu to clear", async () => {
    await configure(h);
    await h.call("DELETE", "/api/integrations/telegram");
    expect(h.tg.of("deleteMyCommands")).toEqual([]);

    await configureAndBind(h);
    h.bot.start();
    await wallet(); // its arrival waits to be merged with others when the bot is removed
    await h.call("DELETE", "/api/integrations/telegram");
    expect(h.tg.of("deleteMyCommands")).toEqual([{ scope: { type: "chat", chat_id: OWNER.id } }]);
    await h.bot.flushBursts();
    expect(dayCard(h)).toBe("");
  });
});

describe("reports", () => {
  it("nothing is reported before the owner binds the bot", async () => {
    await configure(h);
    h.bot.start();
    await wallet();
    h.app.bus.log("warn", "monitor.unexplained", "0.1 MOCK arrived");
    await h.call("POST", "/api/settings/kill-switch", { on: true });
    await h.call("POST", "/api/vault/lock");
    await settle();
    await h.bot.flushBursts();
    expect(h.tg.sent()).toEqual([]);
  });

  it("one start is one subscription: each event is reported once", async () => {
    await configureAndBind(h);
    h.bot.start();
    h.bot.start();
    const sent = h.tg.sent().length;
    h.app.bus.log("warn", "monitor.unexplained", "0.1 MOCK arrived");
    await vi.waitFor(() => expect(textsSince(sent)).toHaveLength(1));
    await settle();
    expect(textsSince(sent)).toHaveLength(1);
  });

  it("a failed trade pings, a skipped one is a line on the card, and the failures switch mutes both", async () => {
    await configureAndBind(h);
    h.bot.start();
    const w = await wallet();
    await strategy(w.id);
    const [a, b] = await legs(w);
    await h.bot.flushBursts();
    const sent = h.tg.sent().length;

    // The executor's own failure and skip records (executor.ts), for a leg the engine could not complete.
    h.app.store.updateExecution(a!.id, { status: "failed", error: "price impact <5%> over the limit" });
    h.app.bus.log("error", "executor.failed", "price impact over the limit", { executionId: a!.id, strategyId: a!.strategyId });
    await h.bot.flushBursts();
    const failed = lastSent();
    expect(failed.text).toContain("Trade failed · PAPER");
    expect(failed.text).toContain("Stack &amp; hold · Simulator");
    expect(failed.text).toContain("price impact &lt;5%&gt; over the limit");
    expect(failed.params.disable_notification).toBe(false);

    h.app.store.updateExecution(b!.id, { status: "skipped", error: "liquidity below the minimum" });
    h.app.bus.log("info", "executor.skipped", "liquidity below the minimum", { executionId: b!.id, strategyId: b!.strategyId });
    await h.bot.flushBursts();
    expect(dayCard(h)).toContain("skipped (paper): Not enough liquidity (DVF-BUY-009): liquidity below the minimum");
    expect(dayCard(h)).toContain("Failed: <b>1</b>");
    expect(textsSince(sent)).toHaveLength(1);

    await h.call("PATCH", "/api/integrations/telegram", { notifications: { failures: false } });
    h.app.bus.log("error", "executor.failed", "again", { executionId: a!.id });
    h.app.bus.log("info", "executor.skipped", "again", { executionId: b!.id });
    await h.bot.flushBursts();
    expect(textsSince(sent)).toHaveLength(1);
    expect(dayCard(h)).not.toMatch(/failed|skipped/i);
    expect(h.tg.sent().every((s) => s.params.chat_id === OWNER.id)).toBe(true);
  });

  it("a failed forward stays in the chat when a buy of its strategy fails later", async () => {
    await configureAndBind(h);
    h.bot.start();
    const w = await wallet();
    await strategy(w.id);
    const [a, b] = await legs(w);
    const fail = async (id: string, error: string) => {
      h.app.store.updateExecution(id, { status: "failed", error });
      h.app.bus.log("error", "executor.failed", error, { executionId: id });
      await h.bot.flushBursts();
    };
    h.app.store.db.prepare("UPDATE executions SET kind = 'forward' WHERE id = ?").run(a!.id);
    await fail(a!.id, "forward reverted");
    await fail(b!.id, "swap reverted");
    const left = [...h.tg.chat().values()].map((m) => m.text);
    expect(left.some((t) => t.includes("forward reverted"))).toBe(true);
    expect(left.some((t) => t.includes("swap reverted"))).toBe(true);
  });

  it("a failure's reason is redacted before it is sent, whatever was stored", async () => {
    await configureAndBind(h);
    h.bot.start();
    const w = await wallet();
    await strategy(w.id);
    const [a] = await legs(w);
    await h.bot.flushBursts();
    h.app.store.updateExecution(a!.id, { status: "failed", error: "fetch failed at https://rpc.example/v2/SECRETPATH?api-key=SECRETQ" });
    h.app.bus.log("error", "executor.failed", "fetch failed", { executionId: a!.id, strategyId: a!.strategyId });
    await h.bot.flushBursts();
    expect(lastSent().text).toContain("Network node unreachable (DVF-RPC-003): fetch failed at rpc.\u2060example"); // never a link
    expect(lastSent().text).not.toContain("SECRET");
    // The API reads it redacted too; what is stored is left as it is.
    const res = await h.call<{ items: { id: string; error: string | null; dvfCode?: string | null }[] }>("GET", "/api/executions?limit=50");
    const row = res.body.items.find((e) => e.id === a!.id);
    expect(row?.error).toBe("fetch failed at rpc.example");
    expect(row?.dvfCode).toBe("DVF-RPC-003");
  });

  it("switched-off deposit, batch and buy reports stay off", async () => {
    await configureAndBind(h);
    await h.call("PATCH", "/api/integrations/telegram", { notifications: { deposits: false, batches: false, confirmations: false } });
    h.bot.start();
    const w = await wallet();
    await strategy(w.id);
    const sent = h.tg.sent().length;
    for (const e of await legs(w)) await h.app.executor.drive(e.id);
    expect(h.app.store.listExecutions({ kind: "auto_buy", status: "confirmed", limit: 10, offset: 0 }).items).toHaveLength(2);
    await settle();
    await h.bot.flushBursts();
    expect(textsSince(sent)).toEqual([]);
  });

  it("reports about records that no longer exist are dropped", async () => {
    await configureAndBind(h);
    h.bot.start();
    const sent = h.tg.sent().length;
    h.app.bus.log("info", "deposit", "gone", { depositId: "missing" });
    h.app.bus.log("info", "scheduler.batch", "gone", { batchId: "missing" });
    h.app.bus.log("info", "executor.confirmed", "gone", { executionId: "missing" });
    h.app.bus.log("error", "executor.failed", "no id", { executionId: 42 });
    await settle();
    await h.bot.flushBursts();
    expect(textsSince(sent)).toEqual([]);
  });

  it("a live buy paid straight to an address names the recipient, never shows the minimum as a receipt, and checks gas", async () => {
    await configureAndBind(h);
    h.bot.start();
    await strategy((await wallet("Funded")).id); // puts the basket tokens in the catalog
    const w = await wallet("Hot", false);
    const book = await h.call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold <ledger>", password: PASSWORD });
    expect(book.status, book.raw).toBe(200);
    const sent = h.tg.sent().length;

    const buy = (toAddress: string, outMeasured: boolean) => {
      const e = h.app.store.insertExecution({
        kind: "manual_buy",
        mode: "live",
        status: "confirmed",
        chain: "mock",
        walletId: w.id,
        depositId: null,
        strategyId: null,
        parentId: null,
        assetIn: NATIVE,
        assetOut: mBTC,
        amountIn: (E18 / 10n).toString(),
        toAddress,
        params: { outMeasured },
      })!;
      h.app.store.updateExecution(e.id, { actualOut: "1500000", txHash: `0x${"ab".repeat(32)}`, delivery: "direct", dex: "mock", feeUsd: 0.12 });
      h.app.bus.log("info", "executor.confirmed", "manual_buy confirmed", { executionId: e.id });
      return e;
    };
    buy(COLD, false);
    await h.bot.flushBursts();
    buy(ELSEWHERE, true);
    await h.bot.flushBursts();
    await vi.waitFor(() => expect(textsSince(sent).some((t) => t.includes("Low gas on Hot"))).toBe(true));

    const lines = dayCard(h).split("\n");
    const paidCold = lines.find((l) => l.includes("Cold"));
    const paidElsewhere = lines.find((l) => l.includes("0xdede…dede"));
    expect(paidCold).toContain("<b>at least 0.015 mBTC</b> for 0.1 MOCK, paid to Cold &lt;ledger&gt; · manual buy");
    expect(paidCold).not.toContain("(paper)");
    expect(paidElsewhere).toContain("<b>0.015 mBTC</b> for 0.1 MOCK, paid to 0xdede…dede");

    // The activity screen says the same: the unmeasured buy is shown as a minimum.
    await h.bot.handleUpdate(message(OWNER, "/activity"));
    expect(lastSent().text).toContain("at least 0.015 mBTC");
  });

  it("low gas: one alert per crossing, quiet for twelve hours, re-armed once the balance recovers", async () => {
    await configureAndBind(h);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    const w = await wallet("Hot <1>", false);
    const sent = h.tg.sent().length;
    const alerts = () => textsSince(sent).filter((t) => t.includes("Low gas"));

    await h.bot.checkGas(w.id);
    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]).toContain("Low gas on Hot &lt;1&gt;");
    expect(alerts()[0]).toContain("Runway: not enough for one swap");
    expect(lastSent().params.disable_notification).toBe(false);

    await h.bot.checkGas(w.id);
    vi.setSystemTime(T0 + 12 * 3600_000 - 1000);
    await h.bot.checkGas(w.id);
    expect(alerts()).toHaveLength(1);
    vi.setSystemTime(T0 + 12 * 3600_000);
    await h.bot.checkGas(w.id);
    expect(alerts()).toHaveLength(2);

    h.app.chains.mock.injectDeposit(w.address, NATIVE, E18);
    await h.bot.checkGas(w.id);
    expect(alerts()).toHaveLength(2);
    expect((await h.call("PATCH", "/api/settings", { gasReserve: { mock: (2n * E18).toString() } })).status).toBe(200);
    await h.bot.checkGas(w.id);
    expect(alerts()).toHaveLength(3);
    expect(alerts()[2]).toMatch(/Runway: about \d+ swaps/);
  });

  it("no gas alert for a disabled wallet, a watch-only one or an unknown id", async () => {
    await configureAndBind(h);
    const off = await wallet("Off", false);
    expect((await h.call("PATCH", `/api/wallets/${off.id}`, { enabled: false })).status).toBe(200);
    const watch = await h.call<Wallet>("POST", "/api/wallets", { mode: "watch", chain: "mock", label: "Watch", address: ELSEWHERE });
    expect(watch.status, watch.raw).toBe(200);
    const sent = h.tg.sent().length;
    for (const id of [off.id, watch.body.id, "missing"]) await h.bot.checkGas(id);
    expect(textsSince(sent)).toEqual([]);
  });

  it("sign-in wallet changes and a vault lock reach the owner; other audit entries don't", async () => {
    await configureAndBind(h);
    h.bot.start();
    const sent = h.tg.sent().length;
    // The records routes-admin.ts writes when a sign-in wallet is linked or unlinked.
    h.app.bus.log("warn", "auth.audit", "Sign-in wallet linked", { kind: "evm", address: `0x${"12".repeat(20)}` });
    h.app.bus.log("warn", "auth.audit", "Sign-in wallet unlinked", { kind: "solana", address: "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV" });
    h.app.bus.log("warn", "auth.audit", "Owner reset from the command line", {});
    await h.call("POST", "/api/vault/lock");
    await h.call("POST", "/api/vault/unlock", { password: PASSWORD });
    await vi.waitFor(() => expect(textsSince(sent)).toHaveLength(3));
    await settle();
    const [linked, unlinked, locked] = textsSince(sent);
    expect(linked).toContain("Sign-in wallet linked");
    expect(linked).toContain("Ethereum <code>0x1212…1212</code> can now sign in");
    expect(linked).toContain("Not you?");
    expect(unlinked).toContain("Sign-in wallet removed");
    expect(unlinked).toContain("Solana");
    expect(locked).toContain("Vault locked");
    expect(textsSince(sent)).toHaveLength(3);
  });

  it("a key for the internet is told the moment it is made; another key is not", async () => {
    await configureAndBind(h);
    h.bot.start();
    const sent = h.tg.sent().length;
    h.app.bus.log("warn", "settings.audit", "API key 'home' created (full)", { scope: "full" });
    h.app.bus.log("warn", "settings.audit", "API key 'Chat<b>' created (full, for the internet)", { remoteKey: "Chat<b>", scope: "full" });
    await vi.waitFor(() => expect(textsSince(sent)).toHaveLength(1));
    await settle();
    expect(textsSince(sent)).toEqual([expect.stringMatching(/over the internet[\s\S]*Chat&lt;b&gt;[\s\S]*Not you\?/)]);
  });

  it("a master password change leaves the bot working after a restart, locked or not", async () => {
    await configureAndBind(h);
    h.bot.start();
    const next = "another correct horse battery staple";
    expect((await h.call("POST", "/api/vault/password", { current: PASSWORD, next })).status).toBe(200);
    expect(config().boundUserId).toBe(String(OWNER.id));

    await h.call("POST", "/api/vault/lock");
    await expect(h.newBot().sendTest()).resolves.toBeUndefined();
    expect((await h.call("POST", "/api/vault/unlock", { password: next })).status).toBe(200);
    const restarted = h.newBot();
    await expect(restarted.sendTest()).resolves.toBeUndefined();
    expect(restarted.status().lastError).toBeNull();
  });

  it("the home screen adds up the pots, activity lists the buys, and buttons edit the message in place", async () => {
    await configureAndBind(h);
    const w = await wallet();
    await strategy(w.id);
    for (const e of await legs(w)) await h.app.executor.drive(e.id);
    // A deposit still in the pot.
    await h.call("POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: E18.toString() });

    await h.bot.handleUpdate(message(OWNER, "/status"));
    expect(lastSent().text).toMatch(/<b>1 of 1 on<\/b> · in pots \$[1-9][\d,.]*/);
    const panel = panelId(h);
    const sent = h.tg.sent().length;

    await tap(h, CB.activity(0));
    expect(
      h.tg
        .shown()
        .at(-1)!
        .text.match(/m(BTC|ETH)<\/b> for [\d.]+ MOCK \(paper\)/g),
    ).toHaveLength(2);
    await tap(h, CB.refresh);
    expect(h.tg.of("answerCallbackQuery").at(-1)).toMatchObject({ text: "Updated" });
    expect(h.tg.shown().at(-1)!.text).toContain("diversify · PAPER");
    await tap(h, CB.strategies);
    expect(h.tg.shown().at(-1)).toMatchObject({ id: panel, edited: true, text: expect.stringContaining("Stack &amp; hold") });
    expect(h.tg.sent()).toHaveLength(sent);

    // The same text again is not an error, a panel the owner deleted is opened anew, and any other failed edit is an error.
    const bad = (description: string) => ({ status: 400, body: { ok: false, error_code: 400, description: `Bad Request: ${description}` } });
    h.tg.next.set("editMessageCaption", [
      bad("message is not modified: specified new message content is the same"),
      bad("message to edit not found"),
      bad("can't parse entities"),
    ]);
    await tap(h, CB.strategies);
    expect(h.tg.sent()).toHaveLength(sent);
    await tap(h, CB.strategies);
    expect(h.tg.sent()).toHaveLength(sent + 1);
    expect(panelId(h)).not.toBe(panel);
    await expect(tap(h, CB.strategies)).rejects.toThrow("can't parse entities");
  });

  it("the daily summary goes only to a bound owner who wants it, once a day, inside its ten minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-11T09:05:00Z"));
    await configure(h);
    expect(await h.bot.maybeDailySummary()).toBe(false);
    await configureAndBind(h);
    await h.call("PATCH", "/api/integrations/telegram", { notifications: { dailySummary: false, dailySummaryAtUtc: "09:00" } });
    expect(await h.bot.maybeDailySummary()).toBe(false);
    await h.call("PATCH", "/api/integrations/telegram", { notifications: { dailySummary: true } });
    const sent = h.tg.sent().length;

    expect(await h.bot.maybeDailySummary()).toBe(true);
    expect(await h.bot.maybeDailySummary()).toBe(false);
    for (const at of ["2026-12-12T08:59:59Z", "2026-12-12T09:10:00Z"]) {
      vi.setSystemTime(Date.parse(at));
      expect(await h.bot.maybeDailySummary()).toBe(false);
    }
    vi.setSystemTime(Date.parse("2026-12-12T09:09:59Z"));
    expect(await h.bot.maybeDailySummary()).toBe(true);
    const summaries = textsSince(sent);
    expect(summaries).toHaveLength(2);
    expect(summaries[1]).toContain("12 Dec");
    expect(summaries[1]).toContain("<b>Day before</b>\nQuiet");
    // The day on which nothing happened left the chat.
    expect([...h.tg.chat().values()].filter((m) => m.text.startsWith("<b>📅"))).toHaveLength(1);
  });
});
