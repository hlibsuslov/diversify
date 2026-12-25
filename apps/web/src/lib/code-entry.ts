/** What a code of one kind looks like: its groups and the characters it is made of. */
export interface CodeFormat {
  groups: readonly number[];
  letters: string;
  /** Characters no such code has, each read as the one it looks like. */
  same?: Readonly<Record<string, string>>;
}

/** What `diversify login` and `diversify connect` show (apps/server/src/api/device-login.ts): no vowels, no digits. */
export const DEVICE_CODE: CodeFormat = { groups: [4, 4], letters: "BCDFGHJKLMNPQRSTVWXZ" };
/** The first sign-in's code from the server log: hex, so an O can only be a zero and an I or an L a one. */
export const SETUP_CODE: CodeFormat = { groups: [4, 4, 4], letters: "0123456789ABCDEF", same: { O: "0", I: "1", L: "1" } };

export const codeLength = (format: CodeFormat): number => format.groups.reduce((sum, n) => sum + n, 0);

/** The key a Cyrillic letter sits on: a code can be typed without leaving the Ukrainian or Russian layout. */
const KEYS = new Map([..."йцукенгшщзфівапролдячсмитьы"].map((letter, i) => [letter.toUpperCase(), "QWERTYUIOPASDFGHJKLZXCVBNMS"[i]!]));

/** What was typed, key by key: upper case, only what such a code can hold. Not cut to its length. */
export const typedCode = (text: string, format: CodeFormat): string =>
  [...text.toUpperCase()]
    .map((c) => KEYS.get(c) ?? c)
    .map((c) => format.same?.[c] ?? c)
    .filter((c) => format.letters.includes(c))
    .join("");

/** Spaces and dashes only separate; anything else that is dropped was a mistake worth a word. */
export const isRefused = (text: string, format: CodeFormat): boolean => typedCode(text, format).length < text.replace(SEPARATORS, "").length;

const SEPARATORS = /[\s\u2010-\u2015-]/g;

/**
 * The code in a pasted text: the code itself however it is split, a part of one, or the line or the link it stands in. null when there is
 * none, so that a clipboard with something else in it doesn't fill the field with crumbs.
 */
export function pastedCode(text: string, format: CodeFormat): string | null {
  const upper = text.toUpperCase();
  // As printed first: words around it may themselves be made of its letters.
  for (const between of ["-", ""]) {
    const code = format.groups.map((n) => `[${format.letters}]{${n}}`).join(between);
    const found = new RegExp(`(?<![A-Z0-9]-?)${code}(?!-?[A-Z0-9])`).exec(upper);
    if (found) return found[0].replaceAll("-", "");
  }
  const bare = [...upper.replace(SEPARATORS, "")].map((c) => format.same?.[c] ?? c);
  const whole = bare.length > 0 && bare.length <= codeLength(format) && bare.every((c) => format.letters.includes(c));
  return whole ? bare.join("") : null;
}

/** As it is printed: BCDF-GHJK. */
export function formatCode(code: string, format: CodeFormat): string {
  let from = 0;
  return format.groups
    .map((n) => {
      from += n;
      return code.slice(from - n, from);
    })
    .filter(Boolean)
    .join("-");
}
