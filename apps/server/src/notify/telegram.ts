import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  BooksMismatch,
  CASH,
  CHAINS,
  errorCodeInfo,
  errorCodeOf,
  explorerUrl,
  formatUnits,
  itemChain,
  NATIVE,
  type Analytics,
  type BridgeState,
  type ChainKey,
  type DvfCode,
  type StreamEvent,
  type TelegramBind,
  type TelegramNotifications,
  type TelegramStatus,
  redactSecrets,
  transferErrorCode,
  StuckOperation,
  UNKNOWN_ERROR_CODE,
} from "@diversify/shared";
import { z } from "zod";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Config } from "../config.ts";
import { getBridgeOp, moveRetry, type BridgeOpRow } from "../db/bridge-store.ts";
import { NOT_CONVERSION, type ExecutionRow, type Store } from "../db/store.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import { addressBook } from "../engine/address-book.ts";
import type { EventBus } from "../engine/events.ts";
import { isClosed } from "../engine/lifecycle.ts";
import { pickUpMissed, switchOn } from "../engine/switch-on.ts";
import type { DepositMonitor } from "../engine/monitor.ts";
import type { PriceService } from "../engine/prices.ts";
import type { BatchScheduler } from "../engine/scheduler.ts";
import { VaultError, VaultLockedError, type Vault } from "../vault/vault.ts";
import { forgetBotKey, openBotToken, sealBotToken } from "./bot-token.ts";
import {
  addressesMessages,
  batchMessage,
  buyingWaitsMessage,
  booksAgreeMessage,
  booksMismatchMessage,
  bridgeRecoveryMessage,
  buysMessage,
  CB,
  esc,
  gasNeed,
  dailySummaryMessage,
  depositMessage,
  lateDepositMessage,
  failuresMessage,
  helpMessage,
  hhmm,
  killConfirmMessage,
  keyFundMessage,
  keySendMessage,
  shortAddress,
  killSwitchMessage,
  laneFinishedMessage,
  laneProposalMessage,
  laneStartedMessage,
  lowGasMessage,
  outcome,
  statusMessage,
  strategiesMessage,
  stuckMessage,
  testMessage,
  toggleConfirmMessage,
  uncheckedRangeMessage,
  unknownMessage,
  vaultLockedMessage,
  welcomeMessage,
  bindLinkIssuedMessage,
  bindWrongAccountMessage,
  chatUnboundMessage,
  COMMANDS,
  type BuyItem,
  type DepositItem,
  type FailureItem,
  type InlineKeyboard,
  type OutMessage,
  type TransferItem,
  signInWalletMessage,
  type AddressBlock,
} from "./telegram-format.ts";

/**
 * Reporting and control bot for exactly one person, over Bot API long polling (no webhook, no SDK).
 *
 * Trust model: the token lives sealed in the database (kv "telegram") under a key file of its own (bot-token.ts), not in the vault, so the
 * bot can say that the vault is locked; decrypted, only in this process's memory. Binding needs a one-time code the owner gets in the admin panel (random, 15 min, single
 * use, stored only as a hash): a private-chat /start carrying it binds that user id. @ownerUsername is an
 * extra check, never enough on its own. From then on only updates from the bound id are handled (plus a
 * fresh code during a re-bind) and everything else is dropped without a reply, so the bot can't be probed. The bot never moves funds, shows keys or enables live mode: its only writes are the
 * emergency stop and strategy on/off, the same surface a "control" API key has.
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
const BIND_TTL_MS = 15 * 60_000;
/** 144 bits, base64url: 24 chars, inside Telegram's 64-char [A-Za-z0-9_-] start parameter. */
const BIND_CODE_BYTES = 18;
const LOCKED = "Vault is locked";
const TELL_TIMEOUT_MS = 10_000;
const LANE_STARTS = "lanes:started";

export interface TelegramConfig {
  sealedToken: string;
  /** What `sealedToken` is sealed with; absent: the vault, until it is next unlocked. */
  sealedBy?: "file";
  ownerUsername: string;
  boundUserId: string | null;
  botUsername: string | null;
  notifications: TelegramNotifications;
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

export interface TelegramDeps {
  config: Pick<Config, "allowLive" | "dataDir">;
  store: Store;
  bus: EventBus;
  vault: Vault;
  chains: ChainRegistry;
  prices: PriceService;
  scheduler: BatchScheduler;
  monitor: DepositMonitor;
  /** Whether the locked vault holds back buys on this chain (app.ts). */
  cantSign?: (chain: ChainKey) => boolean;
  /** All-time analytics, for the PnL line of the daily summary. */
  analytics: (includePaper: boolean) => Promise<Analytics>;
}

export interface TelegramOptions {
  fetch?: typeof fetch;
  apiBase?: string;
  /** Gap between outgoing messages (Telegram allows about one per second in a chat). */
  minIntervalMs?: number;
  /** How long related events wait to be merged into one message. */
  burstMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/**
 * A failure's text led by its plain title and its public code ("No route for this token (DVF-BUY-001): …"), so the owner reads
 * what happened first and can still look the code up; the code comes before the text, which a short line may cut. An unrecognised one stays as it was: DVF-GEN-000 would only
 * make the line longer.
 */
function coded(stored: string, hint: string | null = null): string {
  return withCode(stored, errorCodeOf(redactSecrets(stored), hint));
}
/** A transfer's: its state decides the code, since the same text means something else once the money has left. */
const transferReason = (state: BridgeState, error: string): string => withCode(error, transferErrorCode({ state, error: redactSecrets(error) }));

function withCode(stored: string, code: DvfCode | null): string {
  // Redacted here whatever was stored: a message leaves the server.
  const text = redactSecrets(stored);
  return code && code !== UNKNOWN_ERROR_CODE ? `${errorCodeInfo(code).title} (${code}): ${text}` : text;
}

export class TelegramApiError extends Error {
  code: number;
  retryAfter: number | null;
  constructor(code: number, description: string, retryAfter: number | null) {
    super(`Telegram API ${code}: ${description}`);
    this.name = "TelegramApiError";
    this.code = code;
    this.retryAfter = retryAfter;
  }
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
  render: (ids: string[]) => Promise<OutMessage | null>;
}

export function normalizeUsername(u: string): string {
  return u.trim().replace(/^@/, "").toLowerCase();
}

function hashBindCode(code: string): Buffer {
  return createHash("sha256").update(code, "utf8").digest();
}

export class TelegramBot {
  private deps: TelegramDeps;
  private fetchImpl: typeof fetch;
  private apiBase: string;
  private minIntervalMs: number;
  private burstMs: number;
  private sleep: (ms: number) => Promise<void>;
  private now: () => Date;

  private token: string | null = null;
  private started = false;
  private polling = false;
  private lastError: string | null = null;
  private abort: AbortController | null = null;
  private loop: Promise<void> | null = null;
  private unsubscribe: (() => void) | null = null;
  private timers: NodeJS.Timeout[] = [];
  private outbox: Promise<unknown> = Promise.resolve();
  private lastSendAt = 0;
  private bursts = new Map<string, Burst>();
  private lowGasAt = new Map<string, number>();
  private tellingLock = false;

  constructor(deps: TelegramDeps, opts: TelegramOptions = {}) {
    this.deps = deps;
    this.fetchImpl = opts.fetch ?? ((...args) => fetch(...args));
    this.apiBase = opts.apiBase ?? API_BASE;
    this.minIntervalMs = opts.minIntervalMs ?? 1100;
    this.burstMs = opts.burstMs ?? 3000;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => new Date());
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
        bindExpiresAt: null,
        lastError: null,
        notifications: { ...DEFAULT_NOTIFICATIONS },
      };
    const pending = this.pendingBind(cfg);
    return {
      configured: true,
      botUsername: cfg.botUsername,
      ownerUsername: cfg.ownerUsername,
      status: this.lastError ? "error" : cfg.boundUserId ? "active" : "waiting_for_start",
      boundUserId: cfg.boundUserId,
      bindExpiresAt: pending ? new Date(pending.expiresAt).toISOString() : null,
      lastError: this.lastError,
      notifications: { ...DEFAULT_NOTIFICATIONS, ...cfg.notifications },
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
        bindCodeHash: fresh ? fresh.hash : (prev?.bindCodeHash ?? null),
        bindExpiresAt: fresh ? fresh.expiresAt : (prev?.bindExpiresAt ?? null),
        notifications: { ...DEFAULT_NOTIFICATIONS, ...prev?.notifications, ...input.notifications },
      } satisfies TelegramConfig);
      // Update ids belong to a bot: a different bot starts from its own queue.
      if (!sameBot) this.deps.store.setKv(OFFSET_KV, 0);
    });
    this.token = input.botToken;
    this.lastError = null;
    this.deps.bus.log("info", "telegram", `Telegram bot @${botUsername ?? "?"} configured for @${owner}`);
    this.ensurePolling();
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
    await this.send(chat, chatUnboundMessage(this.now()), AbortSignal.timeout(TELL_TIMEOUT_MS)).catch(() => undefined);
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
      this.deps.store.db.prepare("DELETE FROM settings WHERE key IN (?, ?, ?, ?)").run(TELEGRAM_KV, OFFSET_KV, SUMMARY_KV, LOCK_KV);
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
    await this.send(cfg.boundUserId, testMessage(this.now()));
  }

  // ================================================================== lifecycle

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribe = this.deps.bus.subscribe((e) => void this.onStream(e).catch((err) => this.warn(`Notification failed: ${this.clean(err)}`)));
    // Retries a locked vault or a failed start, checks the daily summary time, watches gas.
    this.timers.push(
      setInterval(() => {
        this.ensurePolling();
        void this.watchLock();
      }, 15_000),
    );
    this.timers.push(setInterval(() => void this.maybeDailySummary().catch((err) => this.warn(`Daily summary failed: ${this.clean(err)}`)), 60_000));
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
    this.token = null;
  }

  private async halt(): Promise<void> {
    this.polling = false;
    this.abort?.abort();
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
      return;
    }
    const chat = this.config()?.boundUserId;
    if (!chat || !vault.initialized || this.tellingLock || store.getKv(LOCK_KV) !== null || !this.buysWait()) return;
    this.tellingLock = true;
    try {
      await this.call("getMe", {}, AbortSignal.timeout(TELL_TIMEOUT_MS));
      if (vault.unlocked || !this.started || store.getKv(LOCK_KV) !== null) return;
      await this.send(chat, buyingWaitsMessage(this.now())).catch((err: unknown) => {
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

  private buysWait(): boolean {
    const { store, cantSign } = this.deps;
    return store.listStrategies().some((s) => s.enabled && (!cantSign || [s.chain, ...store.lanesOf(s).map((l) => l.chain)].some(cantSign)));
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
        await this.sleep(backoff);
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
    if (u.callback_query) return this.onCallback(u.callback_query, cfg.boundUserId);
    const m = u.message;
    if (!m || m.chat.type !== "private") return;
    await this.onCommand(commandOf(m.text), cfg.boundUserId);
  }

  /** True when the update was a valid bind attempt and has been answered. Wrong, expired or used codes: false, silently. */
  private async tryBind(cfg: TelegramConfig, from: TgUser, payload: string | null): Promise<boolean> {
    const pending = this.pendingBind(cfg);
    if (!pending || !payload || !/^[A-Za-z0-9_-]{1,64}$/.test(payload)) return false;
    if (!timingSafeEqual(hashBindCode(payload), pending.hash)) return false;
    // Whoever holds the code is the owner in the panel; a different username is a typo to fix, not a stranger.
    if (cfg.ownerUsername && (!from.username || normalizeUsername(from.username) !== cfg.ownerUsername)) {
      await this.send(String(from.id), bindWrongAccountMessage(cfg.ownerUsername));
      return true;
    }
    const boundUserId = String(from.id);
    const previous = cfg.boundUserId;
    // Single use: the hash is gone in the same write that binds.
    this.deps.store.setKv(TELEGRAM_KV, { ...cfg, boundUserId, bindCodeHash: null, bindExpiresAt: null } satisfies TelegramConfig);
    this.lastError = null;
    this.deps.bus.log("warn", "telegram.audit", previous && previous !== boundUserId ? "Telegram re-bound to another account" : "Telegram bound", {
      userId: boundUserId,
      username: from.username ?? null,
      previousUserId: previous,
    });
    if (previous && previous !== boundUserId) {
      await this.tellUnbound(previous);
      await this.call("deleteMyCommands", { scope: { type: "chat", chat_id: Number(previous) } }).catch(() => undefined);
    }
    await this.setCommands(boundUserId);
    await this.send(boundUserId, welcomeMessage());
    return true;
  }

  private async onCommand(cmd: string | null, chat: string): Promise<void> {
    const issued = Math.floor(this.now().getTime() / 1000);
    switch (cmd) {
      case "start":
        return void (await this.send(chat, welcomeMessage()));
      case "help":
        return void (await this.send(chat, helpMessage()));
      case "status":
        return void (await this.send(chat, await this.statusView()));
      case "strategies":
        return void (await this.send(chat, this.strategiesView()));
      case "addresses": {
        // Balances come from the chains' RPCs: show the owner something is happening.
        void this.call("sendChatAction", { chat_id: Number(chat), action: "typing" }).catch(() => undefined);
        for (const m of await this.addressesView()) await this.send(chat, m);
        return;
      }
      case "stop":
      case "resume": {
        const on = cmd === "stop";
        if (this.deps.store.getSettings().killSwitch === on) {
          return void (await this.send(chat, {
            silent: true,
            text: on ? "Emergency stop is already on. Send /resume to trade again." : "Trading is already running.",
          }));
        }
        return void (await this.send(chat, killConfirmMessage(on, issued)));
      }
      default:
        await this.send(chat, unknownMessage());
    }
  }

  private async onCallback(q: TgCallback, chat: string): Promise<void> {
    const data = q.data ?? "";
    const msgId = q.message?.message_id;
    const now = this.now();
    const nowSec = Math.floor(now.getTime() / 1000);
    const ack = (text?: string) => this.call("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) }).catch(() => undefined);
    const show = async (m: OutMessage) => (msgId ? this.edit(chat, msgId, m.text, m.keyboard) : this.send(chat, m));
    const settle = async (text: string) => (msgId ? this.edit(chat, msgId, text) : this.send(chat, { silent: true, text }));
    const fresh = (t36: string | undefined) => {
      const t = parseInt(t36 ?? "", 36);
      return Number.isFinite(t) && nowSec - t <= CONFIRM_TTL_S && t <= nowSec + 60;
    };

    if (data === CB.statusRefresh) {
      await ack("Updated");
      return void (await show(await this.statusView()));
    }
    if (data === CB.strategies) {
      await ack();
      return void (await show(this.strategiesView()));
    }
    if (data === CB.addresses) {
      await ack();
      const pages = await this.addressesView();
      if (pages.length === 1) return void (await show(pages[0]!));
      for (const p of pages) await this.send(chat, p);
      return;
    }
    if (data === CB.cancel) {
      await ack("Cancelled");
      return void (await settle(outcome.cancelled()));
    }
    let m = /^st:t:([\w-]{1,40})$/.exec(data);
    if (m) {
      const s = this.deps.store.getStrategy(m[1]!);
      if (!s) {
        await ack("Not found");
        return void (await show(this.strategiesView()));
      }
      if (!s.enabled && isClosed(s)) {
        await ack("Closed");
        return void (await settle(outcome.closed(s.name)));
      }
      await ack();
      return void (await show(toggleConfirmMessage(s, nowSec)));
    }
    m = /^st:y:([\w-]{1,40}):([01]):([0-9a-z]+)$/.exec(data);
    if (m) {
      if (!fresh(m[3])) {
        await ack("Expired");
        return void (await settle(outcome.expired()));
      }
      const s = this.deps.store.getStrategy(m[1]!);
      if (!s) {
        await ack("Not found");
        return void (await settle(outcome.gone()));
      }
      const enabled = m[2] === "1";
      const changed = s.enabled !== enabled;
      const refused = enabled && changed ? switchOn(this.deps.store, s) : null;
      if (refused) {
        await ack("Not turned on");
        return void (await settle(
          refused.refused === "closed"
            ? outcome.closed(s.name)
            : outcome.overAllocated(
                s.name,
                refused.over.others.map((o) => o.name),
                refused.over.percentBps / 100,
              ),
        ));
      }
      if (changed) {
        if (!enabled) this.deps.store.setStrategyEnabled(s.id, false);
        this.deps.bus.log("info", "strategies", `Strategy '${s.name}' ${enabled ? "enabled" : "disabled"} from Telegram`, {
          strategyId: s.id,
          source: "telegram",
        });
        // Not waited for: a balance that is slow to read must not hold back the owner's next command.
        if (enabled) void pickUpMissed(this.deps, s.id).catch((err) => this.warn(`Earlier deposits not picked up: ${this.clean(err)}`));
      }
      await ack(enabled ? "Turned on" : "Turned off");
      return void (await settle(outcome.toggled(s.name, enabled, changed, now)));
    }
    m = /^ks:([01]):([0-9a-z]+)$/.exec(data);
    if (m) {
      if (!fresh(m[2])) {
        await ack("Expired");
        return void (await settle(outcome.expired()));
      }
      const on = m[1] === "1";
      const changed = this.deps.store.getSettings().killSwitch !== on;
      if (changed) this.setKillSwitch(on);
      await ack(on ? "Stopped" : "Resumed");
      return void (await settle(outcome.killSwitch(on, changed, now)));
    }
    // Old or unknown button: acknowledge so the client stops spinning, change nothing.
    await ack("This button no longer works");
  }

  /** Same effect as POST /api/settings/kill-switch. Marked so the notifier doesn't echo it back. */
  private setKillSwitch(on: boolean): void {
    this.deps.store.updateSettings({ killSwitch: on });
    const s = this.deps.store.getSettings();
    this.deps.bus.log(on ? "error" : "warn", "kill-switch", on ? "EMERGENCY STOP by Telegram" : "Trading resumed by Telegram", { source: "telegram" });
    this.deps.bus.publish({ type: "state", tradingMode: s.tradingMode, killSwitch: s.killSwitch });
  }

  private async setCommands(chatId: string): Promise<void> {
    // Scoped to the owner's chat: strangers who open the bot see no menu.
    await this.call("setMyCommands", { commands: COMMANDS, scope: { type: "chat", chat_id: Number(chatId) } }).catch((err) =>
      this.warn(`setMyCommands failed: ${this.clean(err)}`),
    );
  }

  // ================================================================== views

  private isPaperNow(): boolean {
    return !(this.deps.config.allowLive && this.deps.store.getSettings().tradingMode === "live");
  }

  private strategiesView(): OutMessage {
    const open = this.deps.store.listStrategies().filter((s) => !isClosed(s));
    const list = open.map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, chainName: CHAINS[s.chain].name }));
    return strategiesMessage(list, this.now());
  }

  /** Every enabled deposit address on a real chain, the strategies it feeds and its gas. Mock wallets are left out, as in the admin panel. */
  private async addressesView(): Promise<OutMessage[]> {
    const { store, chains } = this.deps;
    const reserves = store.getSettings().gasReserve;
    const wallets = store.listWallets().filter((w) => w.role === "deposit" && w.enabled && CHAINS[w.chain].kind !== "mock");
    const blocks = await Promise.all(
      wallets.map(async (w): Promise<AddressBlock> => {
        const meta = CHAINS[w.chain];
        // A closed strategy gave the address back: another may have it now.
        const own = store.strategiesOnWallet(w.id).filter((s) => s.lifecycle !== "archived");
        // A strategy with lanes has a wallet, and tokens, on each of its chains: this wallet's are those of its chain.
        const tokensOf = (strategies: typeof own) =>
          new Set(
            strategies
              .flatMap((s) =>
                basketIds(s).flatMap((id) => {
                  const basket = store.getBasket(id);
                  const here = store.lanesOf(s).length > 0 ? basket?.items.filter((i) => basket && itemChain(i, basket) === w.chain) : basket?.items;
                  return here?.map((i) => i.token) ?? [];
                }),
              )
              .filter((t) => t !== CASH),
          );
        const basketIds = (s: (typeof own)[number]) => (s.allocation.mode === "basket" ? [s.allocation.basketId] : s.allocation.basketIds);
        const basketName = (id: string) => store.getBasket(id)?.name ?? "missing basket";
        const allTokens = tokensOf(own);
        let gas: AddressBlock["gas"] = null;
        if (w.hasKey && chains.enabled(w.chain)) {
          try {
            const driver = chains.get(w.chain);
            const [native, fee] = await withTimeout(
              Promise.all([driver.getBalance(w.address, NATIVE), driver.estimateSwapFee("economy").catch(() => null)]),
              15_000,
            );
            const reserve = BigInt(reserves[w.chain] ?? meta.defaultGasReserve);
            const solana = meta.kind === "solana";
            // Two accounts per token only where tokens may be bought first and sent on; a direct buy needs the destination's alone.
            const forwarding = own.some((s) => s.destination.mode === "forward" && s.destination.delivery !== "direct_or_defer");
            const { short } = gasNeed({ solana, native, reserve, tokens: allTokens.size, forwarding });
            gas = {
              balance: formatUnits(native, meta.nativeDecimals, 4),
              symbol: meta.nativeSymbol,
              runway: fee && fee > 0n ? Number(native / fee) : null,
              topUp: short > 0n ? formatUnits(short, meta.nativeDecimals, 4) : null,
              newAccounts: solana ? allTokens.size * (forwarding ? 2 : 1) : 0,
            };
          } catch {
            gas = "unavailable";
          }
        }
        return {
          walletLabel: w.label,
          chainName: meta.name,
          address: w.address,
          explorerUrl: explorerUrl(w.chain, "address", w.address),
          gas,
          strategies: own.map((s) => ({
            name: s.name,
            enabled: s.enabled,
            basket: basketIds(s).map(basketName).join(" → "),
            tokens: tokensOf([s]).size,
          })),
        };
      }),
    );
    return addressesMessages(blocks, { paper: this.isPaperNow() }, this.now());
  }

  private async statusView(): Promise<OutMessage> {
    const { store, chains, prices, scheduler, vault } = this.deps;
    const settings = store.getSettings();
    const strategies = await Promise.all(
      store.listStrategies().map(async (s) => {
        // Priced on the chain of the wallet each credit is on (a strategy with lanes has a pot on each).
        const byAsset = new Map<string, { chain: ChainKey; asset: string; amount: bigint }>();
        for (const c of store.openCredits(s.id)) {
          const chain = store.getWallet(c.walletId)?.chain ?? s.chain;
          const k = `${chain}:${c.asset}`;
          const cur = byAsset.get(k) ?? { chain, asset: c.asset, amount: 0n };
          byAsset.set(k, { ...cur, amount: cur.amount + BigInt(c.amount) });
        }
        let potUsd: number | null = 0;
        for (const { chain, asset, amount } of byAsset.values()) {
          const v = await prices.valueUsd(chain, asset, amount).catch(() => null);
          potUsd = v === null || potUsd === null ? null : potUsd + v;
        }
        return { name: s.name, enabled: s.enabled, potUsd, potEmpty: byAsset.size === 0, waiting: byAsset.size ? scheduler.state(s).waitingReason : null };
      }),
    );
    const rows = store.db
      .prepare("SELECT id FROM executions WHERE kind IN ('auto_buy','manual_buy') AND status = 'confirmed' ORDER BY updated_at DESC LIMIT 5")
      .all() as { id: string }[];
    const lastBuys = rows.flatMap((r) => {
      const e = store.getExecution(r.id);
      if (!e) return [];
      return [
        {
          at: new Date(e.updatedAt),
          paper: e.mode === "paper",
          text: `${this.amount(e.chain, e.assetIn, e.amountIn)} ${this.symbol(e.chain, e.assetIn)} → ${e.actualOut && e.assetOut ? `${e.params.outMeasured === false ? "≥ " : ""}${this.amount(e.chain, e.assetOut, e.actualOut)} ` : ""}${e.assetOut ? this.symbol(e.chain, e.assetOut) : "?"}`,
        },
      ];
    });
    return statusMessage(
      {
        paper: this.isPaperNow(),
        killSwitch: settings.killSwitch,
        vaultUnlocked: vault.unlocked,
        chains: chains
          .status()
          .filter((c) => c.enabled)
          .map((c) => ({ name: c.name, healthy: c.healthy, error: c.lastError ? coded(c.lastError) : null })),
        strategies,
        lastBuys,
      },
      this.now(),
    );
  }

  private symbol(chain: ChainKey, asset: string): string {
    if (asset === NATIVE) return CHAINS[chain].nativeSymbol;
    return this.deps.store.getToken(chain, asset)?.symbol ?? `${asset.slice(0, 6)}…`;
  }
  private amount(chain: ChainKey, asset: string, value: string): string {
    const decimals = asset === NATIVE ? CHAINS[chain].nativeDecimals : this.deps.store.getToken(chain, asset)?.decimals;
    // Base units are never shown: without the decimals the amount is not known.
    return decimals === undefined ? "unknown amount" : formatUnits(value, decimals);
  }

  // ================================================================== notifications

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
    const on = { ...DEFAULT_NOTIFICATIONS, ...cfg.notifications };
    const id = (k: string) => (typeof data[k] === "string" ? (data[k] as string) : null);

    switch (ev.type) {
      case "deposit": {
        const depositId = id("depositId");
        if (on.deposits && depositId) this.burst("deposits", depositId, (ids) => this.renderDeposits(ids));
        return;
      }
      case "deposit.too_old": {
        // Told whatever the settings for deposits: nothing happens to this money until the owner acts.
        const depositId = id("depositId");
        if (depositId) this.burst("deposits.too_old", depositId, (ids) => this.renderDeposits(ids, lateDepositMessage));
        return;
      }
      case "scheduler.batch": {
        const batchId = id("batchId");
        if (on.batches && batchId) await this.notify(await this.renderBatch(batchId));
        return;
      }
      case "executor.confirmed":
      case "executor.paper": {
        const ex = this.execution(id("executionId"));
        if (!ex || (ex.kind !== "auto_buy" && ex.kind !== "manual_buy")) return;
        if (on.confirmations) this.burst(`buys:${ex.batchId ?? ex.id}`, ex.id, (ids) => this.renderBuys(ids));
        if (on.lowGas && ex.mode === "live") void this.checkGas(ex.walletId).catch(() => undefined);
        return;
      }
      case "executor.failed":
      case "executor.skipped": {
        const ex = this.execution(id("executionId"));
        if (on.failures && ex) this.burst(`fail:${ex.batchId ?? ex.id}`, ex.id, (ids) => this.renderFailures(ids));
        return;
      }
      case "lanes.transfer": {
        const opId = id("operationId");
        // A transfer made on paper moves nothing: the paper deposits and batches around it already say so.
        if (on.confirmations && opId && data.paper !== true) this.burst(LANE_STARTS, opId, (ids) => this.renderLaneStarts(ids));
        return;
      }
      case "lanes.proposal": {
        const op = getBridgeOp(this.deps.store, id("operationId") ?? "");
        // The category that pings: the owner has to act for the strategy's lanes to be funded.
        if (on.failures && op?.kind === "lane") await this.notify(laneProposalMessage(this.transferItem(op), this.now()));
        return;
      }
      case "bridge.state": {
        const opId = id("operationId");
        const state = id("state");
        if (!opId) return;
        if (state === "RECOVERY_REQUIRED") {
          if (on.failures) await this.notify(this.renderBridgeRecovery(opId, id("note")));
        } else if ((state === "DELIVERED" || state === "FAILED") && on.confirmations) {
          const end = this.renderLaneEnd(opId, state);
          // An end never overtakes the start it belongs to, which may still be waiting to be merged.
          if (end) await this.flushBurst(LANE_STARTS);
          await this.notify(end);
        }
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
              wallet: this.deps.store.getWallet(first.walletId)?.label ?? "Wallet",
              // With the address: a key can rename a wallet, so a name alone doesn't say where it goes.
              recipient: `${id("recipient") ? `${id("recipient")} ` : ""}(${shortAddress(id("to") ?? "")})`,
              items: sends.map((x) => ({ amount: this.amount(x.chain, x.assetIn, x.amountIn), symbol: this.symbol(x.chain, x.assetIn) })),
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
        const w = this.deps.store.getWallet(id("walletId") ?? "");
        const s = this.deps.store.getStrategy(id("strategyId") ?? "");
        const asset = id("asset");
        if (!w || !s || !asset) return;
        await this.notify(
          keyFundMessage(
            {
              key: id("keyName") ?? "?",
              wallet: w.label,
              strategy: s.name,
              item: { amount: this.amount(w.chain, asset, id("amount") ?? "0"), symbol: this.symbol(w.chain, asset) },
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
        await this.notify(killSwitchMessage(ev.level === "error", by, this.now()));
        return;
      }
      case "auth.audit": {
        const kind = id("kind");
        const address = id("address");
        if (kind && address)
          await this.notify(signInWalletMessage(ev.message.endsWith("linked") && !ev.message.endsWith("unlinked"), kind, address, this.now()));
        return;
      }
      case "vault":
        if (ev.message.startsWith("Vault locked")) await this.notify(vaultLockedMessage(this.now()));
        return;
      case "books.mismatch": {
        const items = z.array(BooksMismatch).safeParse(data.mismatches);
        if (on.failures && items.success) await this.notify(booksMismatchMessage(items.data, this.now()));
        return;
      }
      case "books.agree":
        if (on.failures) await this.notify(booksAgreeMessage(this.now()));
        return;
      case "operation.stuck": {
        const items = z.array(StuckOperation).safeParse(data.stuck);
        // A bridge that stopped was told the moment it did (bridge.state).
        const news = (items.data ?? []).filter((s) => s.kind !== "bridge" || getBridgeOp(this.deps.store, s.id)?.state !== "RECOVERY_REQUIRED");
        // Money behind the locked vault: one reminder until it is unlocked, whatever the setting, like the lock itself.
        const lock = this.deps.store.getKv<{ reminded: boolean }>(LOCK_KV);
        // The first message still waits for the network (watchLock): it is sent then, and says the same.
        const unsaid = lock === null && this.buysWait();
        const told = news.filter((s) => (s.reason === "vault_locked" ? !unsaid && !lock?.reminded : on.failures));
        if (told.some((s) => s.reason === "vault_locked")) this.deps.store.setKv(LOCK_KV, { reminded: true });
        if (told.length > 0) await this.notify(stuckMessage(told, this.now()));
        return;
      }
      case "monitor.unchecked": {
        const above = z.array(z.string()).catch([]).parse(data.above);
        const [wallet, from, to] = [this.deps.store.getWallet(id("walletId") ?? ""), id("from"), id("to")];
        if (wallet && from && to)
          await this.notify(
            uncheckedRangeMessage({ wallet: wallet.label, address: wallet.address, chain: CHAINS[wallet.chain].name, from, to, above }, this.now()),
          );
        return;
      }
      case "monitor.unexplained":
        // Coin that arrived with no visible transfer is not invested by itself: the owner has to know it is sitting there.
        await this.notify({ silent: true, text: `<b>⚠️ Unexplained arrival</b>\n${esc(ev.message)}\n\n<i>${esc(hhmm(this.now()))}</i>` });
        return;
    }
  }

  private execution(id: string | null): ExecutionRow | null {
    return id ? this.deps.store.getExecution(id) : null;
  }

  private burst(key: string, id: string, render: Burst["render"]): void {
    const b = this.bursts.get(key) ?? { ids: new Set<string>(), timer: null, firstAt: Date.now(), render };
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
      await this.notify(await b.render([...b.ids]));
    } catch (err) {
      this.warn(`Notification failed: ${this.clean(err)}`);
    }
  }

  /** Sends everything waiting to be merged now (tests, shutdown). */
  async flushBursts(): Promise<void> {
    for (const key of [...this.bursts.keys()]) await this.flushBurst(key);
  }

  private async renderDeposits(ids: string[], message = depositMessage): Promise<OutMessage | null> {
    const items: DepositItem[] = [];
    for (const id of ids) {
      const d = this.deps.store.getDeposit(id);
      if (!d) continue;
      const w = this.deps.store.getWallet(d.walletId);
      items.push({
        amount: this.amount(d.chain, d.asset, d.amount),
        symbol: this.symbol(d.chain, d.asset),
        usdValue: d.usdValue,
        walletLabel: w?.label ?? "wallet",
        chainName: CHAINS[d.chain].name,
        txUrl: explorerUrl(d.chain, "tx", d.txHash),
        pending: d.status === "pending",
        simulated: d.simulated,
      });
    }
    return items.length ? message(items, this.now()) : null;
  }

  private async renderBatch(batchId: string): Promise<OutMessage | null> {
    const row = this.deps.store.db.prepare("SELECT strategy_id, basket_id, total_usd, plan FROM batches WHERE id = ?").get(batchId) as
      | { strategy_id: string; basket_id: string | null; total_usd: number | null; plan: string }
      | undefined;
    if (!row) return null;
    const s = this.deps.store.getStrategy(row.strategy_id);
    if (!s) return null;
    const plan = JSON.parse(row.plan) as { legs?: { token: string; shareBps: number }[]; simulated?: boolean };
    const legs = (plan.legs ?? []).map((l) => ({
      symbol: this.symbol(s.chain, l.token),
      weightPct: Math.round(l.shareBps / 10) / 10,
      usdValue: row.total_usd !== null ? (row.total_usd * l.shareBps) / 10_000 : null,
    }));
    const simulated = plan.simulated === true;
    return batchMessage(
      {
        strategy: s.name,
        basket: (row.basket_id && this.deps.store.getBasket(row.basket_id)?.name) || "basket",
        chainName: CHAINS[s.chain].name,
        totalUsd: row.total_usd,
        legs,
        simulated,
        paper: s.chain === "mock" || simulated || this.isPaperNow(),
      },
      this.now(),
    );
  }

  private async renderBuys(ids: string[]): Promise<OutMessage | null> {
    const list = ids.map((i) => this.deps.store.getExecution(i)).filter((e): e is ExecutionRow => e !== null);
    if (!list.length) return null;
    const first = list[0]!;
    const items: BuyItem[] = list.map((e) => ({
      amountIn: this.amount(e.chain, e.assetIn, e.amountIn),
      symbolIn: this.symbol(e.chain, e.assetIn),
      amountOut: e.actualOut && e.assetOut ? this.amount(e.chain, e.assetOut, e.actualOut) : "?",
      symbolOut: e.assetOut ? this.symbol(e.chain, e.assetOut) : "?",
      route: e.route ?? e.dex,
      feeUsd: e.feeUsd,
      txUrl: e.txHash && e.mode === "live" ? explorerUrl(e.chain, "tx", e.txHash) : null,
      paper: e.mode === "paper",
      paidTo: e.delivery === "direct" && e.toAddress ? this.recipientName(e.chain, e.toAddress) : null,
      // A measured amount is a receipt; without one the stored amount is the guaranteed minimum and is worded as such.
      measured: e.mode === "paper" || e.params.outMeasured !== false,
    }));
    const strategy = first.strategyId ? (this.deps.store.getStrategy(first.strategyId)?.name ?? null) : "Manual buy";
    return buysMessage(strategy, CHAINS[first.chain].name, items, this.now());
  }

  /** The address-book name of a recipient, or its shortened address. */
  private recipientName(chain: ChainKey, address: string): string {
    const label = addressBook(this.deps.store).find((a) => a.chain === chain && a.address.toLowerCase() === address.toLowerCase())?.label;
    return label ?? `${address.slice(0, 6)}…${address.slice(-4)}`;
  }

  private transferItem(op: BridgeOpRow): TransferItem {
    const { store } = this.deps;
    return {
      strategy: op.kind === "lane" ? (store.getStrategy(op.strategyId ?? "")?.name ?? "A deleted strategy") : null,
      amount: this.amount(op.sourceChain, op.sourceAsset, op.amount),
      symbol: this.symbol(op.sourceChain, op.sourceAsset),
      destSymbol: this.symbol(op.destChain, op.destAsset),
      fromChain: CHAINS[op.sourceChain].name,
      toChain: CHAINS[op.destChain].name,
    };
  }

  private async renderLaneStarts(ids: string[]): Promise<OutMessage | null> {
    const ops = ids.map((i) => getBridgeOp(this.deps.store, i)).filter((o): o is BridgeOpRow => o !== null && o.kind === "lane" && o.mode === "live");
    return ops.length
      ? laneStartedMessage(
          ops.map((o) => this.transferItem(o)),
          this.now(),
        )
      : null;
  }

  /** Any bridge, lane or manual. The why is the operation's own error; the event's note is the generic line of the state. */
  private renderBridgeRecovery(opId: string, eventNote: string | null): OutMessage | null {
    const op = getBridgeOp(this.deps.store, opId);
    return op
      ? bridgeRecoveryMessage(this.transferItem(op), op.error ? transferReason(op.state, op.error) : (op.note ?? eventNote ?? "unknown reason"), this.now())
      : null;
  }

  /** How a live lane transfer ended; null for anything else (a bridge of the owner's, paper, or one the owner settled as lost). */
  private renderLaneEnd(opId: string, state: "DELIVERED" | "FAILED"): OutMessage | null {
    const op = getBridgeOp(this.deps.store, opId);
    if (!op || op.kind !== "lane" || op.mode !== "live") return null;
    const item = this.transferItem(op);
    if (state === "FAILED" && moveRetry(this.deps.store, op)) return laneFinishedMessage("retrying", item, this.now());
    if (state === "FAILED") return laneFinishedMessage("failed", { ...item, reason: op.error ? transferReason(op.state, op.error) : null }, this.now());
    // Where the money was credited tells an arrival from a refund; nothing was credited when the owner settled it as lost.
    const credit = this.deps.store.db.prepare("SELECT wallet_id, amount FROM credits WHERE transferred_from = ?").get(op.id) as
      | { wallet_id: string; amount: string }
      | undefined;
    if (!credit) return null;
    const refunded = credit.wallet_id === op.sourceWalletId;
    const [chain, asset] = refunded ? [op.sourceChain, op.sourceAsset] : [op.destChain, op.destAsset];
    return laneFinishedMessage(
      refunded ? "refunded" : "delivered",
      { ...item, received: this.amount(chain, asset, credit.amount), receivedSymbol: this.symbol(chain, asset) },
      this.now(),
    );
  }

  private async renderFailures(ids: string[]): Promise<OutMessage | null> {
    const list = ids.map((i) => this.deps.store.getExecution(i)).filter((e): e is ExecutionRow => e !== null);
    if (!list.length) return null;
    const first = list[0]!;
    const items: FailureItem[] = list.map((e) => ({
      what: `${e.kind.replace("_", " ")} ${this.symbol(e.chain, e.assetIn)}${e.assetOut ? ` → ${this.symbol(e.chain, e.assetOut)}` : ""}`,
      reason: e.error ? coded(e.error, typeof e.params.errorCode === "string" ? e.params.errorCode : null) : "unknown error",
      skipped: e.status === "skipped",
      paper: e.mode === "paper",
      txUrl: e.txHash && e.mode === "live" ? explorerUrl(e.chain, "tx", e.txHash) : null,
    }));
    const strategy = first.strategyId ? (this.deps.store.getStrategy(first.strategyId)?.name ?? null) : null;
    return failuresMessage(strategy, CHAINS[first.chain].name, items, this.now());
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
      return;
    }
    const last = this.lowGasAt.get(w.id);
    if (last !== undefined && Date.now() - last < LOW_GAS_COOLDOWN_MS) return;
    this.lowGasAt.set(w.id, Date.now());
    const fee = await driver.estimateSwapFee("economy").catch(() => null);
    const meta = CHAINS[w.chain];
    await this.notify(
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
    if (!cfg?.boundUserId || !{ ...DEFAULT_NOTIFICATIONS, ...cfg.notifications }.lowGas) return;
    const wallets = new Set(
      this.deps.store
        .listStrategies()
        .filter((s) => s.enabled)
        .flatMap((s) => [s.walletId, ...this.deps.store.lanesOf(s).map((l) => l.walletId)]),
    );
    for (const id of wallets) await this.checkGas(id).catch(() => undefined);
  }

  /** Fires within ten minutes after the configured UTC time, once per day (remembered across restarts). */
  async maybeDailySummary(): Promise<boolean> {
    const cfg = this.config();
    if (!cfg?.boundUserId) return false;
    const on = { ...DEFAULT_NOTIFICATIONS, ...cfg.notifications };
    if (!on.dailySummary) return false;
    const now = this.now();
    const day = now.toISOString().slice(0, 10);
    const [h, m] = on.dailySummaryAtUtc.split(":").map(Number) as [number, number];
    const minutes = now.getUTCHours() * 60 + now.getUTCMinutes() - (h * 60 + m);
    if (minutes < 0 || minutes >= 10 || this.deps.store.getKv<string>(SUMMARY_KV) === day) return false;
    this.deps.store.setKv(SUMMARY_KV, day);
    await this.notify(await this.dailySummary());
    return true;
  }

  async dailySummary(): Promise<OutMessage> {
    const paper = this.isPaperNow();
    const since = new Date(this.now().getTime() - 86_400_000).toISOString();
    const db = this.deps.store.db;
    const modeFilter = paper ? "" : "AND mode = 'live'";
    const dep = db
      .prepare(
        "SELECT COUNT(*) n, COALESCE(SUM(usd_value), 0) usd FROM deposits WHERE detected_at >= ? AND status != 'ignored' AND (note IS NULL OR note != 'lane:held')",
      )
      .get(since) as {
      n: number;
      usd: number;
    };
    const ex = db
      .prepare(
        `SELECT SUM(CASE WHEN status = 'confirmed' AND ${NOT_CONVERSION} THEN 1 ELSE 0 END) buys,
         COALESCE(SUM(CASE WHEN status = 'confirmed' AND ${NOT_CONVERSION} THEN usd_value END), 0) volume,
         COALESCE(SUM(fee_usd), 0) fees,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) failed
       FROM executions WHERE kind IN ('auto_buy','manual_buy') AND created_at >= ? ${modeFilter}`,
      )
      .get(since) as { buys: number | null; volume: number; fees: number; failed: number | null };
    const totals = await this.deps
      .analytics(paper)
      .then((a) => a.totals)
      .catch(() => null);
    return dailySummaryMessage(
      {
        paper,
        deposits: Number(dep.n),
        depositsUsd: Number(dep.usd),
        buys: Number(ex.buys ?? 0),
        volumeUsd: Number(ex.volume),
        feesUsd: Number(ex.fees),
        failed: Number(ex.failed ?? 0),
        pnlUsd: totals?.pnlUsd ?? null,
        pnlPct: totals && totals.pnlUsd !== null && totals.investedUsd > 0 ? (totals.pnlUsd / totals.investedUsd) * 100 : null,
      },
      this.now(),
    );
  }

  private async notify(msg: OutMessage | null): Promise<void> {
    const cfg = this.config();
    if (!msg || !cfg?.boundUserId || !(await this.loadToken())) return;
    try {
      await this.send(cfg.boundUserId, msg);
    } catch (err) {
      if (err instanceof TelegramApiError && err.code === 403) this.lastError = "The owner blocked the bot. Open it and press Start.";
      this.warn(`Notification not delivered: ${this.clean(err)}`);
    }
  }

  // ================================================================== outbound

  /**
   * Sends go out one at a time, at most one per minIntervalMs. A send that errors without a Telegram
   * answer (network, timeout) is not retried: its outcome is unknown and a retry could duplicate it.
   */
  private send(chatId: string, msg: OutMessage, signal?: AbortSignal): Promise<unknown> {
    return this.enqueue(() =>
      this.call(
        "sendMessage",
        {
          chat_id: Number(chatId),
          text: msg.text,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          disable_notification: msg.silent,
          ...(msg.keyboard ? { reply_markup: msg.keyboard } : {}),
        },
        signal,
      ),
    );
  }

  private edit(chatId: string, messageId: number, text: string, keyboard?: InlineKeyboard): Promise<unknown> {
    return this.enqueue(() =>
      this.call("editMessageText", {
        chat_id: Number(chatId),
        message_id: messageId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: keyboard ?? { inline_keyboard: [] },
      }).catch((err) => {
        if (err instanceof TelegramApiError && /message is not modified/i.test(err.message)) return null;
        throw err;
      }),
    );
  }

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

  private async call<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    if (!(await this.loadToken())) throw new Error(this.lastError ?? "Bot token unavailable");
    return this.request<T>(this.token!, method, params, signal);
  }

  /** One Bot API call. A 429 was refused by Telegram, so it is safe to repeat after retry_after. */
  private async request<T>(token: string, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.apiBase}/bot${token}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(params),
          signal,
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
      if (code === 429 && retryAfter !== null && attempt < MAX_429_RETRIES) {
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

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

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
