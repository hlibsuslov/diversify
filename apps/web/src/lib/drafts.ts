/**
 * Drafts of unsaved forms (a strategy's settings, a basket) kept in this browser's localStorage, so an edit survives closing the
 * window, moving to another page or a reload. A draft only ever refills its form: nothing is sent before the person presses Save.
 *
 * One record per account, environment, kind of form and entity: `diversify-draft:v1:<env>:<account>:<kind>:<id>` (`new` for an
 * entity not created yet). A record holds the form values, a fingerprint of the saved version it was made from (a changed
 * fingerprint means the draft is stale and must not refill the form on its own), when it was written and by which tab.
 * Records expire after DRAFT_TTL_MS. Damaged, expired or foreign-shaped records are dropped when read.
 *
 * Only form values belong here: never secrets, keys, passwords, signatures or recovery words. Fields whose names look like one are
 * stripped before writing, as a last line of defence.
 */

/** The part of the Web Storage API drafts use (window.localStorage in the browser). */
export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

export const DRAFT_PREFIX = "diversify-draft:v1:";
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The base of an entity that does not exist on the server yet. */
export const NEW_BASE = "new";

export type DraftKind = "strategy" | "basket";

export interface DraftRecord<T> {
  v: 1;
  /** Fingerprint of the saved version the draft was made from (NEW_BASE for a new entity). */
  base: string;
  /** Milliseconds since the epoch. */
  savedAt: number;
  /** The page load that wrote it, to tell an edit in another tab from our own. */
  tab: string;
  values: T;
}

/** Where a draft starts out: the same as the saved version, or made from an older one. */
export type DraftFreshness = "fresh" | "stale";

/** Whose drafts these are: one environment (mock, live) and one signed-in account. Another account never sees them. */
export function draftScope(env: string, account: string | null | undefined): string {
  return `${encodeURIComponent(env)}:${encodeURIComponent((account ?? "local").toLowerCase())}`;
}

export function draftKey(scope: string, kind: DraftKind, id: string): string {
  return `${DRAFT_PREFIX}${scope}:${kind}:${encodeURIComponent(id)}`;
}

/** JSON with object keys sorted, so two equal values always give the same text. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** A short, stable fingerprint of a value (FNV-1a over its stable JSON). Not a security hash: it only tells versions apart. */
export function fingerprint(value: unknown): string {
  const text = stableJson(value) ?? "";
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

const SECRET_FIELD = /pass(word|phrase)?|secret|private|mnemonic|seed|signature|api_?key|auth|otp|cookie|session/i;

/** The value with every field whose name looks like a secret removed, at any depth. */
export function withoutSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v: unknown) => withoutSecrets(v)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([k]) => !SECRET_FIELD.test(k))
        .map(([k, v]) => [k, withoutSecrets(v)]),
    ) as T;
  }
  return value;
}

/**
 * The fields of `defaults` taken from `raw` where they have the same kind (string, number, boolean, array of strings); a field
 * missing or of another kind keeps its default and unknown fields are dropped. Null when `raw` is not an object.
 */
export function pickKnown<T extends object>(defaults: T, raw: unknown): T | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const out = { ...defaults } as Record<string, unknown>;
  for (const [key, fallback] of Object.entries(defaults)) {
    const v = source[key];
    if (Array.isArray(fallback)) {
      if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[key] = [...v];
    } else if (typeof v === typeof fallback && (typeof v !== "number" || Number.isFinite(v))) {
      out[key] = v;
    }
  }
  return out as T;
}

function isRecord(raw: unknown): raw is DraftRecord<unknown> {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  return r.v === 1 && typeof r.base === "string" && typeof r.savedAt === "number" && Number.isFinite(r.savedAt) && typeof r.tab === "string" && "values" in r;
}

function forget(storage: DraftStorage, key: string) {
  try {
    storage.removeItem(key);
  } catch {
    /* storage blocked: nothing to forget */
  }
}

/** The stored record as written, or null (nothing there, damaged text, another shape, blocked storage). Does not check age. */
function readRaw(storage: DraftStorage, key: string): DraftRecord<unknown> | null {
  let text: string | null;
  try {
    text = storage.getItem(key);
  } catch {
    return null;
  }
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Reads a draft. Damaged, expired, foreign-shaped records, and values `sanitize` refuses, are deleted and give null.
 * `sanitize` turns the stored values into the form's shape (see pickKnown).
 */
export function readDraft<T>(storage: DraftStorage, key: string, sanitize: (raw: unknown) => T | null, now = Date.now()): DraftRecord<T> | null {
  const record = readRaw(storage, key);
  if (!record) {
    let present = false;
    try {
      present = storage.getItem(key) !== null;
    } catch {
      /* blocked */
    }
    if (present) forget(storage, key);
    return null;
  }
  if (now - record.savedAt > DRAFT_TTL_MS || record.savedAt > now + DRAFT_TTL_MS) {
    forget(storage, key);
    return null;
  }
  const values = sanitize(record.values);
  if (values === null) {
    forget(storage, key);
    return null;
  }
  return { ...record, values };
}

export function freshness(record: Pick<DraftRecord<unknown>, "base">, currentBase: string): DraftFreshness {
  return record.base === currentBase ? "fresh" : "stale";
}

/** "saved"; "failed" when the browser refused (blocked or full); "conflict" when another tab wrote a newer draft we have not seen. */
export type WriteResult = "saved" | "failed" | "conflict";

/**
 * Writes a draft. Unless `force`, a record another tab wrote after `seen` (the savedAt of the record this tab last read or
 * wrote, 0 for none) is not overwritten: the caller asks the person which one to keep.
 */
export function writeDraft<T>(storage: DraftStorage, key: string, record: DraftRecord<T>, seen: number, force = false): WriteResult {
  if (!force) {
    const current = readRaw(storage, key);
    if (current && current.tab !== record.tab && current.savedAt > seen) return "conflict";
  }
  try {
    storage.setItem(key, JSON.stringify({ ...record, values: withoutSecrets(record.values) }));
    return "saved";
  } catch {
    return "failed";
  }
}

export function clearDraft(storage: DraftStorage, key: string): void {
  forget(storage, key);
}

/** The ids that have a usable draft of one kind in one scope (for a "Draft" mark on their cards). */
export function draftIdsIn(storage: DraftStorage, scope: string, kind: DraftKind, now = Date.now()): Set<string> {
  const prefix = draftKey(scope, kind, "");
  const ids = new Set<string>();
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k?.startsWith(prefix)) continue;
      const record = readRaw(storage, k);
      if (record && now - record.savedAt <= DRAFT_TTL_MS) ids.add(decodeURIComponent(k.slice(prefix.length)));
    }
  } catch {
    /* storage blocked: no marks */
  }
  return ids;
}

/** Deletes every expired or damaged draft. Returns how many were removed. */
export function pruneDrafts(storage: DraftStorage, now = Date.now()): number {
  const keys: string[] = [];
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k?.startsWith(DRAFT_PREFIX)) keys.push(k);
    }
  } catch {
    return 0;
  }
  let removed = 0;
  for (const k of keys) {
    const record = readRaw(storage, k);
    if (!record || now - record.savedAt > DRAFT_TTL_MS) {
      forget(storage, k);
      removed++;
    }
  }
  return removed;
}

/**
 * idle: nothing to keep (the form matches the saved version). saving: a write is waiting for the typing to pause. saved: the draft
 * is in this browser. failed: the browser refused it (blocked or full), so leaving loses the edit. conflict: another tab wrote a
 * newer draft of the same thing; nothing is written until the person picks one.
 */
export type DraftStatus = "idle" | "saving" | "saved" | "failed" | "conflict";

/**
 * What a form says about its draft. restored: the form was refilled from a draft of the current saved version. stale / found: a
 * draft exists but was not used on its own (made before the last saved change, or the form opened with other values); the person
 * picks. conflict: another tab wrote a newer draft. failed: no draft could be kept.
 */
export type DraftNoticeState = "restored" | "stale" | "found" | "conflict" | "failed";

/** Which notice a form shows, from the offer waiting for a decision, whether the form was refilled, and the autosave status. */
export function draftNoticeState(offer: "stale" | "found" | null, restored: boolean, status: DraftStatus): DraftNoticeState | null {
  if (status === "conflict") return "conflict";
  if (status === "failed") return "failed";
  if (offer) return offer;
  return restored && status !== "idle" ? "restored" : null;
}
