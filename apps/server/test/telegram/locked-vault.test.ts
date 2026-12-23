import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Strategy, StuckOperation, Wallet } from "@diversify/shared";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { TELEGRAM_KV, type TelegramBot, type TelegramConfig } from "../../src/notify/telegram.ts";
import { configureAndBind, harness, message, OWNER, PASSWORD, sealInVault, TOKEN, type Harness } from "./helpers.ts";

// The token lives outside the vault, so that after a restart with a locked vault the bot can say so.

const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const NEXT = "another correct horse battery staple";

let h: Harness;
const bots: TelegramBot[] = [];
const config = () => h.app.store.getKv<TelegramConfig>(TELEGRAM_KV)!;
const keyFile = () => join(h.app.config.dataDir, "telegram.key");
const settle = () => new Promise((r) => setTimeout(r, 60));
/** A new process: nothing in memory, the vault as it is. */
const restart = () => {
  h.bot.stop();
  for (const b of bots) b.stop();
  const bot = h.newBot();
  bots.push(bot);
  bot.start();
  return bot;
};
const lockedNews = () => h.tg.sent().filter((m) => m.text.includes("Buying waits"));
const reminders = () => h.tg.sent().filter((m) => m.text.includes("waits for the vault"));

beforeEach(async () => {
  h = await harness();
  await configureAndBind(h);
});
afterEach(async () => {
  for (const b of bots.splice(0)) b.stop();
  await h.close();
});

async function strategy(enabled = true): Promise<Strategy> {
  const w = (await h.call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Main" })).body;
  const basket = (await h.call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] })).body;
  const s = await h.call<Strategy>("POST", "/api/strategies", {
    name: "Stack",
    enabled,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.id },
  });
  expect(s.status, s.raw).toBe(200);
  return s.body;
}

describe("the bot token outside the vault", () => {
  it("is in no plain text in the database or beside its key, and a copy of the database alone can't open it", async () => {
    expect(config().sealedBy).toBe("file");
    const key = readFileSync(keyFile());
    expect(key).toHaveLength(32);
    if (process.platform !== "win32") expect(statSync(keyFile()).mode & 0o777).toBe(0o600);
    const copy = join(h.app.config.dataDir, "copy.sqlite");
    h.app.store.db.prepare("VACUUM INTO ?").run(copy);
    const bytes = readFileSync(copy);
    for (const secret of [Buffer.from(TOKEN), Buffer.from(TOKEN.split(":")[1]!), key, Buffer.from(key.toString("base64"))])
      expect(bytes.includes(secret)).toBe(false);
    const events = JSON.stringify(h.app.store.listEvents({ limit: 200 }));
    expect(events).not.toContain(TOKEN.split(":")[1]);
  });

  it("moves out of the vault at the next unlock, and the bot works as before until then", async () => {
    sealInVault(h);
    await h.call("POST", "/api/vault/lock");
    const bot = restart();
    await settle();
    expect(bot.status().lastError).toBe("Vault is locked");
    expect(config().sealedBy).toBeUndefined();
    expect((await h.call("POST", "/api/vault/unlock", { password: PASSWORD })).status).toBe(200);
    await vi.waitFor(() => expect(config().sealedBy).toBe("file"));
    expect(config()).toMatchObject({ boundUserId: String(OWNER.id), ownerUsername: "owner_name" });
    await h.call("POST", "/api/vault/lock");
    await expect(h.newBot().sendTest()).resolves.toBeUndefined();
  });

  it("stays in the vault where the key file can't be written, through a new master password too", async () => {
    sealInVault(h);
    // A directory in its place: neither read nor replaced.
    mkdirSync(keyFile());
    const bot = restart();
    await settle();
    expect(config().sealedBy).toBeUndefined();
    expect(bot.status().lastError).toBeNull();
    const before = config().sealedToken;
    expect((await h.call("POST", "/api/vault/password", { current: PASSWORD, next: NEXT })).status).toBe(200);
    await vi.waitFor(() => expect(config().sealedToken).not.toBe(before));
    await expect(h.newBot().sendTest()).resolves.toBeUndefined();
    rmSync(keyFile(), { recursive: true });
  });

  it("still in the vault, it opens after the master password is changed while locked", async () => {
    sealInVault(h);
    h.app.vault.lock();
    const bot = restart();
    expect((await h.call("POST", "/api/vault/password", { current: PASSWORD, next: NEXT })).status).toBe(200);
    await h.app.vault.unlock(NEXT);
    await expect(bot.sendTest()).resolves.toBeUndefined();
    expect(config().sealedBy).toBe("file");
  });

  it("one that can't be opened doesn't keep the master password from being changed", async () => {
    sealInVault(h);
    h.app.store.setKv(TELEGRAM_KV, { ...config(), sealedToken: Buffer.alloc(64).toString("base64") });
    h.app.vault.lock();
    expect((await h.call("POST", "/api/vault/password", { current: PASSWORD, next: NEXT })).status).toBe(200);
  });

  it.skipIf(process.platform === "win32")("a key file put back with wider rights is the owner's alone again once read", async () => {
    chmodSync(keyFile(), 0o644);
    await expect(h.newBot().sendTest()).resolves.toBeUndefined();
    expect(statSync(keyFile()).mode & 0o777).toBe(0o600);
  });

  it("a database put back in place works with its key file; without it the panel asks for the token again", async () => {
    const copy = join(h.app.config.dataDir, "copy.sqlite");
    h.app.store.db.prepare("VACUUM INTO ?").run(copy);
    const old = new DatabaseSync(copy);
    const row = old.prepare("SELECT value FROM settings WHERE key = ?").get(TELEGRAM_KV) as { value: string };
    old.close();
    // The bot is set up again meanwhile: the key stays the same one, so the older copy still opens.
    await configureAndBind(h).catch(() => undefined);
    h.app.store.setKv(TELEGRAM_KV, JSON.parse(row.value));
    await expect(h.newBot().sendTest()).resolves.toBeUndefined();

    const kept = join(h.app.config.dataDir, "kept.key");
    copyFileSync(keyFile(), kept);
    rmSync(keyFile());
    const lost = h.newBot();
    await expect(lost.sendTest()).rejects.toThrow("The saved bot token can't be decrypted. Enter it again.");
    copyFileSync(kept, keyFile());
    await expect(h.newBot().sendTest()).resolves.toBeUndefined();
  });

  it("removing the bot removes the key, and a new bot gets one of its own", async () => {
    const before = readFileSync(keyFile());
    expect((await h.call("DELETE", "/api/integrations/telegram")).status).toBe(200);
    expect(existsSync(keyFile())).toBe(false);
    await configureAndBind(h);
    expect(readFileSync(keyFile()).equals(before)).toBe(false);
    await expect(h.newBot().sendTest()).resolves.toBeUndefined();
  });
});

describe("a start with a locked vault", () => {
  const stuck = (s: Strategy): StuckOperation => ({
    id: `${s.id}:w:${mUSD}`,
    kind: "pot",
    reason: "vault_locked",
    action: "unlock_vault",
    strategyId: s.id,
    strategyName: s.name,
    walletId: s.walletId,
    chain: "mock",
    asset: mUSD,
    symbol: "mUSD",
    decimals: 6,
    amount: "50000000",
    since: new Date().toISOString(),
    txHash: null,
    detail: null,
  });
  /** What a power cut leaves: locked, with nobody having pressed "Lock". */
  const powerCut = () => h.app.vault.lock();

  it("says once that buying waits, over restarts too, and reminds once while money waits", async () => {
    const s = await strategy();
    powerCut();
    restart();
    await vi.waitFor(() => expect(lockedNews()).toHaveLength(1));
    expect(lockedNews()[0]!.params).toMatchObject({ chat_id: OWNER.id, disable_notification: false });
    restart();
    await settle();
    expect(lockedNews()).toHaveLength(1);

    // The setting for failures doesn't mute it.
    await h.call("PATCH", "/api/integrations/telegram", { notifications: { failures: false } });
    for (let i = 0; i < 3; i++) h.app.bus.log("warn", "operation.stuck", "1 operation needs the owner", { stuck: [stuck(s)] });
    await vi.waitFor(() => expect(reminders()).toHaveLength(1));
    restart();
    h.app.bus.log("warn", "operation.stuck", "1 operation needs the owner", { stuck: [stuck(s)] });
    await settle();
    expect(reminders()).toHaveLength(1);
    expect(lockedNews()).toHaveLength(1);

    // Unlocked and locked by another restart: news again.
    expect((await h.call("POST", "/api/vault/unlock", { password: PASSWORD })).status).toBe(200);
    await settle();
    powerCut();
    restart();
    await vi.waitFor(() => expect(lockedNews()).toHaveLength(2));
  });

  it("waits for the network, then says it once", async () => {
    await strategy();
    powerCut();
    h.tg.next.set("getMe", [new Error("getaddrinfo ENOTFOUND")]);
    const bot = restart();
    await settle();
    expect(lockedNews()).toHaveLength(0);
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(1);
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(1);
  });

  it("a message that did not get through is sent again, not one the owner's Telegram refuses", async () => {
    await strategy();
    powerCut();
    h.tg.next.set("sendMessage", [new Error("socket hang up")]);
    const bot = restart();
    await settle();
    const before = lockedNews().length;
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(before + 1);
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(before + 1);

    await h.app.vault.unlock(PASSWORD);
    await bot["watchLock"]();
    h.tg.next.set("sendMessage", [{ status: 403, body: { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" } }]);
    powerCut();
    await bot["watchLock"]();
    const refused = lockedNews().length;
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(refused);
  });

  it("a network down for longer than the reminder waits: still said once when it is back", async () => {
    const s = await strategy();
    powerCut();
    h.tg.next.set("getMe", [new Error("getaddrinfo ENOTFOUND")]);
    const bot = restart();
    await settle();
    h.tg.next.set("sendMessage", [new Error("getaddrinfo ENOTFOUND")]);
    h.app.bus.log("warn", "operation.stuck", "1 operation needs the owner", { stuck: [stuck(s)] });
    await settle();
    h.tg.next.delete("sendMessage");
    const before = lockedNews().length;
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(before + 1);
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(before + 1);
  });

  it("says nothing while no strategy is on or the vault is open, and a lock by hand is told once, as a lock", async () => {
    const s = await strategy(false);
    restart();
    await settle();
    powerCut();
    restart();
    await settle();
    expect(lockedNews()).toHaveLength(0);
    await h.app.vault.unlock(PASSWORD);
    h.app.store.setStrategyEnabled(s.id, true);
    const bot = restart();
    await h.call("POST", "/api/vault/lock");
    await vi.waitFor(() => expect(h.tg.sent().filter((m) => m.text.includes("Vault locked"))).toHaveLength(1));
    await bot["watchLock"]();
    expect(lockedNews()).toHaveLength(0);
  });

  it("answers the same commands as with an open vault, and nothing that is sent to it unlocks", async () => {
    await strategy();
    const answers = async () => {
      const from = h.tg.sent().length;
      for (const text of ["/help", "/unlock", `/unlock ${PASSWORD}`, PASSWORD]) await h.bot.handleUpdate(message(OWNER, text));
      return (
        h.tg
          .sent()
          .slice(from)
          // The answer itself: the home screen under it does change, it says that buying waits.
          .map((m) => m.text.split("\n")[0])
      );
    };
    const open = await answers();
    powerCut();
    expect(await answers()).toEqual(open);
    expect(h.app.vault.unlocked).toBe(false);
  });
});
