import { cut, width } from "./text.ts";

/** The terminal as the interactive mode sees it; a test puts its own in place. */
export interface Tty {
  write(text: string): void;
  size(): { columns: number; rows: number };
  onKey(listener: (key: Key) => void): () => void;
  onResize(listener: () => void): () => void;
  /** Gives the terminal back to the shell and takes it again (Ctrl+Z), where the system can. */
  suspend?: (() => void) | undefined;
  openUrl(url: string): void;
  /** To the clipboard, where the terminal lets a program do that (OSC 52). */
  copy(text: string): void;
}

export interface Key {
  /** "return", "up", "a"… ; "paste" with the whole pasted text; undefined for other characters. */
  name?: string | undefined;
  text: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
}

export interface View {
  lines: string[];
  cursor?: { row: number; col: number } | undefined;
}

/** The last guard: whatever a line is made of, only colours reach the terminal. */
const coloursOnly = (line: string): string =>
  line.replace(/(\x1b\[[\d;]*m)|[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, (_, colour: string | undefined) => colour ?? "");

/**
 * What is said stays in the terminal's own scrollback; only the last lines (the prompt, a question) are redrawn in place. So the
 * transcript can be scrolled, searched and copied like any other output.
 */
export class Screen {
  readonly #tty: Tty;
  #shown: string[] = [];
  #at = 0;
  #frame = "";
  #columns: number;
  #rows: number;
  #other = false;

  constructor(tty: Tty) {
    this.#tty = tty;
    this.#columns = tty.size().columns;
    this.#rows = tty.size().rows;
  }

  /** Columns to lay out in: one less than there are, so that no terminal wraps a full line by itself. */
  get width(): number {
    return Math.max(20, this.#tty.size().columns - 1);
  }
  get height(): number {
    return Math.max(6, this.#tty.size().rows);
  }

  /** Back to the first of the redrawn lines, everything from there erased. A narrower window has wrapped them into more rows. */
  #home(): string {
    const { columns } = this.#tty.size();
    const rows = (line: string) => (columns < this.#columns ? Math.max(1, Math.ceil(width(line) / columns)) : 1);
    const up = this.#shown.slice(0, this.#at).reduce((n, line) => n + rows(line), 0);
    this.#columns = columns;
    return `\r${up > 0 ? `\x1b[${up}A` : ""}\x1b[J`;
  }

  #paint(view: View): string {
    // The end of the view holds the prompt or the choice, so a small window loses the beginning.
    const over = Math.max(0, view.lines.length - (this.height - 1));
    this.#shown = view.lines.slice(over).map((l) => cut(coloursOnly(l), this.width));
    const last = this.#shown.length - 1;
    const row = view.cursor ? Math.max(0, view.cursor.row - over) : last;
    this.#at = Math.max(0, row);
    const up = last - this.#at;
    const place = view.cursor
      ? `${up > 0 ? `\x1b[${up}A` : ""}\r${view.cursor.col > 0 ? `\x1b[${Math.min(view.cursor.col, this.width)}C` : ""}\x1b[?25h`
      : "\x1b[?25l";
    return this.#shown.join("\r\n") + place;
  }

  /** Replaces the redrawn lines. `said` goes above them, for good. */
  draw(view: View, said: readonly string[] = []): void {
    const frame = JSON.stringify([view, this.#columns, this.#tty.size()]);
    if (said.length === 0 && frame === this.#frame) return;
    this.#frame = frame;
    if (this.#other) {
      this.#tty.write(`\x1b[?2026h\x1b[H\x1b[J${this.#paint(view)}\x1b[?2026l`);
      return;
    }
    const above = said.map((l) => `${cut(coloursOnly(l), this.width)}\r\n`).join("");
    // A moving part changes a few lines of many: only those are written, so nothing flickers where 2026 is unknown.
    // A window that was made shorter has dropped what was below the cursor, so after any change of size everything is written anew.
    const before = this.#shown;
    const { columns, rows: height } = this.#tty.size();
    const same = this.#columns === columns && this.#rows === height;
    this.#rows = height;
    if (said.length === 0 && before.length > 0 && same) {
      const up = this.#at;
      const painted = this.#paint(view);
      if (this.#shown.length === before.length) {
        const place = painted.slice(this.#shown.join("\r\n").length);
        const rows = this.#shown.map((l, i) => (l === before[i] ? "" : `\r${l}\x1b[K`)).join("\n");
        this.#tty.write(`\x1b[?2026h\x1b[?25l\r${up > 0 ? `\x1b[${up}A` : ""}${rows}${place}\x1b[?2026l`);
        return;
      }
      [this.#shown, this.#at] = [before, up];
    }
    // 2026: the terminal shows the frame at once, without a half-drawn one in between. Others ignore it.
    this.#tty.write(`\x1b[?2026h\x1b[?25l${this.#home()}${above}${this.#paint(view)}\x1b[?2026l`);
  }

  /** Whether the other screen is up: what is said now has to wait for the first one. */
  get away(): boolean {
    return this.#other;
  }

  /** The other screen keeps nothing in the scrollback: for secrets and for reading long answers. */
  other(on: boolean): void {
    if (on === this.#other) return;
    if (on) this.#tty.write(`${this.#home()}\x1b[?1049h\x1b[?25l`);
    else this.#tty.write("\x1b[H\x1b[2J\x1b[?1049l");
    this.#other = on;
    this.#shown = [];
    this.#at = 0;
    this.#frame = "";
  }

  clear(): void {
    this.#tty.write("\x1b[H\x1b[2J\x1b[3J");
    this.#shown = [];
    this.#at = 0;
    this.#frame = "";
  }

  /** Leaves the terminal as it was found. */
  close(): void {
    this.other(false);
    this.#tty.write(`${this.#home()}\x1b[?25h`);
    this.#shown = [];
    this.#at = 0;
    this.#frame = "";
  }
}
