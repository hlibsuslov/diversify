import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  BooksMismatch,
  CHAINS,
  explorerUrl,
  formatUnits,
  NATIVE,
  type OwnerQuestionCreate,
  StuckOperation,
  type StreamEvent,
  type TelegramBind,
  type TelegramAvatar,
  type TelegramAvatarBackground,
  type TelegramNotifications,
  type TelegramProfile,
  type TelegramStatus,
} from "@diversify/shared";
import { z } from "zod";
import type { Config } from "../config.ts";
import { getBridgeOp } from "../db/bridge-store.ts";
import type { ExecutionRow } from "../db/store.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import type { EventBus } from "../db/events.ts";
import { mismatchKey, stuckKey, TOLD_BY_ITSELF } from "../engine/books.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { pickUpMissed, switchOn } from "../engine/switch-on.ts";
import type { DepositMonitor } from "../engine/monitor.ts";
import { VaultError, VaultLockedError } from "../vault/vault.ts";
import { forgetBotKey, openBotToken, sealBotToken } from "./bot-token.ts";
import { OwnerQuestions, type StoredQuestion } from "./owner-questions.ts";
import { BotChat, CHAT_KV, TelegramApiError, type Sent } from "./telegram-chat.ts";
import {
  bindLinkIssuedMessage,
  bindWrongAccountMessage,
  booksMismatchMessage,
  bridgeRecoveryMessage,
  buyingWaitsMessage,
  CB,
  chatUnboundMessage,
  failuresMessage,
  keyFundMessage,
  keySendMessage,
  killSwitchMessage,
  laneProposalMessage,
  lateDepositMessage,
  lowGasMessage,
  noticeLostMessage,
  resolved,
  shortAddress,
  remoteKeyMessage,
  signInWalletMessage,
  stuckMessage,
  testMessage,
  uncheckedRangeMessage,
  unexplainedMessage,
  vaultLockedMessage,
  type OutMessage,
} from "./telegram-format.ts";
import {
  COMMANDS,
  helpScreen,
  isReportSwitch,
  killScreen,
  outcome,
  questionClosed,
  questionMessage,
  REPORT_SWITCHES,
  reportsScreen,
  toggleScreen,
  withNotice,
  type Screen,
} from "./telegram-screens.ts";
import { BotViews, failureReason, liveTx, transferReason, type ViewDeps } from "./telegram-views.ts";

export { TelegramApiError } from "./telegram-chat.ts";

/**
 * Reporting and control bot for exactly one person, over Bot API long polling (no webhook, no SDK).
 *
 * Trust model: the token lives sealed in the database (kv "telegram") under a key file of its own (bot-token.ts), not in the vault, so the
 * bot can say that the vault is locked; decrypted, only in this process's memory. Binding needs a one-time code the owner gets in the admin panel (random, 15 min, single
 * use, stored only as a hash): a private-chat /start carrying it binds that user id. @ownerUsername is an
 * extra check, never enough on its own. From then on only updates from the bound id are handled (plus a
 * fresh code during a re-bind) and everything else is dropped without a reply, so the bot can't be probed. The bot never moves funds, shows keys or enables live mode: its only writes are the
 * emergency stop, strategy on/off (the same surface a "control" API key has), which reports it sends, and the owner's answer to an
 * agent's question, which allows nothing by itself.
 *
 * It keeps the chat short: a panel edited in place, one card a day with everything that happened, and a message of its own only for what
 * needs the owner (telegram-chat.ts). What is shown is read in telegram-views.ts and worded in telegram-screens.ts and telegram-format.ts.
 */

export const TELEGRAM_KV = "telegram";
export const OFFSET_KV = "telegram.offset";
const SUMMARY_KV = "telegram.summaryDay";
/** Whether the owner knows of the locked vault, and was reminded: one of each while it stays locked, over restarts too. */
const LOCK_KV = "telegram.vaultLock";
/** Of a token still sealed in the vault, as versions before the key file kept it. */
const TOKEN_AAD = "telegram:bot-token";
const API_BASE = "https://api.telegram.org";
const POLL_TIMEOUT_S = 50;
const CONFIRM_TTL_S = 10 * 60;
const LOW_GAS_COOLDOWN_MS = 12 * 3600_000;
const MAX_429_RETRIES = 3;
/** A longer wait is not sat out: the call fails and says so (a bot's name can only be changed now and then, and the wait is hours). */
const MAX_429_WAIT_S = 60;
const BIND_TTL_MS = 15 * 60_000;
/** 144 bits, base64url: 24 chars, inside Telegram's 64-char [A-Za-z0-9_-] start parameter. */
const BIND_CODE_BYTES = 18;
const LOCKED = "Vault is locked";
const TELL_TIMEOUT_MS = 10_000;
/** One call without a limit of its own. Messages go out one by one: an answer that never comes would hold every later alert (Node waits 5 min). */
const CALL_TIMEOUT_MS = 15_000;
const DAY = "day";
const DAY_MS = 86_400_000;

export interface TelegramConfig {
  sealedToken: string;
  /** What `sealedToken` is sealed with; absent: the vault, until it is next unlocked. */
  sealedBy?: "file";
  ownerUsername: string;
  boundUserId: string | null;
  /** Shown in the panel, never checked; absent in configs bound before it was kept, until that account next writes. */
  boundUsername?: string | null;
  botUsername: string | null;
  notifications: TelegramNotifications;
  /** The mascot picture last given to this bot. */
  avatar?: TelegramAvatar | null;
  avatarBackground?: TelegramAvatarBackground;
  /** sha256 (hex) of the pending one-time bind code; absent in configs saved before bind codes. */
  bindCodeHash?: string | null;
  /** Epoch ms. */
  bindExpiresAt?: number | null;
}

export const DEFAULT_NOTIFICATIONS: TelegramNotifications = {
  deposits: true,
  batches: true,
  confirmations: true,
  failures: true,
  lowGas: true,
  dailySummary: true,
  dailySummaryAtUtc: "09:00",
};

export interface TelegramDeps extends ViewDeps {
  config: Pick<Config, "allowLive" | "dataDir">;
  bus: EventBus;
  monitor: DepositMonitor;
}

export interface TelegramOptions {
  fetch?: typeof fetch;
  apiBase?: string;
  /** Gap between outgoing messages (Telegram allows about one per second in a chat). */
  minIntervalMs?: number;
  /** How long related events wait to be merged into one message. */
  burstMs?: number;
  /** How long one call may take (three times as long with a picture). */
  callTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

interface TgUser {
  id: number;
  is_bot?: boolean;
  username?: string;
}
interface TgChat {
  id: number;
  type: string;
}
interface TgMessage {
  message_id: number;
  /** Unix seconds; 0 for one too old for the bot to read. */
  date?: number;
  from?: TgUser;
  chat: TgChat;
  text?: string;
}
interface TgCallback {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

interface Burst {
  ids: Set<string>;
  timer: NodeJS.Timeout | null;
  firstAt: number;
  run: (ids: string[]) => Promise<void>;
}

export function normalizeUsername(u: string): string {
  return u.trim().replace(/^@/, "").toLowerCase();
}

/** The account the owner named: by its username, or by its id when it has none (a username never starts with a digit). */
function isOwner(named: string, from: { id: number; username?: string }): boolean {
  return /^\d+$/.test(named) ? String(from.id) === named : from.username !== undefined && normalizeUsername(from.username) === named;
}

function hashBindCode(code: string): Buffer {
  return createHash("sha256").update(code, "utf8").digest();
}

/** The day a moment belongs to, for the day's card: days begin at the time the owner chose for the summary. */
export function dayOf(now: Date, startsAtUtc: string): { day: string; since: Date } {
  const [h, m] = startsAtUtc.split(":").map(Number) as [number, number];
  const start = new Date(now);
  start.setUTCHours(h, m, 0, 0);
  if (start > now) start.setTime(start.getTime() - DAY_MS);
  return { day: start.toISOString().slice(0, 10), since: start };
}

export class TelegramBot {
  readonly questions: OwnerQuestions;
  private views: BotViews;
  private chat: BotChat;
  private deps: TelegramDeps;
  private fetchImpl: typeof fetch;
  private apiBase: string;
  private minIntervalMs: number;
  private burstMs: number;
  private callTimeoutMs: number;
  private sleep: (ms: number) => Promise<void>;
  private now: () => Date;

  private token: string | null = null;
  private started = false;
  private polling = false;
  private lastError: string | null = null;
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  /** Ends the polling loop's wait after a failure. */
  private wakeLoop: (() => void) | null = null;
  private unsubscribe: (() => void) | null = null;
  private timers: NodeJS.Timeout[] = [];
  private outbox: Promise<unknown> = Promise.resolve();
  private lastSendAt = 0;
  private bursts = new Map<string, Burst>();
  private lowGasAt = new Map<string, number>();
  private tellingLock = false;
  private dayRun: Promise<void> = Promise.resolve();

  constructor(deps: TelegramDeps, opts: TelegramOptions = {}) {
    this.deps = deps;
    this.fetchImpl = opts.fetch ?? ((...args) => fetch(...args));
    this.apiBase = opts.apiBase ?? API_BASE;
    this.minIntervalMs = opts.minIntervalMs ?? 1100;
    this.burstMs = opts.burstMs ?? 3000;
    this.callTimeoutMs = opts.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => new Date());
    this.questions = new OwnerQuestions(deps.store);
    this.views = new BotViews(deps, () => this.now());
    this.chat = new BotChat({
      store: deps.store,
      now: () => this.now(),
      bound: () => this.config()?.boundUserId ?? null,
      picture: () => this.views.picture(),
      api: (method, params, o = {}) => {
        // Looked at again when its turn comes: what waited in the queue must not reach an account the bot has left.
        const run = async () => {
          if (!o.unbound && String(params.chat_id) !== this.config()?.boundUserId) throw new Error("This chat is no longer bound");
          return this.call<never>(method, params, o.signal, o.file);
        };
        return o.paced ? this.enqueue(run) : run();
      },
    });
    deps.vault.resealOther = (reseal) => {
      const cfg = this.config();
      if (!cfg || cfg.sealedBy === "file") return;
      try {
        const sealedToken = reseal(Buffer.from(cfg.sealedToken, "base64"), TOKEN_AAD).toString("base64");
        deps.store.setKv(TELEGRAM_KV, { ...cfg, sealedToken } satisfies TelegramConfig);
      } catch {
        // It could not be opened before either (loadToken says so), and must not keep the owner from a new password.
      }
    };
  }

  // ================================================================== configuration

  config(): TelegramConfig | null {
    return this.deps.store.getKv<TelegramConfig>(TELEGRAM_KV);
  }

  status(): TelegramStatus {
    const cfg = this.config();
    if (!cfg)
      return {
        configured: false,
        botUsername: null,
        ownerUsername: null,
        status: "off",
        boundUserId: null,
        boundUsername: null,
        bindExpiresAt: null,
        lastError: null,
        notifications: { ...DEFAULT_NOTIFICATIONS },
        avatar: null,
        avatarBackground: "dark",
      };
    const pending = this.pendingBind(cfg);
    return {
      configured: true,
      botUsername: cfg.botUsername,
      ownerUsername: cfg.ownerUsername,
      status: this.lastError ? "error" : cfg.boundUserId ? "active" : "waiting_for_start",
      boundUserId: cfg.boundUserId,
      boundUsername: cfg.boundUsername ?? null,
      bindExpiresAt: pending ? new Date(pending.expiresAt).toISOString() : null,
      lastError: this.lastError,
      notifications: { ...DEFAULT_NOTIFICATIONS, ...cfg.notifications },
      avatar: cfg.avatar ?? null,
      avatarBackground: cfg.avatarBackground ?? "dark",
    };
  }

  /** Checks the token with getMe, seals it (throws VaultLockedError while the vault is locked) and restarts polling. */
  async setup(input: {
    botToken: string;
    ownerUsername: string;
    notifications?: Partial<TelegramNotifications>;
  }): Promise<TelegramStatus & { bind: TelegramBind | null }> {
    const { vault } = this.deps;
    if (!vault.unlocked) throw new VaultLockedError();
    const confirmedBy = vault.passwordId;
    const me = await this.request<{ username?: string; is_bot: boolean }>(input.botToken, "getMe", {});
    const owner = normalizeUsername(input.ownerUsername);
    const botUsername = me.username ?? null;
    const keeps = (cfg: TelegramConfig | null) => cfg !== null && cfg.botUsername === botUsername && cfg.ownerUsername === owner && cfg.boundUserId !== null;
    await this.halt();
    // The password was asked for this change, so a lock or a new password meanwhile takes it back.
    const assertConfirmed = () => {
      if (!vault.unlocked) throw new VaultLockedError();
      if (vault.passwordId !== confirmedBy) throw new VaultError("wrong_password", "The master password was changed meanwhile. Try again with the new one.");
    };
    assertConfirmed();
    // Told by the bot that chat knows, before its token is replaced.
    const old = this.config();
    if (!keeps(old)) await this.tellUnbound(old?.boundUserId ?? null);
    assertConfirmed();
    // Read only now, with nothing to wait for until it is written: a bind code used meanwhile must not come back.
    const prev = this.config();
    const sameBot = prev !== null && prev.botUsername === botUsername;
    const keepBinding = keeps(prev);
    // Not bound (new bot, new owner or never bound): a fresh one-time code is the only way in.
    const fresh = keepBinding ? null : this.newBindCode();
    const sealed = this.sealToken(input.botToken);
    this.deps.store.transaction(() => {
      this.deps.store.setKv(TELEGRAM_KV, {
        ...sealed,
        ownerUsername: owner,
        botUsername,
        boundUserId: keepBinding ? prev!.boundUserId : null,
        boundUsername: keepBinding ? (prev!.boundUsername ?? null) : null,
        bindCodeHash: fresh ? fresh.hash : (prev?.bindCodeHash ?? null),
        bindExpiresAt: fresh ? fresh.expiresAt : (prev?.bindExpiresAt ?? null),
        notifications: { ...DEFAULT_NOTIFICATIONS, ...prev?.notifications, ...input.notifications },
        avatar: sameBot ? (prev.avatar ?? null) : null,
        avatarBackground: sameBot ? prev.avatarBackground : undefined,
      } satisfies TelegramConfig);
      // Update ids belong to a bot: a different bot starts from its own queue.
      if (!sameBot) this.deps.store.setKv(OFFSET_KV, 0);
      // So do message ids.
      if (!sameBot) this.deps.store.setKv(CHAT_KV, null);
      if (!keepBinding) this.questions.abandon();
    });
    this.token = input.botToken;
    this.lastError = null;
    this.deps.bus.log("info", "telegram", `Telegram bot @${botUsername ?? "?"} configured for @${owner}`);
    this.ensurePolling();
    // A new bot gets the mascot. Its picture is not worth failing the setup over.
    if (!sameBot) await this.setAvatar("calm", "dark").catch((err) => this.warn(`Bot picture not set: ${this.clean(err)}`));
    return { ...this.status(), bind: fresh ? this.bindView(fresh.code, fresh.expiresAt, botUsername) : null };
  }

  /**
   * Issues a new one-time bind code (replacing any pending one). An existing binding stays until the
   * code is redeemed, so a re-bind never leaves the owner without reports.
   */
  rebind(): TelegramStatus & { bind: TelegramBind } {
    const cfg = this.config();
    if (!cfg) throw new Error("Telegram is not configured");
    const fresh = this.newBindCode();
    this.deps.store.setKv(TELEGRAM_KV, { ...cfg, bindCodeHash: fresh.hash, bindExpiresAt: fresh.expiresAt } satisfies TelegramConfig);
    // The chat bound now hears of it while it can still stop trading.
    if (cfg.boundUserId) void this.notify(bindLinkIssuedMessage(this.now()));
    return { ...this.status(), bind: this.bindView(fresh.code, fresh.expiresAt, cfg.botUsername) };
  }

  /** The chat that loses the bot is told so. Best effort: a blocked bot or no network must not keep the binding. */
  private async tellUnbound(chat: string | null): Promise<void> {
    if (!chat || !(await this.loadToken())) return;
    await this.chat.send(chat, chatUnboundMessage(this.now()), { signal: AbortSignal.timeout(TELL_TIMEOUT_MS), unbound: true }).catch(() => undefined);
  }

  private newBindCode(): { code: string; hash: string; expiresAt: number } {
    const code = randomBytes(BIND_CODE_BYTES).toString("base64url");
    return { code, hash: hashBindCode(code).toString("hex"), expiresAt: this.now().getTime() + BIND_TTL_MS };
  }

  private bindView(code: string, expiresAt: number, botUsername: string | null): TelegramBind {
    return { code, url: botUsername ? `https://t.me/${botUsername}?start=${code}` : null, expiresAt: new Date(expiresAt).toISOString() };
  }

  private pendingBind(cfg: TelegramConfig): { hash: Buffer; expiresAt: number } | null {
    if (!cfg.bindCodeHash || !cfg.bindExpiresAt || cfg.bindExpiresAt <= this.now().getTime()) return null;
    return { hash: Buffer.from(cfg.bindCodeHash, "hex"), expiresAt: cfg.bindExpiresAt };
  }

  /** The username is only a hint for the next bind: changing it keeps the current binding. */
  async patch(p: { ownerUsername?: string; notifications?: Partial<TelegramNotifications> }): Promise<TelegramStatus> {
    const cfg = this.config();
    if (!cfg) throw new Error("Telegram is not configured");
    const next: TelegramConfig = { ...cfg, notifications: { ...DEFAULT_NOTIFICATIONS, ...cfg.notifications, ...p.notifications } };
    if (p.ownerUsername !== undefined && normalizeUsername(p.ownerUsername) !== cfg.ownerUsername) {
      next.ownerUsername = normalizeUsername(p.ownerUsername);
      this.deps.bus.log("info", "telegram", `Telegram owner username set to @${next.ownerUsername}`);
    }
    this.deps.store.setKv(TELEGRAM_KV, next);
    return this.status();
  }

  /** Gives the bot one of the mascot pictures as its profile photo. */
  async setAvatar(avatar: TelegramAvatar, background: TelegramAvatarBackground): Promise<TelegramStatus> {
    const file = background === "light" ? `${avatar}-light` : avatar;
    const jpeg = await readFile(new URL(`./avatars/${file}.jpg`, import.meta.url));
    await this.call("setMyProfilePhoto", { photo: { type: "static", photo: "attach://picture" } }, undefined, jpeg);
    // Read after the upload: what changed meanwhile must stay.
    const cfg = this.config();
    if (cfg) this.deps.store.setKv(TELEGRAM_KV, { ...cfg, avatar, avatarBackground: background } satisfies TelegramConfig);
    return this.status();
  }

  async removeAvatar(): Promise<TelegramStatus> {
    await this.call("removeMyProfilePhoto", {});
    const cfg = this.config();
    if (cfg) this.deps.store.setKv(TELEGRAM_KV, { ...cfg, avatar: null } satisfies TelegramConfig);
    return this.status();
  }

  async profile(): Promise<TelegramProfile> {
    const [name, about, description] = await Promise.all([
      this.call<{ name: string }>("getMyName", {}),
      this.call<{ short_description: string }>("getMyShortDescription", {}),
      this.call<{ description: string }>("getMyDescription", {}),
    ]);
    return { name: name.name, about: about.short_description, description: description.description };
  }

  /** Sends only what differs: Telegram counts every change against a limit of its own. */
  async setProfile(next: TelegramProfile): Promise<TelegramProfile> {
    const now = await this.profile();
    if (next.name !== now.name) await this.call("setMyName", { name: next.name });
    if (next.about !== now.about) await this.call("setMyShortDescription", { short_description: next.about });
    if (next.description !== now.description) await this.call("setMyDescription", { description: next.description });
    return next;
  }

  /** Forgets the token and the binding and stops polling. */
  async remove(): Promise<TelegramStatus> {
    const cfg = this.config();
    await this.tellUnbound(cfg?.boundUserId ?? null);
    if (cfg?.boundUserId && this.token)
      await this.call("deleteMyCommands", { scope: { type: "chat", chat_id: Number(cfg.boundUserId) } }).catch(() => undefined);
    await this.halt();
    this.token = null;
    this.lastError = null;
    for (const b of this.bursts.values()) if (b.timer) clearTimeout(b.timer);
    this.bursts.clear();
    this.deps.store.transaction(() => {
      this.deps.store.db.prepare("DELETE FROM settings WHERE key IN (?, ?, ?, ?, ?)").run(TELEGRAM_KV, OFFSET_KV, SUMMARY_KV, LOCK_KV, CHAT_KV);
      this.questions.abandon();
    });
    forgetBotKey(this.deps.config.dataDir);
    this.deps.bus.log("warn", "telegram", "Telegram bot removed");
    return this.status();
  }

  /** Throws "not_bound" when nobody has pressed Start yet. */
  async sendTest(): Promise<void> {
    const cfg = this.config();
    if (!cfg?.boundUserId) throw new Error("not_bound");
    if (!(await this.loadToken())) throw new Error(this.lastError ?? "Bot token unavailable");
    await this.chat.send(cfg.boundUserId, testMessage(this.now()));
  }

  // ================================================================== lifecycle

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribe = this.deps.bus.subscribe((e) => void this.onStream(e).catch((err) => this.warn(`Notification failed: ${this.clean(err)}`)));
    // Retries a locked vault or a failed start, checks the daily summary time, closes what is settled, watches gas.
    this.timers.push(
      setInterval(() => {
        this.ensurePolling();
        void this.watchLock();
      }, 15_000),
    );
    this.timers.push(setInterval(() => void this.maybeDailySummary().catch((err) => this.warn(`Daily summary failed: ${this.clean(err)}`)), 60_000));
    this.timers.push(setInterval(() => void this.settle().catch((err) => this.warn(`Settled alerts not closed: ${this.clean(err)}`)), 60_000));
    this.timers.push(setInterval(() => void withRpcPriority(2, () => this.checkGasAll()).catch(() => undefined), 3600_000));
    this.ensurePolling();
    void this.watchLock();
  }

  stop(): void {
    this.started = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const b of this.bursts.values()) if (b.timer) clearTimeout(b.timer);
    this.bursts.clear();
    this.polling = false;
    this.abort?.abort();
    this.wakeLoop?.();
    this.token = null;
  }

  private async halt(): Promise<void> {
    this.polling = false;
    this.abort?.abort();
    this.wakeLoop?.();
    await this.loop?.catch(() => undefined);
    this.loop = null;
  }

  private ensurePolling(): void {
    if (!this.started || this.polling || !this.config()) return;
    void this.loadToken().then((ok) => {
      if (!ok || !this.started || this.polling) return;
      this.polling = true;
      this.loop = this.runLoop();
    });
  }

  /** Decrypts the token once per process. One still sealed in the vault needs it unlocked, and moves out of it then. */
  private async loadToken(): Promise<boolean> {
    if (this.token) return true;
    const cfg = this.config();
    if (!cfg) return false;
    if (cfg.sealedBy !== "file" && !this.deps.vault.unlocked) {
      this.lastError = LOCKED;
      return false;
    }
    try {
      const token =
        cfg.sealedBy === "file"
          ? openBotToken(this.deps.config.dataDir, cfg.sealedToken)
          : await this.deps.vault.withSecret(Buffer.from(cfg.sealedToken, "base64"), TOKEN_AAD, (s) => Buffer.from(s).toString("utf8"));
      // Another token was saved, or this one removed, while it was decrypted.
      if (this.config()?.sealedToken !== cfg.sealedToken) return await this.loadToken();
      this.token = token;
      this.moveToken();
      if (this.lastError === LOCKED) this.lastError = null;
      return true;
    } catch {
      this.lastError = "The saved bot token can't be decrypted. Enter it again.";
      return false;
    }
  }

  /** Under the key file; where that can't be written, in the vault as before. */
  private sealToken(token: string): Pick<TelegramConfig, "sealedToken" | "sealedBy"> {
    const { config, vault, bus } = this.deps;
    try {
      return { sealedToken: sealBotToken(config.dataDir, token), sealedBy: "file" };
    } catch (err) {
      const why = this.clean(err, token);
      bus.logThrottled("telegram.key", 24 * 3600_000, "warn", "telegram", `The bot token stays in the vault, so the bot is silent while it is locked: ${why}`);
      return { sealedToken: vault.encrypt(Buffer.from(token, "utf8"), TOKEN_AAD).toString("base64") };
    }
  }

  /** Takes the token in use out of the vault. While it can't leave, this re-seals it there: a new master password doesn't. */
  private moveToken(): void {
    const cfg = this.config();
    if (!cfg || !this.token || cfg.sealedBy === "file" || !this.deps.vault.unlocked) return;
    const { sealedBy: _, ...rest } = cfg;
    this.deps.store.setKv(TELEGRAM_KV, { ...rest, ...this.sealToken(this.token) } satisfies TelegramConfig);
  }

  /**
   * Says once that the vault is locked while a strategy buys: after a restart nobody pressed "Lock". Tried again until Telegram answers
   * (after a power cut the network comes back later than the server), and again when it didn't get through: told twice is better than not
   * at all. One that Telegram refuses is not repeated.
   */
  private async watchLock(): Promise<void> {
    const { store, vault } = this.deps;
    if (vault.unlocked) {
      if (store.getKv(LOCK_KV) !== null) store.setKv(LOCK_KV, null);
      return this.closeAlert("vault", resolved.vault);
    }
    const chat = this.config()?.boundUserId;
    if (!chat || !vault.initialized || this.tellingLock || store.getKv(LOCK_KV) !== null || !this.views.buysWait()) return;
    this.tellingLock = true;
    try {
      await this.call("getMe", {}, AbortSignal.timeout(TELL_TIMEOUT_MS));
      if (vault.unlocked || !this.started || store.getKv(LOCK_KV) !== null) return;
      await this.chat.alert(chat, "vault", buyingWaitsMessage(this.now())).catch((err: unknown) => {
        const refused = err instanceof TelegramApiError && err.code >= 400 && err.code < 500 && err.code !== 429;
        if (!refused) throw err;
        this.warn(`Notification not delivered: ${this.clean(err)}`);
      });
      if (this.started && !vault.unlocked && store.getKv(LOCK_KV) === null) store.setKv(LOCK_KV, { reminded: false });
    } catch (err) {
      if (this.lastError !== LOCKED)
        this.deps.bus.logThrottled("telegram.lock", 3600_000, "warn", "telegram", `Notification not delivered: ${this.clean(err)}`);
    } finally {
      this.tellingLock = false;
    }
  }

  private async runLoop(): Promise<void> {
    let backoff = 2000;
    const cfg = this.config();
    if (cfg?.boundUserId) await this.setCommands(cfg.boundUserId);
    // getUpdates refuses to work while a webhook is set.
    await this.call("deleteWebhook", { drop_pending_updates: false }).catch(() => undefined);
    while (this.polling) {
      try {
        await this.pollOnce();
        if (this.lastError) this.lastError = null;
        backoff = 2000;
      } catch (err) {
        if (!this.polling) break;
        if (err instanceof TelegramApiError && err.code === 401) {
          this.lastError = "Telegram rejected the bot token. Enter a new one.";
          this.token = null;
          this.polling = false;
          this.deps.bus.log("error", "telegram", this.lastError);
          break;
        }
        this.lastError =
          err instanceof TelegramApiError && err.code === 409
            ? "Another program is reading this bot's updates (webhook or a second server)."
            : `Polling failed: ${this.clean(err)}`;
        this.deps.bus.logThrottled("telegram.poll", 300_000, "warn", "telegram", this.lastError);
        // Cut short by halt(): a new token or an unlink doesn't wait the backoff out.
        await Promise.race([this.sleep(backoff), new Promise<void>((resolve) => (this.wakeLoop = resolve))]);
        backoff = Math.min(60_000, backoff * 2);
      }
    }
  }

  /** One long-poll round. The offset is saved before each update is handled, so a restart never replays it. */
  async pollOnce(): Promise<number> {
    if (!(await this.loadToken())) throw new Error(this.lastError ?? "Bot token unavailable");
    const offset = this.deps.store.getKv<number>(OFFSET_KV) ?? 0;
    this.abort = new AbortController();
    const updates = await this.call<TgUpdate[]>(
      "getUpdates",
      {
        offset,
        timeout: POLL_TIMEOUT_S,
        allowed_updates: ["message", "callback_query"],
      },
      AbortSignal.any([this.abort.signal, AbortSignal.timeout((POLL_TIMEOUT_S + 15) * 1000)]),
    );
    for (const u of updates) {
      this.deps.store.setKv(OFFSET_KV, u.update_id + 1);
      try {
        await this.handleUpdate(u);
      } catch (err) {
        this.warn(`Update ${u.update_id} failed: ${this.clean(err)}`);
      }
    }
    return updates.length;
  }

  // ================================================================== inbound

  async handleUpdate(u: TgUpdate): Promise<void> {
    const cfg = this.config();
    if (!cfg) return;
    const from = u.message?.from ?? u.callback_query?.from;
    if (!from || from.is_bot) return;

    // Binding (first or re-bind): a private /start carrying the pending one-time code, nothing less.
    const m0 = u.message;
    if (m0 && m0.chat.type === "private" && isCommand(m0.text, "start") && (await this.tryBind(cfg, from, startPayload(m0.text)))) return;

    // Strangers, groups and channels get nothing back, not even an error.
    if (!cfg.boundUserId || String(from.id) !== cfg.boundUserId) return;
    this.keepUsername(from);
    if (u.callback_query) return this.onCallback(u.callback_query, cfg.boundUserId);
    const m = u.message;
    if (!m || m.chat.type !== "private") return;
    await this.onCommand(commandOf(m.text), cfg.boundUserId, this.sentAt(m));
  }

  /** The bound account may rename itself: the panel shows the name it writes under now. */
  private keepUsername(from: TgUser): void {
    const cfg = this.config();
    const boundUsername = from.username ? normalizeUsername(from.username) : null;
    if (!cfg || cfg.boundUserId !== String(from.id) || (cfg.boundUsername ?? null) === boundUsername) return;
    this.deps.store.setKv(TELEGRAM_KV, { ...cfg, boundUsername } satisfies TelegramConfig);
  }

  /** True when the update was a valid bind attempt and has been answered. Wrong, expired or used codes: false, silently. */
  private async tryBind(cfg: TelegramConfig, from: TgUser, payload: string | null): Promise<boolean> {
    const pending = this.pendingBind(cfg);
    if (!pending || !payload || !/^[A-Za-z0-9_-]{1,64}$/.test(payload)) return false;
    if (!timingSafeEqual(hashBindCode(payload), pending.hash)) return false;
    // Whoever holds the code is the owner in the panel; a different username is a typo to fix, not a stranger.
    if (cfg.ownerUsername && !isOwner(cfg.ownerUsername, from)) {
      await this.chat.send(String(from.id), bindWrongAccountMessage(cfg.ownerUsername), { unbound: true });
      return true;
    }
    const boundUserId = String(from.id);
    const previous = cfg.boundUserId;
    // Single use: the hash is gone in the same write that binds.
    const boundUsername = from.username ? normalizeUsername(from.username) : null;
    this.deps.store.setKv(TELEGRAM_KV, { ...cfg, boundUserId, boundUsername, bindCodeHash: null, bindExpiresAt: null } satisfies TelegramConfig);
    this.lastError = null;
    this.deps.bus.log("warn", "telegram.audit", previous && previous !== boundUserId ? "Telegram re-bound to another account" : "Telegram bound", {
      userId: boundUserId,
      username: from.username ?? null,
      previousUserId: previous,
    });
    if (previous && previous !== boundUserId) {
      this.questions.abandon();
      await this.tellUnbound(previous);
      await this.call("deleteMyCommands", { scope: { type: "chat", chat_id: Number(previous) } }).catch(() => undefined);
    }
    await this.setCommands(boundUserId);
    await this.chat.open(boundUserId, withNotice(outcome.welcome(), await this.home()));
    return true;
  }

  private sentAt(m: TgMessage): Sent {
    return { id: m.message_id, at: m.date === undefined ? this.now().getTime() : m.date * 1000 };
  }

  /** Every command opens its screen in a new panel at the bottom of the chat, and takes the old panel and itself away. */
  private async onCommand(cmd: string | null, chat: string, asked: Sent): Promise<void> {
    if (cmd === null) return this.chat.open(chat, withNotice(outcome.unknown(), await this.home()));
    const screen = await this.commandScreen(cmd, chat);
    await this.chat.open(chat, screen, [asked]);
  }

  private async commandScreen(cmd: string, chat: string): Promise<Screen> {
    if (cmd === "stop" || cmd === "resume") return this.killAsk(cmd === "stop");
    // The rest may wait for prices or the chains: show the owner something is happening.
    void this.call("sendChatAction", { chat_id: Number(chat), action: "typing" }).catch(() => undefined);
    switch (cmd) {
      case "start":
      case "status":
        return this.home();
      case "help":
        return helpScreen();
      case "portfolio":
        return this.views.portfolio();
      case "activity":
        return this.views.activity(0);
      case "strategies":
        return this.views.strategies();
      case "addresses":
        return this.views.addresses(0);
      default:
        return withNotice(outcome.unknown(), await this.home());
    }
  }

  private home(): Promise<Screen> {
    return this.views.home(dayOf(this.now(), this.reports().dailySummaryAtUtc).since);
  }

  /** Asks before the emergency stop is switched; says so when it is that way already. */
  private async killAsk(on: boolean): Promise<Screen> {
    if (this.deps.store.getSettings().killSwitch === on) return withNotice(outcome.killAlready(on), await this.home());
    return killScreen(on, Math.floor(this.now().getTime() / 1000));
  }

  private async onCallback(q: TgCallback, chat: string): Promise<void> {
    const pressed = q.message ? this.sentAt(q.message) : null;
    const ack = (text?: string) => this.call("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) }).catch(() => undefined);
    let data = q.data ?? "";
    // From an alert: the screen opens in a panel of its own, and the alert stays until it is dismissed.
    const keep = data.startsWith(CB.open(""));
    if (keep) data = data.slice(CB.open("").length);
    const refresh = data === CB.refresh || data.startsWith(CB.again(""));
    if (refresh) {
      this.views.forget();
      data = data === CB.refresh ? CB.home : data.slice(CB.again("").length);
    }

    if (data === CB.dismiss) {
      await ack();
      if (pressed) await this.chat.dismiss(chat, pressed);
      return;
    }
    const [, questionId, option] = /^q:([\w-]{1,40}):([0-3])$/.exec(data) ?? [];
    if (questionId) return this.onAnswer(questionId, Number(option), chat, pressed, ack);
    const act = this.action(data);
    if (act) {
      const { said, screen } = await act();
      await ack(said ?? (refresh ? "Updated" : undefined));
      return this.chat.show(chat, pressed, await screen(), keep);
    }
    const screen = this.screenOf(data);
    // Old or unknown button: acknowledge so the client stops spinning, change nothing.
    if (!screen) return void (await ack("This button no longer works"));
    await ack(refresh ? "Updated" : undefined);
    await this.chat.show(chat, pressed, await screen(), keep);
  }

  /** The screen a button leads to; null when there is none. Reads only. */
  private screenOf(data: string): (() => Promise<Screen>) | null {
    const { views } = this;
    const page = /^(ac|st:l|a:l):(\d{1,4})$/.exec(data);
    if (page) {
      const n = Number(page[2]);
      return async () => (page[1] === "ac" ? views.activity(n) : page[1] === "st:l" ? views.strategies(n) : views.addresses(n));
    }
    switch (data) {
      case CB.home:
        return () => this.home();
      case CB.portfolio:
        return () => views.portfolio();
      case CB.wholePortfolio:
        return () => views.wholePortfolio();
      case CB.strategies:
        return async () => views.strategies();
      case CB.addresses:
        return () => views.addresses(0);
      case CB.needs:
        return async () => views.needs();
      case CB.agents:
        return async () => views.agents();
      case CB.reports:
        return async () => reportsScreen(this.reports());
      case CB.killAsk(true):
        return () => this.killAsk(true);
      case CB.killAsk(false):
        return () => this.killAsk(false);
      default:
        return null;
    }
  }

  /**
   * What a button does, with the word its press is answered with and the screen that follows; null when it is not one of these. A
   * confirmation sets a value and works for ten minutes, so an old or repeated press can't flip anything.
   */
  private action(data: string): (() => Promise<{ said: string | undefined; screen: () => Promise<Screen> }>) | null {
    const { store } = this.deps;
    const homeAfter = (notice: string) => async () => withNotice(notice, await this.home());
    const listAfter = (notice: string) => async () => withNotice(notice, this.views.strategies());
    const nowSec = Math.floor(this.now().getTime() / 1000);
    const fresh = (t36: string) => {
      const t = parseInt(t36, 36);
      return Number.isFinite(t) && nowSec - t <= CONFIRM_TTL_S && t <= nowSec + 60;
    };
    const expired = { said: "Expired", screen: homeAfter(outcome.expired()) };

    if (data === CB.cancel) return async () => ({ said: "Cancelled", screen: homeAfter(outcome.cancelled()) });

    let m = /^st:([ot]):([\w-]{1,40})$/.exec(data);
    if (m) {
      const [, what, id] = m as unknown as [string, string, string];
      return async () => {
        const s = store.getStrategy(id);
        if (!s) return { said: "Not found", screen: listAfter(outcome.gone()) };
        if (!s.enabled && isClosed(s)) return { said: "Closed", screen: listAfter(outcome.closed(s.name)) };
        return { said: undefined, screen: async () => (what === "o" ? this.views.strategy(s) : toggleScreen(s, nowSec)) };
      };
    }
    m = /^st:y:([\w-]{1,40}):([01]):([0-9a-z]+)$/.exec(data);
    if (m) {
      const [, id, to, issued] = m as unknown as [string, string, string, string];
      return async () => (fresh(issued) ? this.toggle(id, to === "1") : expired);
    }
    m = /^ks:([01]):([0-9a-z]+)$/.exec(data);
    if (m) {
      const [, to, issued] = m as unknown as [string, string, string];
      return async () => {
        if (!fresh(issued)) return expired;
        const on = to === "1";
        const changed = store.getSettings().killSwitch !== on;
        if (changed) this.setKillSwitch(on);
        return { said: on ? "Stopped" : "Resumed", screen: homeAfter(outcome.killSwitch(on, changed)) };
      };
    }
    m = /^r:(\w{1,20}):([01])$/.exec(data);
    const key = m?.[1];
    if (m && key && isReportSwitch(key)) {
      const on = m[2] === "1";
      return async () => {
        if (this.reports()[key] !== on) {
          await this.patch({ notifications: { [key]: on } });
          this.deps.bus.log("info", "telegram.audit", `Report '${REPORT_SWITCHES[key]}' ${on ? "enabled" : "disabled"} from Telegram`, { source: "telegram" });
        }
        return { said: on ? "Turned on" : "Turned off", screen: async () => reportsScreen(this.reports()) };
      };
    }
    return null;
  }

  private toggle(id: string, enabled: boolean): { said: string; screen: () => Promise<Screen> } {
    const { store, bus } = this.deps;
    const s = store.getStrategy(id);
    if (!s) return { said: "Not found", screen: async () => withNotice(outcome.gone(), this.views.strategies()) };
    const after = (notice: string) => async () => {
      const now = store.getStrategy(id);
      return withNotice(notice, now && !isClosed(now) ? await this.views.strategy(now) : this.views.strategies());
    };
    const changed = s.enabled !== enabled;
    const refused = enabled && changed ? switchOn(store, s) : null;
    if (refused)
      return {
        said: "Not turned on",
        screen: after(
          refused.refused === "closed"
            ? outcome.closed(s.name)
            : outcome.overAllocated(
                s.name,
                refused.over.others.map((o) => o.name),
                refused.over.percentBps / 100,
              ),
        ),
      };
    if (changed) {
      if (!enabled) store.setStrategyEnabled(s.id, false);
      this.views.forget();
      bus.log("info", "strategies", `Strategy '${s.name}' ${enabled ? "enabled" : "disabled"} from Telegram`, { strategyId: s.id, source: "telegram" });
      // Not waited for: a balance that is slow to read must not hold back the owner's next command.
      if (enabled) void pickUpMissed(this.deps, s.id).catch((err) => this.warn(`Earlier deposits not picked up: ${this.clean(err)}`));
    }
    return { said: enabled ? "Turned on" : "Turned off", screen: after(outcome.toggled(s.name, enabled, changed)) };
  }

  // ================================================================== agents' questions (MCP ask_owner)

  /** Puts an API key's question before the owner. Throws when Telegram didn't take it: then it is as if it was never asked. */
  async askOwner(key: { id: string; name: string }, input: OwnerQuestionCreate): Promise<StoredQuestion | "not_bound" | "too_many_open" | "too_many_today"> {
    const chat = this.config()?.boundUserId;
    if (!chat) return "not_bound";
    const q = this.questions.ask(key, input, this.now());
    if (typeof q === "string") return q;
    try {
      const sent = await this.chat.send(chat, questionMessage(q, q.keyName, this.now()));
      this.questions.sent(q.id, sent.id);
    } catch (err) {
      this.questions.forget(q.id);
      throw err;
    }
    return q;
  }

  private async onAnswer(id: string, option: number, chat: string, pressed: Sent | null, ack: (text?: string) => Promise<unknown>): Promise<void> {
    const result = this.questions.answer(id, option, this.now());
    if (!result) return void (await ack("This button no longer works"));
    const { question, changed } = result;
    if (changed)
      this.deps.bus.log("info", "owner.answer", "The owner answered an agent's question in Telegram", { questionId: question.id, keyId: question.keyId });
    await ack(changed ? "Sent to the agent" : question.status === "expired" ? "Too late: it has expired" : "Already answered");
    if (pressed) await this.chat.editText(chat, pressed.id, questionClosed(question, question.keyName));
  }

  /** Same effect as POST /api/settings/kill-switch. Marked so the notifier doesn't echo it back. */
  private setKillSwitch(on: boolean): void {
    this.deps.store.updateSettings({ killSwitch: on });
    const s = this.deps.store.getSettings();
    this.deps.bus.log(on ? "error" : "warn", "kill-switch", on ? "EMERGENCY STOP by Telegram" : "Trading resumed by Telegram", { source: "telegram" });
    this.deps.bus.publish({ type: "state", tradingMode: s.tradingMode, killSwitch: s.killSwitch });
    void this.closeAlert("kill", resolved.killSwitch(on));
  }

  private async setCommands(chatId: string): Promise<void> {
    // Scoped to the owner's chat: strangers who open the bot see no menu.
    await this.call("setMyCommands", { commands: COMMANDS, scope: { type: "chat", chat_id: Number(chatId) } }).catch((err) =>
      this.warn(`setMyCommands failed: ${this.clean(err)}`),
    );
  }

  // ================================================================== notifications

  /** Who may get in changed: told at once, whatever the settings. */
  private async onAccess({ type, message, data }: Extract<StreamEvent, { type: "event" }>["event"]): Promise<void> {
    const text = (k: string) => (typeof data?.[k] === "string" ? data[k] : null);
    const [name, kind, address] = [text("remoteKey"), text("kind"), text("address")];
    if (name) await this.notify(remoteKeyMessage(name, text("scope") ?? "?", this.now()));
    else if (type === "auth.audit" && kind && address)
      await this.notify(signInWalletMessage(message.endsWith("linked") && !message.endsWith("unlinked"), kind, address, this.now()));
  }

  private async onStream(e: StreamEvent): Promise<void> {
    if (e.type !== "event") return;
    const cfg = this.config();
    if (!cfg) return;
    const ev = e.event;
    const data = ev.data ?? {};
    if (ev.type === "vault" || ev.type === "vault.audit") {
      this.moveToken();
      this.ensurePolling();
      // Locked by hand is told below, so not again as a restart's lock.
      if (cfg.boundUserId && ev.message.startsWith("Vault locked")) this.deps.store.setKv(LOCK_KV, { reminded: false });
      else void this.watchLock();
    }
    if (!cfg.boundUserId) return;
    const on = this.reports();
    const { views } = this;
    const id = (k: string) => (typeof data[k] === "string" ? (data[k] as string) : null);

    switch (ev.type) {
      // What happened is a line on the day's card; what needs the owner is an alert of its own as well.
      case "deposit":
      case "scheduler.batch":
      case "lanes.transfer":
        return this.touchDay();
      case "deposit.too_old": {
        this.touchDay();
        // Told whatever the settings for deposits: nothing happens to this money until the owner acts.
        const depositId = id("depositId");
        if (depositId)
          this.burst("deposits.too_old", depositId, async (ids) => {
            await this.alert(`late:${depositId}`, this.renderLateDeposits(ids));
          });
        return;
      }
      case "executor.confirmed":
      case "executor.paper": {
        this.touchDay();
        views.forget(); // what it bought is in the portfolio at once
        const ex = this.execution(id("executionId"));
        if (ex && isBuy(ex) && on.lowGas && ex.mode === "live") void this.checkGas(ex.walletId).catch(() => undefined);
        return;
      }
      case "executor.skipped":
      case "executor.superseded":
      case "executions": // cancelled or released by hand
        return this.touchDay();
      case "executor.failed": {
        this.touchDay();
        const ex = this.execution(id("executionId"));
        if (on.failures && ex) {
          const batch = ex.batchId ?? ex.id;
          // A buy that failed is on the day's card too, so the strategy's next one may replace it. A send or a forward is told only here.
          const key = isBuy(ex) ? `fail:${ex.strategyId ?? ex.id}` : `fail:${ex.kind}:${batch}`;
          this.burst(`${key}:${batch}`, ex.id, async (ids) => {
            await this.alert(key, this.renderFailures(ids));
          });
        }
        return;
      }
      case "lanes.proposal": {
        const op = getBridgeOp(this.deps.store, id("operationId") ?? "");
        // The owner has to act for the strategy's lanes to be funded.
        if (on.failures && op?.kind === "lane") await this.alert(`transfer:${op.id}`, laneProposalMessage(views.transferItem(op), this.now()));
        return;
      }
      case "lanes.proposal_refused":
      case "lanes.proposal_expired": {
        const opId = id("operationId");
        if (opId) await this.closeAlert(`transfer:${opId}`, resolved.transfer);
        return;
      }
      case "bridge.state": {
        const op = getBridgeOp(this.deps.store, id("operationId") ?? "");
        if (!op) return;
        this.touchDay();
        if (id("state") === "RECOVERY_REQUIRED") {
          // Any bridge, lane or manual. The why is the operation's own error; the event's note is the generic line of the state.
          const why = op.error ? transferReason(op.state, op.error) : (op.note ?? id("note") ?? "unknown reason");
          if (on.failures) await this.alert(`transfer:${op.id}`, bridgeRecoveryMessage(views.transferItem(op), why, this.now()));
        } else await this.closeAlert(`transfer:${op.id}`, resolved.transfer);
        return;
      }
      case "withdraw.apikey": {
        const sends = (Array.isArray(data.executionIds) ? data.executionIds : []).map((x) => this.execution(String(x))).filter((x) => x !== null);
        const [first] = sends;
        if (!first) return;
        await this.notify(
          keySendMessage(
            {
              key: id("keyName") ?? "?",
              wallet: this.deps.store.walletRecord(first.walletId)?.label ?? "Wallet",
              // With the address: a key can rename a wallet, so a name alone doesn't say where it goes.
              recipient: `${id("recipient") ? `${id("recipient")} ` : ""}(${shortAddress(id("to") ?? "")})`,
              items: sends.map((x) => ({ amount: views.amount(x.chain, x.assetIn, x.amountIn), symbol: views.symbol(x.chain, x.assetIn) })),
              usd: Number(data.usd),
              usedUsd: Number(data.usedUsd),
              dailyUsd: Number(data.dailyUsd),
              paper: first.mode === "paper",
            },
            this.now(),
          ),
        );
        return;
      }
      case "fund.apikey": {
        const w = this.deps.store.walletRecord(id("walletId") ?? "");
        const s = this.deps.store.strategyRecord(id("strategyId") ?? "");
        const asset = id("asset");
        if (!w || !s || !asset) return;
        await this.notify(
          keyFundMessage(
            {
              key: id("keyName") ?? "?",
              wallet: w.label,
              strategy: s.name,
              item: { amount: views.amount(w.chain, asset, id("amount") ?? "0"), symbol: views.symbol(w.chain, asset) },
              to: (Array.isArray(data.to) ? data.to : []).map((a) => shortAddress(String(a))),
              paper: data.mode === "paper",
            },
            this.now(),
          ),
        );
        return;
      }
      case "kill-switch": {
        if (data.source === "telegram") return;
        const by = / by (.+?)(?::|$)/.exec(ev.message)?.[1] ?? "admin panel";
        await this.alert("kill", killSwitchMessage(ev.level === "error", by, this.now()));
        return;
      }
      case "auth.audit":
      case "settings.audit":
        return this.onAccess(ev);
      case "vault":
        if (ev.message.startsWith("Vault locked")) await this.alert("vault", vaultLockedMessage(this.now()));
        return;
      case "books.mismatch": {
        const items = z.array(BooksMismatch).safeParse(data.mismatches);
        // The event names the new ones; the message replaces the one before, so it holds the others that are still open too.
        if (on.failures && items.success)
          await this.alert("books", booksMismatchMessage(withOpen(items.data, this.deps.books?.().mismatches, mismatchKey), this.now()));
        return;
      }
      case "books.agree":
        await this.closeAlert("books", resolved.books);
        return;
      case "operation.stuck": {
        const items = z.array(StuckOperation).safeParse(data.stuck);
        // A bridge that stopped was told the moment it did (bridge.state).
        const news = (items.data ?? []).filter((s) => this.toldAsStuck(s));
        // Money behind the locked vault: one reminder until it is unlocked, whatever the setting, like the lock itself.
        const lock = this.deps.store.getKv<{ reminded: boolean }>(LOCK_KV);
        // The first message still waits for the network (watchLock): it is sent then, and says the same.
        const unsaid = lock === null && views.buysWait();
        const told = news.filter((s) => (s.reason === "vault_locked" ? !unsaid && !lock?.reminded : on.failures));
        if (told.some((s) => s.reason === "vault_locked")) this.deps.store.setKv(LOCK_KV, { reminded: true });
        const onlyLock = told.every((s) => s.reason === "vault_locked");
        if (told.length === 0) return;
        if (onlyLock) await this.alert("vault", stuckMessage(told, this.now()));
        else await this.alert("stuck", stuckMessage(withOpen(told, this.stuckNow(), stuckKey), this.now()));
        return;
      }
      case "monitor.unchecked": {
        const above = z.array(z.string()).catch([]).parse(data.above);
        const [wallet, from, to] = [this.deps.store.getWallet(id("walletId") ?? ""), id("from"), id("to")];
        if (wallet && from && to)
          await this.alert(
            `unchecked:${wallet.id}:${from}`,
            uncheckedRangeMessage({ wallet: wallet.label, address: wallet.address, chain: CHAINS[wallet.chain].name, from, to, above }, this.now()),
          );
        return;
      }
      case "monitor.unexplained":
        // Coin that arrived with no visible transfer is not invested by itself: the owner has to know it is sitting there.
        await this.alert(`unexplained:${ev.id}`, unexplainedMessage(ev.message, this.now()));
        return;
    }
  }

  /** A bridge that stopped was told the moment it did (bridge.state), and some reasons when they began. */
  private toldAsStuck(s: StuckOperation): boolean {
    return !TOLD_BY_ITSELF.has(s.reason) && (s.kind !== "bridge" || getBridgeOp(this.deps.store, s.id)?.state !== "RECOVERY_REQUIRED");
  }
  /** What keeps the alert of stuck operations open; the locked vault has its own. Undefined before the first check. */
  private stuckNow(): StuckOperation[] | undefined {
    return this.deps.books?.().stuck.filter((s) => s.reason !== "vault_locked" && this.toldAsStuck(s));
  }

  private execution(id: string | null): ExecutionRow | null {
    return id ? this.deps.store.getExecution(id) : null;
  }

  private reports(): TelegramNotifications {
    return { ...DEFAULT_NOTIFICATIONS, ...this.config()?.notifications };
  }

  private burst(key: string, id: string, run: Burst["run"]): void {
    const b = this.bursts.get(key) ?? { ids: new Set<string>(), timer: null, firstAt: Date.now(), run };
    b.ids.add(id);
    this.bursts.set(key, b);
    if (b.timer) clearTimeout(b.timer);
    const wait = Math.max(0, Math.min(this.burstMs, b.firstAt + this.burstMs * 5 - Date.now()));
    b.timer = setTimeout(() => void this.flushBurst(key), wait);
  }

  private async flushBurst(key: string): Promise<void> {
    const b = this.bursts.get(key);
    if (!b) return;
    this.bursts.delete(key);
    if (b.timer) clearTimeout(b.timer);
    try {
      await b.run([...b.ids]);
    } catch (err) {
      this.warn(`Notification failed: ${this.clean(err)}`);
    }
  }

  /** Sends everything waiting to be merged now (tests). */
  async flushBursts(): Promise<void> {
    for (const key of [...this.bursts.keys()]) await this.flushBurst(key);
  }

  private renderLateDeposits(ids: string[]): OutMessage | null {
    const { store } = this.deps;
    const items = ids.flatMap((id) => {
      const d = store.getDeposit(id);
      if (!d) return [];
      return [
        {
          amount: this.views.amount(d.chain, d.asset, d.amount),
          symbol: this.views.symbol(d.chain, d.asset),
          usdValue: d.usdValue,
          walletLabel: store.walletRecord(d.walletId)?.label ?? "wallet",
          chainName: CHAINS[d.chain].name,
          txUrl: explorerUrl(d.chain, "tx", d.txHash),
        },
      ];
    });
    return items.length ? lateDepositMessage(items, this.now()) : null;
  }

  private renderFailures(ids: string[]): OutMessage | null {
    const { views } = this;
    const list = ids.map((i) => this.execution(i)).filter((e): e is ExecutionRow => e?.status === "failed");
    const [first] = list;
    if (!first) return null;
    const items = list.map((e) => ({
      what: `${e.kind.replace("_", " ")} ${views.symbol(e.chain, e.assetIn)}${e.assetOut ? ` → ${views.symbol(e.chain, e.assetOut)}` : ""}`,
      reason: failureReason(e) ?? "unknown error",
      paper: e.mode === "paper",
      txUrl: liveTx(e),
    }));
    return failuresMessage(views.strategyName(first), CHAINS[first.chain].name, items, this.now());
  }

  /** One alert per crossing below the reserve, then quiet for 12 h or until the balance recovers. */
  async checkGas(walletId: string): Promise<void> {
    const w = this.deps.store.getWallet(walletId);
    if (!w || !w.enabled || !w.hasKey || !this.deps.chains.enabled(w.chain)) return;
    const driver = this.deps.chains.get(w.chain);
    const reserve = BigInt(this.deps.store.getSettings().gasReserve[w.chain] ?? CHAINS[w.chain].defaultGasReserve);
    const native = await driver.getBalance(w.address, NATIVE);
    if (native >= reserve) {
      this.lowGasAt.delete(w.id);
      return this.closeAlert(`gas:${w.id}`, resolved.gas(w.label));
    }
    const last = this.lowGasAt.get(w.id);
    if (last !== undefined && Date.now() - last < LOW_GAS_COOLDOWN_MS) return;
    this.lowGasAt.set(w.id, Date.now());
    const fee = await driver.estimateSwapFee("economy").catch(() => null);
    const meta = CHAINS[w.chain];
    await this.alert(
      `gas:${w.id}`,
      lowGasMessage(
        {
          walletLabel: w.label,
          chainName: meta.name,
          address: w.address,
          symbol: meta.nativeSymbol,
          balance: formatUnits(native, meta.nativeDecimals),
          reserve: formatUnits(reserve, meta.nativeDecimals),
          runway: fee && fee > 0n ? Number(native / fee) : null,
        },
        this.now(),
      ),
    );
  }

  private async checkGasAll(): Promise<void> {
    const cfg = this.config();
    if (!cfg?.boundUserId || !this.reports().lowGas) return;
    const wallets = new Set(
      this.deps.store
        .listStrategies()
        .filter((s) => s.enabled)
        .flatMap((s) => [s.walletId, ...this.deps.store.lanesOf(s).map((l) => l.walletId)]),
    );
    for (const id of wallets) await this.checkGas(id).catch(() => undefined);
  }

  /** Begins the day's card within ten minutes after the configured UTC time, once per day (remembered across restarts), with the day before on it. */
  async maybeDailySummary(): Promise<boolean> {
    if (!this.config()?.boundUserId) return false;
    const on = this.reports();
    if (!on.dailySummary) return false;
    const now = this.now();
    const day = now.toISOString().slice(0, 10);
    const [h, m] = on.dailySummaryAtUtc.split(":").map(Number) as [number, number];
    const minutes = now.getUTCHours() * 60 + now.getUTCMinutes() - (h * 60 + m);
    if (minutes < 0 || minutes >= 10 || this.deps.store.getKv<string>(SUMMARY_KV) === day) return false;
    this.deps.store.setKv(SUMMARY_KV, day);
    await this.updateDay(true);
    return true;
  }

  /** Something happened that the day's card shows: it is written once for all that comes within a few seconds. */
  private touchDay(): void {
    this.burst(DAY, DAY, () => this.updateDay(false));
  }

  /** One at a time: two edits at once could leave the older text. `begin` starts the day's card even if nothing happened yet. */
  private updateDay(begin: boolean): Promise<void> {
    this.dayRun = this.dayRun.then(() => this.deliver((chat) => this.writeDay(chat, begin)));
    return this.dayRun;
  }

  private async writeDay(chat: string, begin: boolean): Promise<void> {
    const show = this.reports();
    const old = this.chat.state(chat).day;
    const today = dayOf(this.now(), show.dailySummaryAtUtc);
    // The hour the day begins at may move back over a card that is out already: that card goes on.
    const same = old !== null && old.day >= today.day;
    const { day, since } = same ? { day: old.day, since: new Date(old.since) } : today;
    const card = (summary: Parameters<BotViews["dayCard"]>[0]["summary"]) => this.views.dayCard({ day, since, to: null, over: false, show, summary });
    if (!same && !begin && card(null).quiet) return;
    const summary =
      (same ? old.summary : null) ?? (show.dailySummary && (begin || !same) ? await this.views.summary(new Date(since.getTime() - DAY_MS), since) : null);
    if (old && !same && !old.quiet) {
      const last = this.views.dayCard({ day: old.day, since: new Date(old.since), to: since, over: true, show, summary: old.summary });
      // Best effort: the owner may have deleted it.
      await this.chat.editText(chat, old.id, last.text).catch(() => undefined);
    }
    await this.chat.saveDay(chat, { day, since: since.toISOString(), summary, ...card(summary) });
  }

  /** Closes alerts whose cause is gone without an event of its own, and questions nobody answered in time. */
  async settle(): Promise<void> {
    if (this.stuckNow()?.length === 0) await this.closeAlert("stuck", resolved.stuck);
    // A proposal also ends when the owner says no, turns the moves off or closes the strategy.
    const chat = this.config()?.boundUserId;
    for (const key of chat ? this.chat.alertKeys(chat, "transfer:") : []) {
      const state = getBridgeOp(this.deps.store, key.slice("transfer:".length))?.state;
      if (state !== "PLANNED" && state !== "RECOVERY_REQUIRED") await this.closeAlert(key, resolved.transfer);
    }
    for (const q of this.questions.expire(this.now())) {
      const { messageId } = q;
      if (messageId !== null) await this.deliver((chat) => this.chat.editText(chat, messageId, questionClosed(q, q.keyName)));
    }
  }

  /** Security notices: always sent, never replaced, merged or closed by the bot. */
  private async notify(msg: OutMessage): Promise<void> {
    await this.deliver((chat) =>
      this.chat.send(chat, msg).catch((err: unknown) => {
        if (!(err instanceof TelegramApiError) || err.code !== 400) throw err;
        this.warn(`Security notice refused by Telegram: ${this.clean(err)}`);
        return this.chat.send(chat, noticeLostMessage(this.now()));
      }),
    );
  }
  private async alert(key: string, msg: OutMessage | null): Promise<void> {
    if (msg) await this.deliver((chat) => this.chat.alert(chat, key, msg));
  }
  private async closeAlert(key: string, line: string): Promise<void> {
    await this.deliver((chat) => this.chat.close(chat, key, line));
  }

  /** To the bound chat, if there is one. What is not delivered is logged: a report never stops the engine. */
  private async deliver(what: (chat: string) => Promise<unknown>): Promise<void> {
    const chat = this.config()?.boundUserId;
    if (!chat || !(await this.loadToken())) return;
    try {
      await what(chat);
    } catch (err) {
      if (err instanceof TelegramApiError && err.code === 403) this.lastError = "The owner blocked the bot. Open it and press Start.";
      this.warn(`Notification not delivered: ${this.clean(err)}`);
    }
  }

  // ================================================================== outbound

  /** What a chat sees goes out one at a time, at most one per minIntervalMs. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.outbox.then(async () => {
      const wait = this.lastSendAt + this.minIntervalMs - Date.now();
      if (wait > 0) await this.sleep(wait);
      try {
        return await fn();
      } finally {
        this.lastSendAt = Date.now();
      }
    });
    this.outbox = run.catch(() => undefined);
    return run;
  }

  private async call<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal, file?: Buffer): Promise<T> {
    if (!(await this.loadToken())) throw new Error(this.lastError ?? "Bot token unavailable");
    return this.request<T>(this.token!, method, params, signal, file);
  }

  /** One Bot API call. A 429 was refused by Telegram, so it is safe to repeat after retry_after. */
  private async request<T>(token: string, method: string, params: Record<string, unknown>, signal?: AbortSignal, file?: Buffer): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.apiBase}/bot${token}/${method}`, {
          method: "POST",
          ...(file ? { body: withFile(params, file) } : { headers: { "content-type": "application/json" }, body: JSON.stringify(params) }),
          // Per attempt: waiting out a 429 doesn't count.
          signal: signal ?? AbortSignal.timeout(file ? this.callTimeoutMs * 3 : this.callTimeoutMs),
        });
      } catch (err) {
        throw new Error(this.clean(err, token));
      }
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        result?: T;
        description?: string;
        error_code?: number;
        parameters?: { retry_after?: number };
      } | null;
      if (body?.ok) return body.result as T;
      const code = body?.error_code ?? res.status;
      const retryAfter = body?.parameters?.retry_after ?? null;
      if (code === 429 && retryAfter !== null && retryAfter <= MAX_429_WAIT_S && attempt < MAX_429_RETRIES) {
        await this.sleep(retryAfter * 1000);
        continue;
      }
      throw new TelegramApiError(code, this.clean(body?.description ?? res.statusText, token), retryAfter);
    }
  }

  /** Error text without the token, which appears in request URLs. */
  private clean(err: unknown, token = this.token): string {
    const text = err instanceof Error ? err.message : String(err);
    return token ? text.split(token).join("<token>") : text;
  }

  private warn(message: string): void {
    try {
      this.deps.bus.logThrottled(`telegram:${message.slice(0, 40)}`, 60_000, "warn", "telegram", message);
    } catch {
      // The database is already closed during shutdown; nothing left to record to.
    }
  }
}

/** The parameters with a picture beside them, which they name as attach://picture. */
function withFile(params: Record<string, unknown>, file: Buffer): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(params)) form.append(key, typeof value === "string" ? value : JSON.stringify(value));
  // A bot's profile photo must be a JPEG; the portfolio picture is a PNG.
  const [type, name] = file[0] === 0xff ? ["image/jpeg", "avatar.jpg"] : ["image/png", "portfolio.png"];
  form.append("picture", new Blob([new Uint8Array(file)], { type }), name);
  return form;
}

const isBuy = (e: ExecutionRow) => e.kind === "auto_buy" || e.kind === "manual_buy";

function commandOf(text: string | undefined): string | null {
  const m = /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i.exec(text ?? "");
  return m ? m[1]!.toLowerCase() : null;
}

function isCommand(text: string | undefined, name: string): boolean {
  return commandOf(text) === name;
}

/** "/start CODE" (deep link or typed) → "CODE"; null when there is none. */
function startPayload(text: string | undefined): string | null {
  const m = /^\/start(?:@\w+)?\s+(\S+)\s*$/i.exec(text ?? "");
  return m ? m[1]! : null;
}

/** The new ones, then the others that were open already. */
function withOpen<T>(news: T[], open: T[] | undefined, key: (item: T) => string): T[] {
  const said = new Set(news.map(key));
  return [...news, ...(open ?? []).filter((o) => !said.has(key(o)))];
}
