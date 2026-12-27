/** Text on a terminal: how wide it is, cutting, wrapping, colour. */

const ANSI = /(\x1b\[[0-9;]*m)/;
const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const graphemes = (s: string): string[] => Array.from(segments.segment(s), (x) => x.segment);

const WIDE =
  /\p{Emoji_Presentation}|[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const ZERO = /^[\p{M}\u200b-\u200f\ufeff]+$/u;
const cells = (grapheme: string): number => (ZERO.test(grapheme) ? 0 : WIDE.test(grapheme) || grapheme.includes("\ufe0f") ? 2 : 1);

/** Columns a line takes; colour codes take none. */
export function width(s: string): number {
  if (/^[\x20-\x7e]*$/.test(s)) return s.length;
  return graphemes(s.replace(/\x1b\[[0-9;]*m/g, "")).reduce((n, g) => n + cells(g), 0);
}

/** At most `max` columns, colours kept and closed; "…" says something was cut. */
export function cut(s: string, max: number): string {
  if (width(s) <= max) return s;
  if (max <= 0) return "";
  let out = "";
  let used = 0;
  let styled = false;
  for (const part of s.split(ANSI)) {
    if (ANSI.test(part)) {
      out += part;
      styled = true;
      continue;
    }
    for (const g of graphemes(part)) {
      if (used + cells(g) > max - 1) return `${out}…${styled ? "\x1b[0m" : ""}`;
      out += g;
      used += cells(g);
    }
  }
  return out;
}

export const pad = (s: string, to: number): string => s + " ".repeat(Math.max(0, to - width(s)));

/** Lines of at most `max` columns, broken at spaces; the indent of a line is kept for what continues it. Plain text only. */
export function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  const room = Math.max(8, max);
  for (const line of text.split("\n")) {
    if (width(line) <= room) {
      out.push(line);
      continue;
    }
    const indent = /^\s*(?:[-•] )?/.exec(line)![0].length;
    const hang = " ".repeat(Math.min(indent, Math.floor(room / 2)));
    let now = "";
    for (const word of line.split(/(?<= )/)) {
      if (width(now + word.trimEnd()) <= room) {
        now += word;
        continue;
      }
      if (now.trim()) out.push(now.trimEnd());
      now = now.trim() || out.length ? hang + word : word;
      // A word longer than the line (an address in a narrow window) goes on in the next one: nothing of it is lost.
      while (width(now.trimEnd()) > room) {
        let part = "";
        for (const g of graphemes(now)) {
          if (width(part + g) > room) break;
          part += g;
        }
        out.push(part);
        now = hang + now.slice(part.length);
      }
    }
    if (now.trim()) out.push(now.trimEnd());
  }
  return out;
}

/** Text from the engine: its lines stay, everything that could move the cursor or colour the screen goes. */
export const safeLines = (text: string): string => text.replace(/\t/g, "  ").replace(/[^\P{C}\n]|[\p{Zl}\p{Zp}]/gu, "");

type Paint = (s: string) => string;
export interface Theme {
  accent: Paint;
  dim: Paint;
  bold: Paint;
  good: Paint;
  bad: Paint;
  warn: Paint;
  /** What the person typed, set apart in the transcript. */
  echo: Paint;
  colour: boolean;
  /** 256 colours: enough for a light to run over a word. */
  rich: boolean;
  /** Any colour, exactly. */
  exact: boolean;
  /** False: nothing moves (DIVERSIFY_REDUCED_MOTION). */
  motion: boolean;
}

/** NO_COLOR (no-color.org) takes the colours away; bold and dim stay, they are not colours. DIVERSIFY_REDUCED_MOTION stops what moves. */
export function theme(env: Record<string, string | undefined>): Theme {
  const style =
    (open: string, close: string): Paint =>
    (s) =>
      s === "" ? s : `\x1b[${open}m${s}\x1b[${close}m`;
  const plain: Paint = (s) => s;
  const colour = !env.NO_COLOR;
  const rich = /256|truecolor|24bit/.test(`${env.TERM ?? ""} ${env.COLORTERM ?? ""}`);
  const ink = (rich_: number, basic: number): Paint => (colour ? style(rich ? `38;5;${rich_}` : String(basic), "39") : plain);
  // True colour only where the terminal says it has it: others would show some other colour, or none.
  const exact = /^(?:truecolor|24bit)$/.test(env.COLORTERM ?? "") || /direct/.test(env.TERM ?? "");
  return {
    accent: ink(111, 94),
    dim: style("2", "22"),
    bold: style("1", "22"),
    good: ink(114, 32),
    bad: ink(210, 31),
    warn: ink(221, 33),
    // Its own ink as well: a light terminal's is dark, and would not be read on this.
    echo: colour && rich ? style("38;5;254;48;5;237", "39;49") : plain,
    colour,
    rich: colour && rich,
    exact: colour && exact,
    motion: !env.DIVERSIFY_REDUCED_MOTION || env.DIVERSIFY_REDUCED_MOTION === "0",
  };
}

export const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * Words with a light running over them. Only for what goes on this moment (a step, a request, a sign-in): what waits, is locked or
 * stands by does not move.
 */
export function shimmer(t: Theme, text: string, ms: number): string {
  if (!t.rich || !t.motion) return t.accent(text);
  const [far, near, light] = [111, 153, 231];
  const letters = graphemes(text);
  // The light goes on past the end, so it comes and goes instead of blinking.
  const at = Math.floor(ms / 60) % (letters.length + 16);
  let out = "";
  let ink = 0;
  letters.forEach((g, i) => {
    const d = Math.abs(i - at);
    const now = d === 0 ? light : d <= 2 ? near : far;
    if (now !== ink) out += `\x1b[38;5;${now}m`;
    ink = now;
    out += g;
  });
  return `${out}\x1b[39m`;
}

/** A frame with round corners around lines, `outer` columns wide. */
export function box(lines: readonly string[], outer: number, paint: Paint, title = ""): string[] {
  const inner = Math.max(1, outer - 4);
  const head = title ? cut(title, inner - 2) : "";
  const rest = `${"─".repeat(Math.max(0, outer - (head ? 5 + width(head) : 2)))}╮`;
  return [
    // A title with colours of its own ends the frame's: it is painted in pieces.
    head ? paint("╭─ ") + (head.includes("\x1b[3") ? head : paint(head)) + paint(` ${rest}`) : paint(`╭${rest}`),
    ...lines.map((l) => `${paint("│")} ${pad(cut(l, inner), inner)} ${paint("│")}`),
    paint(`╰${"─".repeat(Math.max(0, outer - 2))}╯`),
  ];
}

const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
/** A bar of `share` (0 to 1) of `size` columns, exact to an eighth of a column. */
export function bar(share: number, size: number): string {
  const eighths = Math.round(Math.min(1, Math.max(0, share)) * size * 8);
  return "█".repeat(Math.floor(eighths / 8)) + EIGHTHS[eighths % 8]!;
}

/** Values as one line of blocks; a gap in the data stays a gap. */
export function sparkline(values: readonly (number | null)[], size: number): string {
  const step = Math.max(1, values.length / size);
  const picked = Array.from({ length: Math.min(size, values.length) }, (_, i) => values[Math.min(values.length - 1, Math.round((i + 1) * step) - 1)] ?? null);
  const known = picked.filter((v) => v !== null);
  const [low, high] = [Math.min(...known), Math.max(...known)];
  return picked.map((v) => (v === null ? " " : "▁▂▃▄▅▆▇█"[high === low ? 3 : Math.round(((v - low) / (high - low)) * 7)]!)).join("");
}
