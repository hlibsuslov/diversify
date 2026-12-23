import type { Store } from "../db/store.ts";
import { CB, type InlineKeyboard, type OutMessage } from "./telegram-format.ts";
import { fitCaption, type DailySummary, type RichBlock, type Screen } from "./telegram-screens.ts";

/**
 * The bot's messages in the owner's chat, so that there are few of them: one panel that is edited, one card a day that is edited, and one
 * alert per cause, which a newer one replaces and a solved one closes. Their ids live in the database: a restart edits the same ones.
 */

export const CHAT_KV = "telegram.chat";
/** Telegram deletes a bot's message for 48 hours after it was sent; an older one only loses its buttons. */
const DELETABLE_MS = 47 * 3600_000;
const MAX_ALERTS = 50;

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

export interface Picture {
  /** Of what it is drawn from: the same picture is neither drawn nor sent twice. */
  hash: string;
  png: () => Buffer;
}
/** A message by its id and when it was sent (ms). */
export interface Sent {
  id: number;
  at: number;
}
export interface DayMessage extends Sent {
  /** The day it is for, YYYY-MM-DD, and when that day began. */
  day: string;
  since: string;
  text: string;
  quiet: boolean;
  summary: DailySummary | null;
}
interface ChatState {
  chat: string;
  /** `picture`: the hash of the one it shows; null: it is a text message. */
  panel: (Sent & { picture: string | null }) | null;
  /** The last picture Telegram has, to be sent again by its id. */
  picture: { hash: string; fileId: string } | null;
  day: DayMessage | null;
  alerts: Record<string, Sent>;
  /** Closed alerts, deleted when the next day begins. */
  closed: Sent[];
}

export interface SendOptions {
  signal?: AbortSignal | undefined;
  /** To a chat that is not (or no longer) the bound one: a goodbye, or why a code didn't bind. */
  unbound?: boolean;
}
/** One Bot API call. `file` goes as the part "picture"; `paced` calls wait their turn (about one message a second in a chat). */
export type ChatApi = <T>(method: string, params: Record<string, unknown>, opts?: { file?: Buffer | undefined; paced?: boolean } & SendOptions) => Promise<T>;

interface TgSent {
  message_id: number;
  photo?: { file_id: string }[];
}

const refused = (err: unknown, what: RegExp) => err instanceof TelegramApiError && err.code === 400 && what.test(err.message);
const isSame = (err: unknown) => refused(err, /message is not modified/i);
const isGone = (err: unknown) => refused(err, /message to edit not found|message can't be edited|MESSAGE_ID_INVALID/i);
/** Telegram, or a Bot API server older than 10.1, does not take the rich message. */
const noRich = (err: unknown) => err instanceof TelegramApiError && (err.code === 400 || err.code === 404);
const richMessage = (blocks: RichBlock[]) => ({ blocks, skip_entity_detection: true });
const NO_BUTTONS: InlineKeyboard = { inline_keyboard: [] };

export class BotChat {
  private store: Store;
  private api: ChatApi;
  private now: () => Date;
  private bound: () => string | null;
  private sending = new Map<string, Promise<void>>();
  private picture: () => Promise<Picture | null>;

  constructor(deps: { store: Store; api: ChatApi; now: () => Date; bound: () => string | null; picture: () => Promise<Picture | null> }) {
    this.store = deps.store;
    this.api = deps.api;
    this.now = deps.now;
    this.bound = deps.bound;
    this.picture = deps.picture;
  }

  state(chat: string): ChatState {
    const s = this.store.getKv<ChatState>(CHAT_KV);
    return s?.chat === chat ? s : { chat, panel: null, picture: null, day: null, alerts: {}, closed: [] };
  }
  /** Read and written with nothing in between: messages of two kinds are sent at the same time. */
  update(chat: string, change: (s: ChatState) => void): void {
    if (this.bound() !== chat) return; // the bot moved to another account while this was being sent
    const s = this.state(chat);
    change(s);
    this.store.setKv(CHAT_KV, s);
  }

  // ------------------------------------------------------------------ plain messages

  /** An error without Telegram's answer is not retried: whether it was sent is unknown, and a retry could send it twice. */
  async send(chat: string, msg: OutMessage, opts: SendOptions = {}): Promise<Sent> {
    const sent = await this.api<TgSent>(
      "sendMessage",
      {
        chat_id: Number(chat),
        text: msg.text,
        ...PLAIN,
        disable_notification: msg.silent,
        ...(msg.keyboard ? { reply_markup: msg.keyboard } : {}),
      },
      { paced: true, ...opts },
    );
    return { id: sent.message_id, at: this.now().getTime() };
  }

  async editText(chat: string, id: number, text: string, keyboard: InlineKeyboard = NO_BUTTONS): Promise<void> {
    await this.edit("editMessageText", { chat_id: Number(chat), message_id: id, text, ...PLAIN, reply_markup: keyboard });
  }

  private async edit(method: string, params: Record<string, unknown>, file?: Buffer): Promise<TgSent | null> {
    try {
      return await this.api<TgSent>(method, params, { paced: true, file });
    } catch (err) {
      if (isSame(err)) return null;
      throw err;
    }
  }

  /** Takes messages out of the chat, best effort. One too old to delete keeps its text and loses its buttons. */
  async discard(chat: string, messages: Sent[]): Promise<void> {
    const now = this.now().getTime();
    const young = messages.filter((m) => now - m.at < DELETABLE_MS).map((m) => m.id);
    const old = messages.filter((m) => now - m.at >= DELETABLE_MS);
    if (young.length > 0) await this.api("deleteMessages", { chat_id: Number(chat), message_ids: young.slice(0, 100) }).catch(() => undefined);
    for (const m of old) await this.api("editMessageReplyMarkup", { chat_id: Number(chat), message_id: m.id, reply_markup: NO_BUTTONS }).catch(() => undefined);
  }

  // ------------------------------------------------------------------ the panel

  /** A new panel at the bottom of the chat; the one before it goes, with `remove` (the command that asked for it). */
  async open(chat: string, screen: Screen, remove: Sent[] = []): Promise<void> {
    const sent = await this.sendPanel(chat, screen);
    const before = this.state(chat).panel;
    this.update(chat, (s) => {
      s.panel = sent;
    });
    await this.discard(chat, [...(before ? [before] : []), ...remove]);
  }

  private async sendPanel(chat: string, screen: Screen): Promise<NonNullable<ChatState["panel"]>> {
    if (screen.rich) return this.sendRich(chat, screen, screen.rich);
    const caption = fitCaption(screen.text);
    const at = this.now().getTime();
    // Drawing one waits for the prices, so only a screen that is about them does: the emergency stop is asked for at once.
    const picture = screen.freshPicture ? await this.picture() : null;
    const kept = this.state(chat).picture;
    const source =
      picture && picture.hash !== kept?.hash
        ? { hash: picture.hash, photo: "attach://picture", file: picture.png() }
        : kept && { hash: kept.hash, photo: kept.fileId, file: undefined };
    if (source) {
      const params = { chat_id: Number(chat), photo: source.photo, caption, parse_mode: "HTML", disable_notification: true, reply_markup: screen.keyboard };
      try {
        const sent = await this.api<TgSent>("sendPhoto", params, { paced: true, file: source.file });
        this.keepPicture(chat, source.hash, sent);
        return { id: sent.message_id, at, picture: source.hash };
      } catch (err) {
        // Telegram refused the picture, so nothing was sent: the panel works without one.
        if (!(err instanceof TelegramApiError) || err.code !== 400) throw err;
        this.update(chat, (s) => {
          s.picture = null;
        });
      }
    }
    return { ...(await this.send(chat, { silent: true, text: caption, keyboard: screen.keyboard })), picture: null };
  }

  private async sendRich(chat: string, screen: Screen, blocks: RichBlock[]): Promise<NonNullable<ChatState["panel"]>> {
    const at = this.now().getTime();
    const params = { chat_id: Number(chat), rich_message: richMessage(blocks), disable_notification: true, reply_markup: screen.keyboard };
    try {
      const sent = await this.api<TgSent>("sendRichMessage", params, { paced: true });
      return { id: sent.message_id, at, picture: null };
    } catch (err) {
      // Refused, so nothing was sent: the same as plain text.
      if (!noRich(err)) throw err;
      return { ...(await this.send(chat, { silent: true, text: screen.text, keyboard: screen.keyboard })), picture: null };
    }
  }

  private async editRich(chat: string, id: number, screen: Screen, blocks: RichBlock[]): Promise<void> {
    try {
      await this.edit("editMessageText", { chat_id: Number(chat), message_id: id, rich_message: richMessage(blocks), reply_markup: screen.keyboard });
    } catch (err) {
      if (isGone(err) || !noRich(err)) throw err;
      await this.editText(chat, id, screen.text, screen.keyboard);
    }
  }

  /**
   * The screen in the message whose button was pressed when that is the panel. A button of any other message opens a new panel, and that
   * message goes, unless `keep` (an alert the owner has not dismissed).
   */
  async show(chat: string, pressed: Sent | null, screen: Screen, keep = false): Promise<void> {
    const panel = this.state(chat).panel;
    if (!panel || pressed?.id !== panel.id) return this.open(chat, screen, pressed && !keep ? [pressed] : []);
    // Telegram turns text and a rich message into each other and into a picture, but a picture stays one.
    if (screen.rich && panel.picture !== null) return this.open(chat, screen);
    try {
      if (screen.rich) return await this.editRich(chat, panel.id, screen, screen.rich);
      if (screen.freshPicture && (await this.newPicture(chat, panel, screen))) return;
      const caption = fitCaption(screen.text);
      if (panel.picture === null) await this.editText(chat, panel.id, caption, screen.keyboard);
      else await this.edit("editMessageCaption", { chat_id: Number(chat), message_id: panel.id, caption, parse_mode: "HTML", reply_markup: screen.keyboard });
    } catch (err) {
      if (!isGone(err)) throw err;
      await this.open(chat, screen);
    }
  }

  /** Changes the panel's picture with its text; false when there is no newer one, or Telegram refused it. */
  private async newPicture(chat: string, panel: NonNullable<ChatState["panel"]>, screen: Screen): Promise<boolean> {
    const picture = await this.picture();
    if (!picture || picture.hash === panel.picture) return false;
    const kept = this.state(chat).picture;
    const fileId = kept?.hash === picture.hash ? kept.fileId : null;
    const media = { type: "photo", media: fileId ?? "attach://picture", caption: fitCaption(screen.text), parse_mode: "HTML" };
    try {
      const sent = await this.edit(
        "editMessageMedia",
        { chat_id: Number(chat), message_id: panel.id, media, reply_markup: screen.keyboard },
        fileId ? undefined : picture.png(),
      );
      if (sent) this.keepPicture(chat, picture.hash, sent);
      this.update(chat, (s) => {
        if (s.panel?.id === panel.id) s.panel.picture = picture.hash;
      });
      return true;
    } catch (err) {
      if (isGone(err) || !(err instanceof TelegramApiError) || err.code !== 400) throw err;
      return false;
    }
  }

  private keepPicture(chat: string, hash: string, sent: TgSent): void {
    const fileId = sent.photo?.at(-1)?.file_id;
    if (fileId)
      this.update(chat, (s) => {
        s.picture = { hash, fileId };
      });
  }

  // ------------------------------------------------------------------ alerts

  /** A message of its own, because an edit doesn't make a sound. It replaces the one the same cause had. */
  async alert(chat: string, key: string, msg: OutMessage): Promise<void> {
    const sending = this.sendAlert(chat, key, msg);
    this.sending.set(key, sending);
    try {
      await sending;
    } finally {
      if (this.sending.get(key) === sending) this.sending.delete(key);
    }
  }
  private async sendAlert(chat: string, key: string, msg: OutMessage): Promise<void> {
    const rows = msg.keyboard?.inline_keyboard ?? [];
    const sent = await this.send(chat, { ...msg, keyboard: { inline_keyboard: [...rows, [{ text: "Dismiss", callback_data: CB.dismiss }]] } });
    const before = this.state(chat).alerts[key];
    this.update(chat, (s) => {
      delete s.alerts[key]; // so that it is the newest again
      s.alerts[key] = sent;
      for (const old of Object.keys(s.alerts).slice(0, -MAX_ALERTS)) delete s.alerts[old];
    });
    if (before) await this.discard(chat, [before]);
  }

  alertKeys(chat: string, prefix: string): string[] {
    return Object.keys(this.state(chat).alerts).filter((k) => k.startsWith(prefix));
  }

  /** The cause is gone: the alert becomes one quiet line and leaves with the day. Nothing when there is none. */
  async close(chat: string, key: string, line: string): Promise<void> {
    // The cause may go while the alert still waits its turn: it is known by its id only once it is sent.
    await this.sending.get(key)?.catch(() => undefined);
    const alert = this.state(chat).alerts[key];
    if (!alert) return;
    this.update(chat, (s) => {
      delete s.alerts[key];
      s.closed = [...s.closed, alert].slice(-MAX_ALERTS);
    });
    await this.editText(chat, alert.id, line).catch((err: unknown) => {
      if (!isGone(err)) throw err;
    });
  }

  async dismiss(chat: string, message: Sent): Promise<void> {
    this.update(chat, (s) => {
      for (const [key, a] of Object.entries(s.alerts)) if (a.id === message.id) delete s.alerts[key];
    });
    await this.discard(chat, [message]);
  }

  // ------------------------------------------------------------------ the day's card

  /** Edits the card of the day it is for, or sends it when there is none (or the owner deleted it). */
  async saveDay(chat: string, card: Omit<DayMessage, "id" | "at">): Promise<void> {
    const before = this.state(chat).day;
    if (before?.day === card.day) {
      if (before.text === card.text) return;
      try {
        await this.editText(chat, before.id, card.text);
        this.update(chat, (s) => {
          s.day = { ...card, id: before.id, at: before.at };
        });
        return;
      } catch (err) {
        if (!isGone(err)) throw err;
      }
    }
    const sent = await this.send(chat, { silent: true, text: card.text });
    const { closed } = this.state(chat);
    this.update(chat, (s) => {
      s.day = { ...card, ...sent };
      s.closed = [];
    });
    // A day on which nothing happened leaves nothing behind.
    await this.discard(chat, [...(before && before.day !== card.day && before.quiet ? [before] : []), ...closed]);
  }
}

const PLAIN = { parse_mode: "HTML", link_preview_options: { is_disabled: true } };
