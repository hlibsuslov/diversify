import type { RichBlock } from "../../src/notify/telegram-screens.ts";
import "../cheap-kdf.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../../src/api/http.ts";
import { analytics } from "../../src/api/routes-strategies.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { TELEGRAM_KV, TelegramBot, type TelegramConfig, type TelegramOptions, type TgUpdate } from "../../src/notify/telegram.ts";

export const TOKEN = "123456789:AAH-test_token_value_abcdefghijklmnop";
export const PASSWORD = "correct horse battery staple";
export const OWNER = { id: 4242, username: "Owner_Name" };
export const STRANGER = { id: 666, username: "someone_else" };

type Reply = { status?: number; body: unknown };
export interface FakeTelegram {
  fetch: typeof fetch;
  /** `id`: the message it made or changed, when Telegram took it. */
  calls: { method: string; params: Record<string, unknown>; id?: number }[];
  /** Each getUpdates call takes the next batch; with none queued it waits until aborted, like a long poll. */
  updates: TgUpdate[][];
  /** One-shot replies per method, used before the defaults. */
  next: Map<string, (Reply | Error)[]>;
  /** New messages: a picture counts by its caption. */
  sent: () => { text: string; params: Record<string, unknown> }[];
  /** Everything put before the owner, new or edited in place, oldest first; `id` is the message it is in. */
  shown: () => { text: string; params: Record<string, unknown>; id: number; edited: boolean }[];
  /** The messages still in the chat, by id, as the owner sees them now. */
  chat: () => Map<number, { text: string; buttons: string[]; photo: boolean; rich?: true }>;
  of: (method: string) => Record<string, unknown>[];
}

export function fakeTelegram(): FakeTelegram {
  const calls: FakeTelegram["calls"] = [];
  const updates: TgUpdate[][] = [];
  const next = new Map<string, (Reply | Error)[]>();
  let messageId = 100;
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = url.slice(url.lastIndexOf("/") + 1);
    const params = init?.body instanceof FormData ? fromForm(init.body) : (JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    const call: FakeTelegram["calls"][number] = { method, params };
    calls.push(call);
    const queued = next.get(method)?.shift();
    if (queued instanceof Error) throw queued;
    const reply = queued ?? (await defaults(method, params, init?.signal ?? undefined));
    const result = (reply.body as { result?: { message_id?: number } } | undefined)?.result;
    if ((reply.status ?? 200) === 200) call.id = result?.message_id ?? Number(params.message_id);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  async function defaults(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Reply> {
    if (method === "getMe") return { body: { ok: true, result: { id: 123456789, is_bot: true, username: "diversify_test_bot" } } };
    if (method === "sendMessage" || method === "sendRichMessage") return { body: { ok: true, result: { message_id: ++messageId } } };
    if (method === "sendPhoto")
      return { body: { ok: true, result: { message_id: ++messageId, photo: [{ file_id: "small" }, { file_id: `file-${messageId}` }] } } };
    if (method === "editMessageMedia") return { body: { ok: true, result: { message_id: params.message_id, photo: [{ file_id: `file-e${calls.length}` }] } } };
    if (method.startsWith("editMessage")) return { body: { ok: true, result: { message_id: params.message_id } } };
    if (method === "getUpdates") {
      const batch = updates.shift();
      if (batch) return { body: { ok: true, result: batch } };
      await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    }
    return { body: { ok: true, result: true } };
  }

  return {
    fetch: fetchFn,
    calls,
    updates,
    next,
    sent: () => calls.filter((c) => SENDS.has(c.method)).map((c) => ({ text: textIn(c.params), params: c.params })),
    shown: () =>
      calls.flatMap((c) =>
        c.id !== undefined && (SENDS.has(c.method) || EDITS.has(c.method))
          ? [{ text: textIn(c.params), params: c.params, id: c.id, edited: EDITS.has(c.method) }]
          : [],
      ),
    chat: () => {
      const chat = new Map<number, { text: string; buttons: string[]; photo: boolean; rich?: true }>();
      for (const c of calls) {
        if (c.method === "deleteMessages") for (const id of c.params.message_ids as number[]) chat.delete(id);
        if (c.id === undefined) continue;
        const before = chat.get(c.id);
        if (SENDS.has(c.method) || (before && EDITS.has(c.method)))
          chat.set(c.id, {
            text: textIn(c.params),
            buttons: buttonsIn(c.params),
            photo: c.method === "sendPhoto" || c.method === "editMessageMedia" || (before?.photo ?? false),
            ...(c.params.rich_message ? { rich: true as const } : {}),
          });
        if (before && c.method === "editMessageReplyMarkup") chat.set(c.id, { ...before, buttons: buttonsIn(c.params) });
      }
      return chat;
    },
    of: (method) => calls.filter((c) => c.method === method).map((c) => c.params),
  };
}

const SENDS = new Set(["sendMessage", "sendRichMessage", "sendPhoto"]);
const EDITS = new Set(["editMessageText", "editMessageCaption", "editMessageMedia"]);

function textIn(params: Record<string, unknown>): string {
  if (params.rich_message) return richText(params.rich_message as { blocks: RichBlock[] });
  return String(params.text ?? params.caption ?? (params.media as { caption?: string } | undefined)?.caption);
}
/** A rich message as lines: the cells of a row are put between bars. */
function richText({ blocks }: { blocks: RichBlock[] }): string {
  const plain = (t: string | { text: string }) => (typeof t === "string" ? t : t.text);
  return blocks.map((b) => (b.type === "table" ? b.cells.map((r) => r.map((c) => plain(c.text)).join(" | ")).join("\n") : plain(b.text))).join("\n");
}
/** What the buttons of a message carry, in order. */
export function buttonsIn(params: Record<string, unknown>): string[] {
  const markup = params.reply_markup as { inline_keyboard: { callback_data?: string }[][] } | undefined;
  return (markup?.inline_keyboard ?? []).flat().flatMap((b) => (b.callback_data ? [b.callback_data] : []));
}
/** A multipart body as the JSON it stands for: the objects in it are sent as text. */
function fromForm(form: FormData): Record<string, unknown> {
  return Object.fromEntries(
    [...form].map(([k, v]) => {
      if (typeof v !== "string") return [k, v];
      try {
        return [k, JSON.parse(v) as unknown];
      } catch {
        return [k, v];
      }
    }),
  );
}

let seq = 1;
export function message(from: { id: number; username?: string }, text: string, chatType = "private"): TgUpdate {
  return {
    update_id: seq++,
    message: { message_id: seq, from: { ...from, is_bot: false }, chat: { id: chatType === "private" ? from.id : -100, type: chatType }, text },
  };
}
export function callback(from: { id: number; username?: string }, data: string, messageId = 55): TgUpdate {
  return {
    update_id: seq++,
    callback_query: { id: `cb${seq}`, from: { ...from, is_bot: false }, data, message: { message_id: messageId, chat: { id: from.id, type: "private" } } },
  };
}

export interface Harness {
  app: App;
  server: FastifyInstance;
  tg: FakeTelegram;
  bot: TelegramBot;
  sleeps: number[];
  call: <T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, body?: unknown) => Promise<{ status: number; body: T; raw: string }>;
  newBot: (opts?: TelegramOptions) => TelegramBot;
  close: () => Promise<void>;
}

export async function harness(opts: { unlock?: boolean } = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "diversify-tg-"));
  const config = loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" });
  const app = await createApp(config);
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
  const server = await buildServer(app);
  const tg = fakeTelegram();
  const sleeps: number[] = [];
  const newBot = (extra: TelegramOptions = {}) =>
    new TelegramBot(
      {
        config: app.config,
        store: app.store,
        bus: app.bus,
        vault: app.vault,
        chains: app.chains,
        prices: app.prices,
        scheduler: app.scheduler,
        monitor: app.monitor,
        analytics: (p) => analytics(app, "all", p),
        books: () => ({ mismatches: [], stuck: [], ...app.store.getKv<object>("test.books") }),
      },
      { fetch: tg.fetch, minIntervalMs: 0, burstMs: 60_000, sleep: async (ms) => void sleeps.push(ms), ...extra },
    );
  app.telegram = newBot();
  const call: Harness["call"] = async (method, url, body) => {
    const res = await server.inject({ method, url, payload: body as object });
    return { status: res.statusCode, body: res.json(), raw: res.body };
  };
  if (opts.unlock !== false) {
    const res = await call("POST", "/api/vault/init", { password: PASSWORD });
    if (res.status !== 200) throw new Error(res.raw);
  }
  return {
    app,
    server,
    tg,
    sleeps,
    call,
    newBot,
    get bot() {
      return app.telegram;
    },
    close: async () => {
      app.telegram.stop();
      await server.close();
      app.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** PUT the token and return the one-time bind code from the response. */
export async function configure(h: Harness, ownerUsername = "@owner_name"): Promise<string> {
  const res = await h.call<{ bind: { code: string } | null }>("PUT", "/api/integrations/telegram", { botToken: TOKEN, ownerUsername, password: PASSWORD });
  if (res.status !== 200 || !res.body.bind) throw new Error(res.raw);
  return res.body.bind.code;
}

/** PUT the token, then bind the owner through "/start <code>". */
export async function configureAndBind(h: Harness): Promise<void> {
  const code = await configure(h);
  await h.bot.handleUpdate(message(OWNER, `/start ${code}`));
}

/** Puts the saved token back into the vault, as versions before the key file kept it. */
export function sealInVault(h: Harness): void {
  const { sealedBy: _, ...cfg } = h.app.store.getKv<TelegramConfig>(TELEGRAM_KV)!;
  const sealedToken = h.app.vault.encrypt(Buffer.from(TOKEN, "utf8"), "telegram:bot-token").toString("base64");
  h.app.store.setKv(TELEGRAM_KV, { ...cfg, sealedToken });
  rmSync(join(h.app.config.dataDir, "telegram.key"), { force: true });
}

/** The day's card as the owner sees it now; empty when there is none. */
export function dayCard(h: Harness): string {
  return [...h.tg.chat().values()].findLast((m) => m.text.startsWith("<b>📅"))?.text ?? "";
}
/** The message the panel is in: the last new one that was not a report. */
export function panelId(h: Harness): number {
  const id = h.app.store.getKv<{ panel: { id: number } | null }>("telegram.chat")?.panel?.id;
  if (id === undefined) throw new Error("No panel yet");
  return id;
}
/** A press on a button of the panel. */
export const tap = (h: Harness, data: string) => h.bot.handleUpdate(callback(OWNER, data, panelId(h)));
