import { errorCodeOf, redactSecrets, UNKNOWN_ERROR_CODE } from "@diversify/shared";
import { errorCodeText } from "@/features/help/error-code-text";
import { formatDateTime, shortMiddle, withDollar } from "@/lib/format";
import { getLocale, INTL_TAG, pluralForm, tNow, type Locale, type MessageKey } from "../core";
import type { ServerTextEntry, ServerTextTable } from "./types";

let texts: ServerTextTable = [];
let loading: Promise<void> | null = null;

/**
 * Fetches the tables, which are large and not needed to paint the page. Every request waits for them before it hands over an answer
 * (lib/api.ts), so no text of the server is on screen before it can be worded. When they can't be fetched the answer goes through, its
 * texts are introduced as the server's, and the next request tries again.
 */
export function loadServerTexts(): Promise<void> {
  loading ??= import("./tables").then(
    (m) => {
      texts = m.SERVER_TEXTS;
      compiled = null;
      memo.clear();
    },
    () => {
      loading = null;
    },
  );
  return loading;
}

const KINDS = ["name", "num", "usd", "money", "time", "short", "list", "say"] as const;
export type SlotKind = (typeof KINDS)[number] | "plain" | "skip";
export interface Slot {
  name: string;
  kind: SlotKind;
}

/**
 * What must not be on screen even in a text nobody knows: secrets, a key in an address without a scheme, the server's own files and a
 * stack trace. The server redacts before it stores and sends; this is the panel's own check, for old records too.
 */
const clean = (text: string): string =>
  redactSecrets(text.split(/\n\s+at /)[0] ?? "")
    .replace(/\b((?:[\w-]+\.)+[a-z]{2,})(?::\d+)?\/[^\s"'<>)]*[\w-]{20,}[^\s"'<>)]*/gi, "$1")
    .replace(/(?:file:\/\/\/?)?\b[a-z]:[\\/][^\s"'<>)]+/gi, "[file]")
    .replace(/(?<![\w.:/])\/(?:app|data|etc|home|mnt|opt|proc|root|run|srv|tmp|usr|var|Users)\/[^\s"'<>),;]*/g, "[file]");

const SLOT = /\{(\w+)(?::(\w+))?\}/g;

/** A server text cut into its fixed parts and the slots between them. */
export function parseTemplate(template: string): { parts: string[]; slots: Slot[] } {
  const parts: string[] = [];
  const slots: Slot[] = [];
  let from = 0;
  for (const m of template.matchAll(SLOT)) {
    const name = m[1] ?? "";
    const kind = name === "_" ? "skip" : KINDS.find((k) => k === m[2]);
    if (m[2] && !kind) throw new Error(`Unknown slot kind in "${template}"`);
    parts.push(template.slice(from, m.index) + (kind === "usd" ? "$" : ""));
    slots.push({ name, kind: kind ?? "plain" });
    from = m.index + m[0].length;
  }
  parts.push(template.slice(from));
  return { parts, slots };
}

const VALUE: Record<SlotKind, string> = {
  // A "; " joins two texts, so it never stands inside a name.
  plain: "((?:(?!; )[\\s\\S])+?)",
  name: "((?:(?!; )[\\s\\S])+?)",
  short: "(\\S+?)",
  list: "([\\s\\S]+?)",
  say: "([\\s\\S]*?)",
  skip: "([\\s\\S]*?)",
  num: "([<~]?-?\\d(?:[\\d.,]*\\d)?)",
  usd: "([<~]?-?\\d(?:[\\d.,]*\\d)?)",
  money: "([<~]{0,2}-?\\$\\d(?:[\\d.,]*\\d)?)",
  time: "(\\d{4}-\\d\\d-\\d\\d[ T]\\d\\d:\\d\\d)",
};
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Compiled {
  entry: ServerTextEntry;
  re: RegExp;
  slots: Slot[];
  /** The longest fixed part: a cheap test before the pattern. */
  hint: string;
  /** Letters that are fixed: how much of a text a match really recognises. */
  weight: number;
}

let compiled: Compiled[] | null = null;
function table(): Compiled[] {
  compiled ??= texts
    .map((entry) => {
      const { parts, slots } = parseTemplate(entry[0]);
      const source = parts.map((p, i) => escapeRegExp(p) + (slots[i] ? VALUE[slots[i].kind] : "")).join("");
      return {
        entry,
        re: new RegExp(`^${source}$`),
        slots,
        hint: parts.reduce((a, b) => (b.length > a.length ? b : a), ""),
        weight: parts.join("").replace(/[^\p{L}]/gu, "").length,
      };
    })
    .sort((a, b) => b.weight - a.weight);
  return compiled;
}

/** Below this many fixed letters a pattern ("{why}: {what}") fits almost any text, so it counts only when it knows every part. */
const FIRM = 4;

interface Said {
  text: string;
  /** How well its least known part is known. */
  sure: Sure;
}
const RAW = 0; // stays as the server wrote it
const NAMED = 1; // named by its error code
const WORDED = 2; // every word is from the table
type Sure = typeof RAW | typeof NAMED | typeof WORDED;
/** What one step of `sure` is worth, in letters: a long sentence with a raw end says more than "Waiting: {why}" fully worded. */
const STEP = 10;

function amount(raw: string, dollars: boolean): string {
  const [, sign = "", digits = raw] = /^([<~]*-?)\$?(.*)$/.exec(raw) ?? [];
  const plain = digits.replace(/,/g, "");
  const decimals = plain.split(".")[1]?.length ?? 0;
  const value = Number(plain);
  const text = Number.isFinite(value)
    ? new Intl.NumberFormat(INTL_TAG[getLocale()], { minimumFractionDigits: decimals, maximumFractionDigits: Math.max(decimals, 0) }).format(value)
    : digits;
  return sign + (dollars ? withDollar(text) : text);
}

function names(raw: string): string {
  const items = raw.split(/, | and /);
  return new Intl.ListFormat(INTL_TAG[getLocale()], { type: "conjunction" }).format(items);
}

function slotValue(slot: Slot, raw: string): Said {
  const text = clean(raw);
  switch (slot.kind) {
    case "num":
      return { text: amount(raw, false), sure: WORDED };
    case "usd":
    case "money":
      return { text: amount(raw, true), sure: WORDED };
    case "time":
      return { text: formatDateTime(`${raw.replace(" ", "T")}:00Z`), sure: WORDED };
    case "short":
      return { text: shortMiddle(text), sure: WORDED };
    case "list":
      return { text: names(text), sure: WORDED };
    case "say":
      return part(raw);
    case "name": {
      const said = part(raw);
      return said.sure === WORDED ? said : { text, sure: WORDED };
    }
    default:
      return { text, sure: WORDED };
  }
}

const STARTS_CYRILLIC_WORD = /^[А-ЯІЇЄҐ](?=[а-яіїєґ'])/;

/** A sentence inside another: capital at the start of a sentence, small after a colon, one full stop. */
function place(before: string, value: string, after: string): string {
  const start = before === "" || /[.!?]\s$/.test(before);
  let text = start ? value.charAt(0).toUpperCase() + value.slice(1) : value.replace(STARTS_CYRILLIC_WORD, (c) => c.toLowerCase());
  if (/^[.,;:)]/.test(after)) text = text.replace(/\.$/, "");
  return text;
}

function word(c: Compiled, values: string[]): Said {
  const locale: Locale = getLocale();
  const wording = locale === "uk" ? c.entry[1] : (c.entry[2] ?? englishOf(c.entry[0]));
  const said = new Map<string, Said>();
  const raws = new Map<string, string>();
  let sure: Sure = WORDED;
  c.slots.forEach((slot, i) => {
    if (slot.kind === "skip" || said.has(slot.name)) return;
    const raw = values[i] ?? "";
    const value = slotValue(slot, raw);
    if (value.sure < sure) sure = value.sure;
    said.set(slot.name, value);
    raws.set(slot.name, raw);
  });
  const kinds = new Map(c.slots.map((s) => [s.name, s.kind]));
  let text = "";
  let from = 0;
  for (const m of wording.matchAll(/\{(\w+)(?:\|([^{}]*))?\}/g)) {
    text += wording.slice(from, m.index);
    from = m.index + m[0].length;
    const name = m[1] ?? "";
    const raw = raws.get(name) ?? "";
    if (m[2] !== undefined) text += pluralForm(locale, m[2], Number(raw.replace(/[^\d.]/g, "")));
    else if (kinds.get(name) === "say") text += place(text, said.get(name)?.text ?? "", wording.slice(from));
    else text += said.get(name)?.text ?? m[0];
  }
  return { text: text + wording.slice(from), sure };
}

/** The server's own words as a wording: the slots' kinds go. */
function englishOf(template: string): string {
  return template.replace(SLOT, (_, name: string) => (name === "_" ? "" : `{${name}}`));
}

function match(text: string): Said | null {
  let best: Said | null = null;
  let bestScore = 0;
  for (const c of table()) {
    // The heaviest come first, so nothing below can win any more.
    if (best && c.weight + WORDED * STEP <= bestScore) break;
    if (!text.includes(c.hint)) continue;
    const m = c.re.exec(text);
    if (!m) continue;
    const said = word(c, m.slice(1));
    if (c.weight < FIRM && said.sure === RAW) continue;
    const score = c.weight + said.sure * STEP;
    if (!best || score > bestScore) [best, bestScore] = [said, score];
  }
  return best;
}

/** The title of the error's public code, for a text of a provider or a chain that the table doesn't hold. */
function codeTitle(text: string): string | null {
  const code = errorCodeOf(text);
  return code && code !== UNKNOWN_ERROR_CODE ? errorCodeText(code, getLocale()).title : null;
}

function joined(text: string): Said | null {
  const wrapped = /^(\s*)\(([\s\S]+)\)$/.exec(text);
  if (wrapped) {
    const inside = part(wrapped[2] ?? "");
    return { text: `${wrapped[1] ?? ""}(${inside.text})`, sure: inside.sure };
  }
  if (text.includes("; ")) {
    const all = text.split("; ").map(part);
    if (all.every((s) => s.sure > RAW)) return { text: all.map((s) => s.text).join("; "), sure: all.some((s) => s.sure === NAMED) ? NAMED : WORDED };
  }
  const colon = text.indexOf(": ");
  if (colon > 0 && colon <= 40) {
    const rest = part(text.slice(colon + 2));
    if (rest.sure > RAW) return { text: `${clean(text.slice(0, colon))}: ${place(": ", rest.text, "")}`, sure: rest.sure };
  }
  return null;
}

/** Words of another program, cleaned of secrets; in Ukrainian the marks say that they are its own. */
const quoted = (text: string) => (getLocale() === "uk" && /[a-z]{3}/.test(text) ? `«${clean(text)}»` : clean(text));

/** A text inside another one. What nobody knows is quoted. */
function part(text: string): Said {
  if (text === "") return { text, sure: WORDED };
  if (/^[<~]{0,2}\$\d[\d.,]*$/.test(text)) return { text: amount(text, true), sure: WORDED };
  const found = match(text);
  if (found?.sure === WORDED) return found;
  const pieces = joined(text);
  if (pieces && pieces.sure > RAW) return pieces;
  if (found) return found;
  const title = codeTitle(text);
  if (title) return { text: title, sure: NAMED };
  return pieces ?? { text: quoted(text), sure: RAW };
}

/** Fastify joins every fault of a request; the first one is enough to act on. */
const firstFault = (text: string) => (/^(?:body|querystring|params)[ /]/.test(text) ? (text.split(/, (?=(?:body|querystring|params)[ /])/)[0] ?? text) : text);

const memo = new Map<string, string>();

/**
 * What the server said (a refusal, a wait, an event, a note of a preview), in the panel's language. Texts recorded long ago read
 * the same way. A text the table doesn't know is named by its error code, else `unknown` introduces it: a general sentence with
 * the text in it.
 */
export function serverText(text: string, unknown?: MessageKey): string;
export function serverText(text: string | null | undefined, unknown?: MessageKey): string | null;
export function serverText(text: string | null | undefined, unknown: MessageKey = "api.serverNote"): string | null {
  if (!text) return text ?? null;
  const locale = getLocale();
  const key = `${locale}\n${unknown}\n${text}`;
  const cached = memo.get(key);
  if (cached !== undefined) return cached;
  const trimmed = firstFault(text.trim());
  const said = match(trimmed) ?? joined(trimmed);
  const result = said ? said.text : (codeTitle(trimmed) ?? (locale === "en" ? clean(trimmed) : tNow(unknown, { text: clean(trimmed) })));
  if (memo.size > 2000) memo.clear();
  memo.set(key, result);
  return result;
}
