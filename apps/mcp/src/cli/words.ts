import { friendlyOf, type Field } from "./args.ts";

export interface Word {
  text: string;
  start: number;
  end: number;
}

/** Splits a line as a shell would: quotes and backslashes, nothing else. `open`: a quote was not closed. */
export function splitLine(line: string): { words: Word[]; open: boolean } {
  const words: Word[] = [];
  let now: Word | null = null;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(line[i + 1] ?? "")) now!.text += line[++i];
      else now!.text += c;
    } else if (/\s/.test(c)) {
      if (now) words.push({ ...now, end: i });
      now = null;
    } else {
      now ??= { text: "", start: i, end: i };
      if (c === '"' || c === "'") quote = c;
      else if (c === "\\" && i + 1 < line.length) now.text += line[++i];
      else now.text += c;
    }
  }
  if (now) words.push({ ...now, end: line.length });
  return { words, open: quote !== "" };
}

/** What the words after a command are: options with their values, and the words that stand alone. */
export function sortWords(words: readonly Word[], fields: readonly Field[]): { used: Set<string>; bare: Word[] } {
  const used = new Set<string>();
  const bare: Word[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (!word.text.startsWith("-")) {
      bare.push(word);
      continue;
    }
    const [option] = word.text.split("=", 1) as [string];
    const field = fields.find((f) => f.option === option || friendlyOf(f, fields)?.option === option);
    if (field) used.add(field.name);
    const takes = field ? !(field.types.size === 1 && field.types.has("boolean")) : ["--out", "--pick", "--timeout", "--args"].includes(option);
    if (takes && !word.text.includes("=")) i++;
  }
  return { used, bare };
}
