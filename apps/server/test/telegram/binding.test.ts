import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TelegramSetupResult, TelegramStatus } from "@diversify/shared";
import { apiKeyAllowed } from "../../src/api/http.ts";
import { OFFSET_KV, TELEGRAM_KV, type TelegramConfig } from "../../src/notify/telegram.ts";
import { buttonsIn, callback, configure, configureAndBind, harness, message, OWNER, PASSWORD, sealInVault, STRANGER, TOKEN, type Harness } from "./helpers.ts";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(async () => {
  await h.close();
});

describe("telegram setup routes", () => {
  it("validates the token with getMe, seals it and never returns it", async () => {
    const put = await h.call<TelegramStatus>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "@Owner_Name", password: PASSWORD });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({
      configured: true,
      botUsername: "diversify_test_bot",
      ownerUsername: "owner_name",
      status: "waiting_for_start",
      boundUserId: null,
    });
    expect(put.raw).not.toContain(TOKEN);
    expect(h.tg.of("getMe")).toHaveLength(1);

    const stored = JSON.stringify(h.app.store.getKv(TELEGRAM_KV));
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(TOKEN.split(":")[1]);
    const events = JSON.stringify(h.app.store.listEvents({ limit: 100 }));
    expect(events).not.toContain(TOKEN.split(":")[1]);

    const get = await h.call<TelegramStatus>("GET", "/api/integrations/telegram");
    expect(get.raw).not.toContain(TOKEN);
  });

  it("rejects a token Telegram refuses", async () => {
    h.tg.next.set("getMe", [{ status: 401, body: { ok: false, error_code: 401, description: "Unauthorized" } }]);
    const put = await h.call<{ error: string }>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "owner_name", password: PASSWORD });
    expect(put.status).toBe(400);
    expect(put.body.error).toBe("bad_token");
    expect(h.app.store.getKv(TELEGRAM_KV)).toBeNull();
  });

  it("refuses the test message until the owner is bound, then sends it", async () => {
    expect((await h.call("POST", "/api/integrations/telegram/test")).status).toBe(409);
    const code = await configure(h, "owner_name");
    const notBound = await h.call<{ error: string }>("POST", "/api/integrations/telegram/test");
    expect(notBound.status).toBe(409);
    expect(notBound.body.error).toBe("not_bound");
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    expect((await h.call("POST", "/api/integrations/telegram/test")).status).toBe(200);
    expect(h.tg.sent().at(-1)!.text).toContain("Test message");
  });

  it("DELETE wipes the token, binding and offset", async () => {
    await configureAndBind(h);
    h.app.store.setKv(OFFSET_KV, 77);
    const del = await h.call<TelegramStatus>("DELETE", "/api/integrations/telegram");
    expect(del.body).toMatchObject({ configured: false, status: "off" });
    expect(h.app.store.getKv(TELEGRAM_KV)).toBeNull();
    expect(h.app.store.getKv(OFFSET_KV)).toBeNull();
  });

  it("shows a locked vault that still holds the token as an error and needs it unlocked to save a token", async () => {
    await h.call("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "owner_name", password: PASSWORD });
    sealInVault(h);
    await h.call("POST", "/api/vault/lock");
    const fresh = h.newBot();
    await expect(fresh.pollOnce()).rejects.toThrow("Vault is locked");
    expect(fresh.status()).toMatchObject({ status: "error", lastError: "Vault is locked" });
    expect((await h.call("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "owner_name", password: PASSWORD })).status).toBe(423);
  });
});

describe("binding and authorization", () => {
  let code: string;
  beforeEach(async () => {
    code = await configure(h);
  });
  const others = () => h.tg.calls.filter((c) => !["getMe", "deleteWebhook", "setMyProfilePhoto"].includes(c.method));

  it("issues a one-time code: URL-safe, 144 bits, 15 minutes, stored only as a hash, never in a GET", async () => {
    expect(code).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const stored = h.app.store.getKv<TelegramConfig>(TELEGRAM_KV)!;
    expect(JSON.stringify(stored)).not.toContain(code);
    expect(stored.bindCodeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.bindExpiresAt! - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(stored.bindExpiresAt! - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    const get = await h.call<TelegramStatus>("GET", "/api/integrations/telegram");
    expect(get.raw).not.toContain(code);
    expect(get.body.bindExpiresAt).not.toBeNull();
  });

  it("gives a new bot the mascot picture, and another one when the owner picks it", async () => {
    expect(h.tg.of("setMyProfilePhoto")).toHaveLength(1);
    expect(h.bot.status().avatar).toBe("calm");
    const put = await h.call<TelegramStatus>("PUT", "/api/integrations/telegram/avatar", { avatar: "sleep", background: "light" });
    expect(put.body).toMatchObject({ avatar: "sleep", avatarBackground: "light" });
    expect(h.tg.of("setMyProfilePhoto")).toHaveLength(2);
  });

  it("reads the bot's profile, sends only what changed, and removes its picture", async () => {
    const answer = (result: unknown) => [{ status: 200, body: { ok: true, result } }];
    h.tg.next.set("getMyName", answer({ name: "Diversify" }));
    h.tg.next.set("getMyShortDescription", answer({ short_description: "Reports" }));
    h.tg.next.set("getMyDescription", answer({ description: "" }));
    const put = await h.call("PUT", "/api/integrations/telegram/profile", { name: "Diversify", about: "My reports", description: "" });
    expect(put.status).toBe(200);
    expect(h.tg.of("setMyShortDescription")).toEqual([{ short_description: "My reports" }]);
    expect(h.tg.of("setMyName")).toHaveLength(0);
    expect(h.tg.of("setMyDescription")).toHaveLength(0);
    const gone = await h.call<TelegramStatus>("DELETE", "/api/integrations/telegram/avatar");
    expect(gone.body.avatar).toBeNull();
    expect(h.tg.of("removeMyProfilePhoto")).toHaveLength(1);
  });

  it("binds an account without a username by the id the owner gave", async () => {
    const put = await h.call<TelegramSetupResult>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "123456789", password: PASSWORD });
    const fresh = put.body.bind!.code;
    await h.bot.handleUpdate(message(STRANGER, `/start ${fresh}`));
    expect(h.bot.status().boundUserId).toBeNull();
    await h.bot.handleUpdate(message({ id: 123456789 }, `/start ${fresh}`));
    expect(h.bot.status().boundUserId).toBe("123456789");
  });

  it("returns a t.me deep link with the code", async () => {
    const put = await h.call<TelegramSetupResult>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "@owner_name", password: PASSWORD });
    expect(put.body.bind!.url).toBe(`https://t.me/diversify_test_bot?start=${put.body.bind!.code}`);
  });

  it("username-only /start, wrong codes, groups and strangers bind nothing and get no reply", async () => {
    await h.bot.handleUpdate(message(OWNER, "/start"));
    await h.bot.handleUpdate(message(OWNER, "/start wrongcode_wrongcode_xyz"));
    await h.bot.handleUpdate(message(OWNER, `/start ${code}x`));
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`, "group"));
    await h.bot.handleUpdate(message(STRANGER, "/start"));
    await h.bot.handleUpdate(message(OWNER, code));
    expect(others()).toEqual([]);
    expect(h.bot.status()).toMatchObject({ status: "waiting_for_start", boundUserId: null });
  });

  it("the correct code binds once, sends the menu and an audit event; a reused code is ignored", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    expect(h.bot.status()).toMatchObject({ status: "active", boundUserId: String(OWNER.id), bindExpiresAt: null });
    expect(h.app.store.getKv<TelegramConfig>(TELEGRAM_KV)!.bindCodeHash).toBeNull();
    expect(h.tg.of("setMyCommands")[0]).toMatchObject({ scope: { type: "chat", chat_id: OWNER.id } });
    expect(h.tg.sent()[0]!.params.chat_id).toBe(OWNER.id);
    const audit = h.app.store.listEvents({ limit: 100 }).filter((e) => e.type === "telegram.audit");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.data).toMatchObject({ userId: String(OWNER.id) });
    expect(JSON.stringify(audit)).not.toContain(code);

    const before = h.tg.calls.length;
    // Same code again from another account with the owner's username: still a stranger.
    await h.bot.handleUpdate(message({ id: 9999, username: "owner_name" }, `/start ${code}`));
    await h.bot.handleUpdate(message({ id: 9999, username: "owner_name" }, "/status"));
    await h.bot.handleUpdate(message(STRANGER, "/stop"));
    await h.bot.handleUpdate(callback(STRANGER, `ks:1:${Math.floor(Date.now() / 1000).toString(36)}`));
    expect(h.tg.calls.length).toBe(before);
    expect(h.bot.status().boundUserId).toBe(String(OWNER.id));
    expect(h.app.store.getSettings().killSwitch).toBe(false);
  });

  it("an expired code binds nothing", async () => {
    const later = h.newBot({ now: () => new Date(Date.now() + 15 * 60_000 + 1000) });
    await later.handleUpdate(message(OWNER, `/start ${code}`));
    expect(later.status()).toMatchObject({ boundUserId: null, bindExpiresAt: null });
    expect(others()).toEqual([]);
  });

  it("a valid code from an account with another username binds nothing and says why", async () => {
    await h.bot.handleUpdate(message(STRANGER, `/start ${code}`));
    expect(h.bot.status().boundUserId).toBeNull();
    expect(h.tg.sent()).toHaveLength(1);
    expect(h.tg.sent()[0]!.text).toContain("@owner_name");
    // The code is not spent: the owner can still use it.
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    expect(h.bot.status().boundUserId).toBe(String(OWNER.id));
  });

  it("an install bound before bind codes keeps working without a re-bind", async () => {
    const cfg = h.app.store.getKv<TelegramConfig>(TELEGRAM_KV)!;
    const { bindCodeHash: _h, bindExpiresAt: _e, ...legacy } = cfg;
    h.app.store.setKv(TELEGRAM_KV, { ...legacy, boundUserId: String(OWNER.id) });
    expect(h.bot.status()).toMatchObject({ status: "active", boundUsername: null, bindExpiresAt: null });
    await h.bot.handleUpdate(message(OWNER, "/status"));
    // Bound before the name was kept: the panel learns it from the owner's next message.
    expect(h.bot.status().boundUsername).toBe("owner_name");
    expect(h.tg.sent().at(-1)!.text).toContain("diversify · PAPER");
    // Re-saving the same bot and owner keeps the binding and issues no code.
    const put = await h.call<TelegramSetupResult>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "owner_name", password: PASSWORD });
    expect(put.body).toMatchObject({ boundUserId: String(OWNER.id), bind: null });
  });

  it("re-bind issues a new code, keeps the old binding until it is used, then moves it", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    const res = await h.call<TelegramSetupResult>("POST", "/api/integrations/telegram/rebind", { password: PASSWORD });
    expect(res.status).toBe(200);
    const fresh = res.body.bind!.code;
    expect(fresh).not.toBe(code);
    expect(res.body).toMatchObject({ status: "active", boundUserId: String(OWNER.id) });
    expect(h.app.store.listEvents({ limit: 100 }).some((e) => e.type === "telegram.audit" && e.message === "Telegram bind link issued")).toBe(true);

    await h.bot.handleUpdate(message(OWNER, `/start ${code}`)); // the old, spent code: just a /start from the owner
    expect(h.bot.status().boundUserId).toBe(String(OWNER.id));

    const next = { id: 777, username: "owner_name" };
    await h.bot.handleUpdate(message(next, `/start ${fresh}`));
    expect(h.bot.status()).toMatchObject({ boundUserId: "777", bindExpiresAt: null });
    expect(h.tg.of("deleteMyCommands").at(-1)).toMatchObject({ scope: { chat_id: OWNER.id } });
    const before = h.tg.calls.length;
    await h.bot.handleUpdate(message(OWNER, "/status"));
    expect(h.tg.calls.length).toBe(before);
  });

  it("a session without the master password gets no bind link, by re-bind or by setting the bot up again", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    const before = h.tg.calls.length;
    const mine = { botToken: TOKEN, ownerUsername: "someone_else" };
    expect((await h.call("POST", "/api/integrations/telegram/rebind")).status).toBe(400);
    expect((await h.call("PUT", "/api/integrations/telegram", mine)).status).toBe(400);
    for (const [method, url, body] of [
      ["POST", "/api/integrations/telegram/rebind", {}],
      ["PUT", "/api/integrations/telegram", mine],
    ] as const)
      expect(await h.call(method, url, { ...body, password: "wrong password" })).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(h.bot.status()).toMatchObject({ boundUserId: String(OWNER.id), bindExpiresAt: null, ownerUsername: "owner_name" });
    // Telegram was not asked either.
    expect(h.tg.calls.length).toBe(before);
  });

  it("the bound chat is told of a new link, and the old chat when the bot leaves it", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    const told = () =>
      h.tg
        .sent()
        .filter((m) => m.params.chat_id === OWNER.id)
        .at(-1)!;
    const res = await h.call<TelegramSetupResult>("POST", "/api/integrations/telegram/rebind", { password: PASSWORD });
    await vi.waitFor(() => expect(told().text).toContain("New bind link issued"));
    expect(told().params.disable_notification).toBe(false);
    expect(told().text).not.toContain(res.body.bind!.code);

    const next = { id: 777, username: "owner_name" };
    await h.bot.handleUpdate(message(next, `/start ${res.body.bind!.code}`));
    expect(told().text).toContain("This chat is disconnected");

    // Set up again for another account, and removed: the chat that had the bot hears of both.
    const chats = () =>
      h.tg
        .sent()
        .filter((m) => m.text.includes("This chat is disconnected"))
        .map((m) => m.params.chat_id);
    const again = await h.call<TelegramSetupResult>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "owner_two", password: PASSWORD });
    expect(chats()).toEqual([OWNER.id, 777]);
    await h.bot.handleUpdate(message({ id: 888, username: "owner_two" }, `/start ${again.body.bind!.code}`));
    h.tg.next.set("sendMessage", [new Error("network down")]);
    expect((await h.call("DELETE", "/api/integrations/telegram")).status).toBe(200);
    expect(chats()).toEqual([OWNER.id, 777, 888]);
    expect(h.app.store.getKv(TELEGRAM_KV)).toBeNull();
  });

  describe("setting the bot up again while something else happens", () => {
    const setup = () =>
      h.call<{ bind: unknown; error?: string }>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername: "owner_name", password: PASSWORD });
    const stored = () => h.app.store.getKv<TelegramConfig>(TELEGRAM_KV)!;
    /** `what` happens while Telegram checks the token. */
    const during = (what: () => Promise<unknown>) => {
      const bot = h.bot as unknown as { request: (...args: unknown[]) => Promise<unknown> };
      const real = bot.request.bind(bot);
      let done = false;
      vi.spyOn(bot, "request").mockImplementation(async (...args) => {
        const answer = await real(...args);
        if (args[1] === "getMe" && !done) {
          done = true;
          await what();
        }
        return answer;
      });
    };

    it("a code used meanwhile stays used, and its account stays bound", async () => {
      await configureAndBind(h);
      const other = { id: 77, username: OWNER.username };
      const { code } = h.bot.rebind().bind;
      const halt = h.bot["halt"].bind(h.bot);
      vi.spyOn(h.bot as unknown as { halt: () => Promise<void> }, "halt").mockImplementation(async () => {
        await h.bot.handleUpdate(message(other, `/start ${code}`));
        await halt();
      });
      expect((await setup()).status).toBe(200);
      expect(stored()).toMatchObject({ boundUserId: "77", bindCodeHash: null });
    });

    it("a lock or a new master password meanwhile: nothing is saved", async () => {
      await configureAndBind(h);
      const before = stored();
      during(async () => h.app.vault.lock());
      expect(await setup()).toMatchObject({ status: 423 });
      vi.restoreAllMocks();
      await h.app.vault.unlock(PASSWORD);
      during(() => h.app.vault.changePassword(PASSWORD, "another correct horse battery staple"));
      expect(await setup()).toMatchObject({ status: 401, body: { error: "wrong_password" } });
      expect(stored()).toEqual(before);
    });
  });

  it("re-bind and setup are owner-only: no API key scope may call them", () => {
    for (const scope of ["read", "control", "admin"] as const) {
      expect(apiKeyAllowed(scope, "POST", "/api/integrations/telegram/rebind")).toBe(false);
      expect(apiKeyAllowed(scope, "PUT", "/api/integrations/telegram")).toBe(false);
    }
  });

  it("the bound account's name follows Telegram; nobody else's message changes it, and a new bot forgets it", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    expect(h.bot.status().boundUsername).toBe("owner_name");
    await h.bot.handleUpdate(message(STRANGER, "/status"));
    expect(h.bot.status().boundUsername).toBe("owner_name");
    await h.bot.handleUpdate(message({ id: OWNER.id, username: "Renamed" }, "/status"));
    expect(h.bot.status()).toMatchObject({ boundUsername: "renamed", ownerUsername: "owner_name", boundUserId: String(OWNER.id) });
    await h.bot.handleUpdate(message({ id: OWNER.id }, "/status"));
    expect(h.bot.status().boundUsername).toBeNull();
    await configure(h, "someone_new");
    expect(h.bot.status()).toMatchObject({ boundUserId: null, boundUsername: null });
  });

  it("changing the owner username keeps the binding", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    const patched = await h.call<TelegramStatus>("PATCH", "/api/integrations/telegram", { ownerUsername: "new_owner", notifications: { deposits: false } });
    expect(patched.body).toMatchObject({ ownerUsername: "new_owner", boundUserId: String(OWNER.id), boundUsername: "owner_name", status: "active" });
    expect(patched.body.notifications.deposits).toBe(false);
    expect(patched.body.notifications.batches).toBe(true);
  });

  it("emergency stop needs the confirm button, and expired buttons change nothing", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    await h.bot.handleUpdate(message(OWNER, "/stop"));
    const ask = h.tg.sent().at(-1)!;
    expect(h.app.store.getSettings().killSwitch).toBe(false);
    const buttons = (ask.params.reply_markup as { inline_keyboard: { text: string; callback_data: string; style?: string }[][] }).inline_keyboard[0]!;
    expect(buttons.map((b) => b.text)).toEqual(["Stop trading", "Cancel"]);
    expect(buttons[0]!.style).toBe("danger");

    const stale = `ks:1:${(Math.floor(Date.now() / 1000) - 3600).toString(36)}`;
    await h.bot.handleUpdate(callback(OWNER, stale));
    expect(h.app.store.getSettings().killSwitch).toBe(false);
    expect(h.tg.shown().at(-1)!.text).toContain("expired");

    await h.bot.handleUpdate(callback(OWNER, buttons[0]!.callback_data));
    expect(h.app.store.getSettings().killSwitch).toBe(true);
    expect(h.tg.of("answerCallbackQuery").length).toBe(2);
    const after = h.tg.shown().at(-1)!;
    expect(after.text).toContain("Emergency stop is ON");
    expect(buttonsIn(after.params).filter((data) => /^ks:[01]:/.test(data))).toEqual([]);

    // Repeated tap: no second change, the outcome says so.
    await h.bot.handleUpdate(callback(OWNER, buttons[0]!.callback_data));
    expect(h.tg.shown().at(-1)!.text).toContain("already");

    await h.bot.handleUpdate(message(OWNER, "/resume"));
    const resume = (h.tg.sent().at(-1)!.params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!;
    await h.bot.handleUpdate(callback(OWNER, resume.callback_data));
    expect(h.app.store.getSettings().killSwitch).toBe(false);
  });

  it("/status and /help answer the owner, unknown text gets a hint", async () => {
    await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
    await h.bot.handleUpdate(message(OWNER, "/status@diversify_test_bot"));
    expect(h.tg.sent().at(-1)!.text).toContain("diversify · PAPER");
    await h.bot.handleUpdate(message(OWNER, "/help"));
    expect(h.tg.sent().at(-1)!.text).toContain("never moves funds");
    await h.bot.handleUpdate(message(OWNER, "send all my money to 0xabc"));
    expect(h.tg.sent().at(-1)!.text).toContain("/help");
  });
});
