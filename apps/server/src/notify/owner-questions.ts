import { randomBytes } from "node:crypto";
import type { OwnerQuestion, OwnerQuestionCreate } from "@diversify/shared";
import type { Store } from "../db/store.ts";

/**
 * Questions agents put to the owner through the Telegram bot (MCP ask_owner). An answer is a fact an agent may read and nothing more: no
 * route looks at it, so a question that lies about what it is for gives its key no right it didn't have.
 */

const KV = "owner.questions";
/** Open at once, and asked in a day, per key: an agent can't bury the owner in them. */
const MAX_OPEN = 3;
const MAX_A_DAY = 20;
const DAY_MS = 86_400_000;
const RETAIN_MS = 7 * DAY_MS;

export interface StoredQuestion extends OwnerQuestion {
  keyId: string;
  keyName: string;
  /** Its message in the owner's chat, once sent. */
  messageId: number | null;
}

export class OwnerQuestions {
  private store: Store;
  constructor(store: Store) {
    this.store = store;
  }

  /** The new question, or why this key may not ask one now. */
  ask(key: { id: string; name: string }, input: OwnerQuestionCreate, now: Date): StoredQuestion | "too_many_open" | "too_many_today" {
    const mine = this.list(now).filter((q) => q.keyId === key.id);
    if (mine.filter((q) => q.status === "open").length >= MAX_OPEN) return "too_many_open";
    if (mine.filter((q) => now.getTime() - Date.parse(q.askedAt) < DAY_MS).length >= MAX_A_DAY) return "too_many_today";
    const q: StoredQuestion = {
      id: randomBytes(12).toString("base64url"),
      question: input.question,
      options: input.options,
      status: "open",
      answer: null,
      askedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + input.expiresInMin * 60_000).toISOString(),
      answeredAt: null,
      keyId: key.id,
      keyName: key.name,
      messageId: null,
    };
    this.save([...this.stored(), q], now);
    return q;
  }

  get(id: string, now: Date): StoredQuestion | null {
    return this.list(now).find((q) => q.id === id) ?? null;
  }

  sent(id: string, messageId: number): void {
    this.change(id, { messageId });
  }

  forget(id: string): void {
    this.store.setKv(
      KV,
      this.stored().filter((q) => q.id !== id),
    );
  }

  /** The first press counts; later ones, and any after its time, change nothing. Returns the question as it is now. */
  answer(id: string, option: number, now: Date): { question: StoredQuestion; changed: boolean } | null {
    const q = this.get(id, now);
    const answer = q?.options[option];
    if (!q || answer === undefined) return null;
    if (q.status !== "open") return { question: q, changed: false };
    this.change(id, { status: "answered", answer, answeredAt: now.toISOString() });
    return { question: { ...q, status: "answered", answer, answeredAt: now.toISOString() }, changed: true };
  }

  /** The chat they are in is no longer the owner's: nobody can answer those, and their messages are not touched again. */
  abandon(): void {
    this.store.setKv(
      KV,
      this.stored().map((q) => ({ ...q, messageId: null, status: q.status === "open" ? ("expired" as const) : q.status })),
    );
  }

  /** Those whose time has just run out, each returned once. */
  expire(now: Date): StoredQuestion[] {
    const late = this.stored().filter((q) => q.status === "open" && isLate(q, now));
    if (late.length > 0) this.save(this.list(now), now);
    return late.map((q) => ({ ...q, status: "expired" as const }));
  }

  private list(now: Date): StoredQuestion[] {
    return this.stored().map((q) => (q.status === "open" && isLate(q, now) ? { ...q, status: "expired" as const } : q));
  }
  private stored(): StoredQuestion[] {
    return this.store.getKv<StoredQuestion[]>(KV) ?? [];
  }
  private change(id: string, fields: Partial<StoredQuestion>): void {
    this.store.setKv(
      KV,
      this.stored().map((q) => (q.id === id ? { ...q, ...fields } : q)),
    );
  }
  private save(all: StoredQuestion[], now: Date): void {
    this.store.setKv(
      KV,
      all.filter((q) => now.getTime() - Date.parse(q.askedAt) < RETAIN_MS),
    );
  }
}

const isLate = (q: OwnerQuestion, now: Date) => Date.parse(q.expiresAt) <= now.getTime();
