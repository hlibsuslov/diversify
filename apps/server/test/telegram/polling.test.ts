import { setTimeout as pause } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OFFSET_KV } from "../../src/notify/telegram.ts";
import { configureAndBind, harness, message, OWNER, STRANGER, type Harness } from "./helpers.ts";

let h: Harness;
beforeEach(async () => {
  h = await harness();
  await configureAndBind(h);
});
afterEach(async () => {
  await h.close();
});

describe("long polling", () => {
  it("persists the offset so a restarted bot doesn't replay updates", async () => {
    const a = message(STRANGER, "/start");
    const b = message(OWNER, "/help");
    h.tg.updates.push([a, b]);
    expect(await h.bot.pollOnce()).toBe(2);
    expect(h.tg.of("getUpdates")[0]).toMatchObject({ offset: 0, timeout: 50, allowed_updates: ["message", "callback_query"] });
    expect(h.app.store.getKv(OFFSET_KV)).toBe(b.update_id + 1);
    expect(h.tg.sent().filter((s) => s.text.includes("What this bot does"))).toHaveLength(1);

    const restarted = h.newBot();
    h.tg.updates.push([]);
    await restarted.pollOnce();
    expect(h.tg.of("getUpdates").at(-1)).toMatchObject({ offset: b.update_id + 1 });
  });

  it("start() polls in the background and stop() ends the long poll cleanly", async () => {
    h.tg.updates.push([message(OWNER, "/help")]);
    h.bot.start();
    await vi.waitFor(() => expect(h.tg.sent().some((s) => s.text.includes("What this bot does"))).toBe(true));
    await vi.waitFor(() => expect(h.tg.of("getUpdates").length).toBeGreaterThanOrEqual(2)); // now parked in a long poll
    h.bot.stop();
    const calls = h.tg.of("getUpdates").length;
    await new Promise((r) => setTimeout(r, 50));
    expect(h.tg.of("getUpdates").length).toBe(calls);
    expect(h.tg.of("deleteWebhook")).toHaveLength(1);
  });
});

describe("a connection that hangs or fails", () => {
  it("a message Telegram never answers is given up, so the next one goes out", async () => {
    const answered: string[] = [];
    const bot = h.newBot({
      callTimeoutMs: 30,
      fetch: (async (url: string, init?: RequestInit) => {
        if (answered.length || !String(url).endsWith("/sendPhoto")) return h.tg.fetch(url, init);
        answered.push("never");
        return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("timed out"))));
      }) as typeof fetch,
    });
    const before = h.tg.sent().length;
    await expect(bot.handleUpdate(message(OWNER, "/help"))).rejects.toThrow("timed out");
    await bot.handleUpdate(message(OWNER, "/help"));
    expect(h.tg.sent().length - before).toBe(1);
  });

  it("removing the bot doesn't wait out the pause after a failed poll", async () => {
    let paused = false;
    const bot = h.newBot({
      sleep: () => {
        paused = true;
        return new Promise<void>(() => undefined);
      },
    });
    h.app.telegram = bot;
    h.tg.next.set("getUpdates", [{ status: 409, body: { ok: false, error_code: 409, description: "Conflict" } }]);
    bot.start();
    await vi.waitFor(() => expect(paused).toBe(true));
    const removed = h.call("DELETE", "/api/integrations/telegram").then((r) => r.status);
    expect(await Promise.race([removed, pause(1000, "still waiting")])).toBe(200);
  });
});

describe("rate limits", () => {
  it("waits retry_after on 429 and then delivers once", async () => {
    h.tg.next.set("sendPhoto", [
      { status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests: retry after 3", parameters: { retry_after: 3 } } },
    ]);
    const before = h.tg.sent().length;
    await h.bot.handleUpdate(message(OWNER, "/help"));
    expect(h.sleeps).toContain(3000);
    expect(h.tg.sent().length - before).toBe(2); // the refused attempt and the delivered one
  });

  it("does not repeat a send whose outcome is unknown", async () => {
    h.tg.next.set("sendPhoto", [new Error("socket hang up")]);
    const before = h.tg.sent().length;
    await expect(h.bot.handleUpdate(message(OWNER, "/help"))).rejects.toThrow("socket hang up");
    expect(h.tg.sent().length - before).toBe(1);
  });

  it("spaces messages at least minIntervalMs apart", async () => {
    const bot = h.newBot({ minIntervalMs: 1000 });
    await bot.handleUpdate(message(OWNER, "/help"));
    await bot.handleUpdate(message(OWNER, "/help"));
    expect(h.sleeps.some((ms) => ms > 900 && ms <= 1000)).toBe(true);
  });
});
