import { readStored } from "@diversify/shared";
import { en } from "./en";
import { uk } from "./uk";

export type Locale = "en" | "uk";
export const LOCALES: readonly Locale[] = ["en", "uk"];
/** Native names, never translated: a reader must be able to find their own language. */
export const LOCALE_NAME: Record<Locale, string> = { en: "English", uk: "Українська" };
export const LOCALE_CODE: Record<Locale, string> = { en: "EN", uk: "UK" };
/** BCP 47 tag handed to Intl for each interface language. */
export const INTL_TAG: Record<Locale, string> = { en: "en-US", uk: "uk-UA" };

type Leaves<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];

/** Every dotted key of the English dictionary, for example "common.cancel". */
export type MessageKey = Leaves<typeof en>;
export type Vars = Record<string, string | number>;

export interface Translate {
  (key: MessageKey, vars?: Vars): string;
  /**
   * Picks a plural form. The message lists its forms separated by "|": "one | other" in English,
   * "one | few | many" in Ukrainian. `{count}` is filled in automatically.
   */
  plural(key: MessageKey, count: number, vars?: Vars): string;
}

function flatten(node: object, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [name, value] of Object.entries(node)) {
    if (typeof value === "string") out[prefix + name] = value;
    else flatten(value as object, `${prefix}${name}.`, out);
  }
  return out;
}

const TABLES: Record<Locale, Record<string, string>> = { en: flatten(en), uk: flatten(uk) };

const PLURAL_FORMS: Record<Locale, readonly Intl.LDMLPluralRule[]> = {
  en: ["one", "other"],
  uk: ["one", "few", "many"],
};

const pluralRules = new Map<Locale, Intl.PluralRules>();
export function pluralForm(locale: Locale, message: string, count: number): string {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(INTL_TAG[locale])));
  const forms = message.split("|").map((f) => f.trim());
  const index = PLURAL_FORMS[locale].indexOf(rules.select(count));
  return forms[Math.min(index < 0 ? forms.length - 1 : index, forms.length - 1)] ?? message;
}

function fill(message: string, vars: Vars | undefined): string {
  if (!vars) return message;
  return message.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

function makeTranslate(localeOf: () => Locale): Translate {
  const t = (key: MessageKey, vars?: Vars) => fill(TABLES[localeOf()][key] ?? key, vars);
  const plural = (key: MessageKey, count: number, vars?: Vars) => {
    const locale = localeOf();
    const message = TABLES[locale][key] ?? key;
    const shown = new Intl.NumberFormat(INTL_TAG[locale]).format(count);
    return fill(pluralForm(locale, message, count), { count: shown, ...vars });
  };
  return Object.assign(t, { plural });
}

const STORAGE_KEY = "diversify-locale";

function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "uk";
}

/** Saved choice first, then the browser language; English otherwise. */
function detectLocale(): Locale {
  try {
    const saved = readStored(localStorage, STORAGE_KEY);
    if (isLocale(saved)) return saved;
  } catch {
    // Storage can be blocked; fall through to the browser language.
  }
  return typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("uk") ? "uk" : "en";
}

function applyDocumentLang(locale: Locale) {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
}

let current: Locale = detectLocale();
applyDocumentLang(current);
const listeners = new Set<() => void>();

export const getLocale = (): Locale => current;

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setLocale(next: Locale) {
  if (next === current) return;
  current = next;
  applyDocumentLang(next);
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // The language still applies for this session.
  }
  for (const listener of listeners) listener();
}

/** Translators fixed to one language; the React hook hands out the one for the active locale. */
export const TRANSLATORS: Record<Locale, Translate> = {
  en: makeTranslate(() => "en"),
  uk: makeTranslate(() => "uk"),
};

/** Translates in the language active at call time. For code outside React (toasts, formatters). */
export const tNow: Translate = makeTranslate(getLocale);
