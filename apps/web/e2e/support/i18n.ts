/** Interface texts for assertions, taken from the panel's own dictionaries so a reworded string does not break a test. */
import type { Locale, MessageKey, Vars } from "../../src/lib/i18n/core.ts";
import { en } from "../../src/lib/i18n/en.ts";
import { uk } from "../../src/lib/i18n/uk.ts";

function flatten(node: object, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [name, value] of Object.entries(node)) {
    if (typeof value === "string") out[prefix + name] = value;
    else flatten(value as object, `${prefix}${name}.`, out);
  }
  return out;
}

const TABLES: Record<Locale, Record<string, string>> = { en: flatten(en), uk: flatten(uk) };

/** Every dictionary key, for spotting a key that reached the screen untranslated. */
export const MESSAGE_KEYS: ReadonlySet<string> = new Set(Object.keys(TABLES.en));

function fill(message: string, vars: Vars | undefined): string {
  return vars ? message.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : message;
}

/** The message as the panel shows it in `locale` (English by default). */
export function t(key: MessageKey, vars?: Vars, locale: Locale = "en"): string {
  const message = TABLES[locale][key];
  if (message === undefined) throw new Error(`No message ${key} in ${locale}`);
  return fill(message, vars);
}

/** Matches a message whatever its {placeholders} hold; for texts with values the test does not know in advance. */
export function tPattern(key: MessageKey, locale: Locale = "en"): RegExp {
  const parts = t(key, undefined, locale).split(/\{\w+\}/);
  return new RegExp(parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+?"));
}
