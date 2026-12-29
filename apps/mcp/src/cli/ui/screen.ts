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
  /** On the full screen: shown over everything else, after what was said. */
  above?: string[] | undefined;
}

/** The wheel alone, with coordinates that fit any window. */
const MOUSE = { on: "\x1b[?1000h\x1b[?1006h", off: "\x1b[?1000l\x1b[?1006l" };
/** Leaves the other screen with nothing on it. */
export const LEAVE = `${MOUSE.off}\x1b[H\x1b[2J\x1b[?1049l`;

/** Lines kept to scroll back to: a day of news and answers. */
const KEPT = 5000;

/** The last guard: whatever a line is made of, only colours reach the terminal. */
const coloursOnly = (line: string): string =>
  line.replace(/(\x1b\[[\d;]*m)|[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, (_, colour: string | undefined) => colour ?? "");

/**
 * Two ways to be on a terminal. Full (`diversify` alone): the whole window, what was said above and the prompt at the bottom, and the
 * shell's own screen untouched behind it. Inline (`diversify watch`): what is said goes to the terminal's scrollback and only the last
 * lines are redrawn in place.
 */
export class Screen {
  readonly #tty: Tty;
  #shown: string[] = [];
  #at = 0;
  #frame = "";
  #columns: number;
  #rows: number;
  #other = false;
  /** Full only: how the line that counts what is below is said. */
  readonly #full: { more: (lines: number) => string } | null;
  #up = false;
  #said: string[] = [];
  /** Lines scrolled back from the newest. */
  #back = 0;

  constructor(tty: Tty, full: { more: (lines: number) => string } | null = null) {
    this.#full = full;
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

  /** The window as rows: what was said (or the last page asked for), then the view at the bottom. */
  #compose(view: View, height: number): string[] {
    const lines = view.lines.slice(-height);
    if (this.#other) return [...lines, ...Array<string>(height - lines.length).fill("")];
    const room = height - lines.length;
    const all = [...this.#said, ...(view.above ?? [])];
    this.#back = Math.min(this.#back, Math.max(0, all.length - room));
    const end = all.length - this.#back;
    const shown = all.slice(Math.max(0, end - room), end);
    if (this.#back > 0 && shown.length > 0) shown[shown.length - 1] = this.#full!.more(this.#back + 1);
    return [...shown, ...Array<string>(room - shown.length).fill(""), ...lines];
  }

  #drawFull(view: View, said: readonly string[]): void {
    this.#said.push(...said);
    if (this.#said.length > KEPT) this.#said.splice(0, this.#said.length - KEPT);
    // Who reads further up stays at the same lines.
    if (this.#back > 0) this.#back += said.length;
    const { columns, rows } = this.#tty.size();
    const height = this.height;
    const frame = this.#compose(view, height).map((l) => cut(coloursOnly(l), this.width));
    const same = this.#up && this.#columns === columns && this.#rows === rows && this.#shown.length === frame.length;
    const changed = frame.map((l, i) => (same && l === this.#shown[i] ? "" : `\x1b[${i + 1};1H${l}\x1b[K`)).join("");
    const over = Math.max(0, view.lines.length - height);
    const top = this.#other ? 0 : height - Math.min(height, view.lines.length);
    const place = view.cursor ? `\x1b[${top + Math.max(0, view.cursor.row - over) + 1};${Math.min(view.cursor.col, this.width) + 1}H\x1b[?25h` : "\x1b[?25l";
    if (same && changed === "" && place === this.#frame) return;
    this.#tty.write(`${this.#up ? "" : `\x1b[?1049h${MOUSE.on}`}\x1b[?2026h\x1b[?25l${changed}${place}\x1b[?2026l`);
    [this.#up, this.#shown, this.#frame, this.#columns, this.#rows] = [true, frame, place, columns, rows];
  }

  /** Back by so many lines, or forward with a minus. Only the full screen has its own pages; elsewhere the terminal scrolls. */
  scroll(lines: number): void {
    if (this.#full) this.#back = Math.max(0, this.#back + lines);
  }

  /** Everything written anew: after another program wrote over it. */
  repaint(): void {
    if (this.#full) this.#shown = [];
    else this.clear();
  }

  /** Replaces the redrawn lines. `said` goes above them, for good. */
  draw(view: View, said: readonly string[] = []): void {
    if (this.#full) {
      this.#drawFull(view, said);
      return;
    }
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
    this.#other = on;
    if (this.#full) {
      this.repaint();
      return;
    }
    if (on) this.#tty.write(`${this.#home()}\x1b[?1049h\x1b[?25l`);
    else this.#tty.write("\x1b[H\x1b[2J\x1b[?1049l");
    this.#shown = [];
    this.#at = 0;
    this.#frame = "";
  }

  clear(): void {
    if (this.#full) {
      [this.#said, this.#back] = [[], 0];
      this.repaint();
      return;
    }
    this.#tty.write("\x1b[H\x1b[2J\x1b[3J");
    this.#shown = [];
    this.#at = 0;
    this.#frame = "";
  }

  /** Leaves the terminal as it was found; `last` is said there. */
  close(last: readonly string[] = []): void {
    this.other(false);
    const words = last.map((l) => `${cut(coloursOnly(l), this.width)}\r\n`).join("");
    if (this.#full) this.#tty.write(`${this.#up ? LEAVE : ""}${words}\x1b[?25h`);
    else this.#tty.write(`${this.#home()}${words}\x1b[?25h`);
    this.#up = false;
    this.#shown = [];
    this.#at = 0;
    this.#frame = "";
  }
}
