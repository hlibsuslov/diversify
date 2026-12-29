import type { Key, Tty } from "../src/cli/ui/screen.ts";

/** As much of a terminal as the interactive mode uses: rows, a cursor, scrollback, the other screen. An unknown sequence fails the test. */
export function terminal(columns = 90, rows = 30) {
  let size = { columns, rows };
  let lines: string[][] = [[]];
  let kept: { lines: string[][]; row: number; col: number } | null = null;
  let row = 0;
  let col = 0;
  let raw = "";
  const keys = new Set<(k: Key) => void>();
  const resized = new Set<() => void>();
  const opened: string[] = [];
  const copied: string[] = [];
  const top = () => Math.max(0, lines.length - size.rows);
  const down = () => {
    row++;
    while (lines.length <= row) lines.push([]);
  };
  const csi = (code: string) => {
    const n = Number.parseInt(code, 10) || 1;
    if (/^\d*A$/.test(code)) row = Math.max(top(), row - n);
    else if (/^\d*C$/.test(code)) col = Math.min(size.columns - 1, col + n);
    else if (code === "H") [row, col] = [top(), 0];
    else if (/^\d+;\d+H$/.test(code)) {
      const [r, c] = code.slice(0, -1).split(";").map(Number) as [number, number];
      const to = top() + Math.min(r, size.rows) - 1;
      while (lines.length <= to) lines.push([]);
      [row, col] = [to, Math.min(c, size.columns) - 1];
    } else if (code === "K") lines[row] = lines[row]!.slice(0, col);
    else if (code === "J") {
      lines[row] = lines[row]!.slice(0, col);
      lines.length = row + 1;
    } else if (code === "2J") lines = [...lines.slice(0, top()), ...lines.slice(top()).map(() => [])];
    else if (code === "3J") [lines, row, col] = [[[]], 0, 0];
    else if (code === "?1049h") [kept, lines, row, col] = [{ lines, row, col }, [[]], 0, 0];
    else if (code === "?1049l") ({ lines, row, col } = kept!);
    else if (!/^[\d;]*m$|^\?(25|2026|2004|1000|1006)[hl]$/.test(code)) throw new Error(`the terminal does not know ESC[${code}`);
  };
  const tty: Tty = {
    write(text) {
      raw += text;
      for (const part of text.match(/\x1b\[[?\d;]*[a-zA-Z]|[\s\S]/gu) ?? []) {
        if (part.startsWith("\x1b[")) csi(part.slice(2));
        else if (part === "\r") col = 0;
        else if (part === "\n") down();
        else {
          if (col >= size.columns) [col] = [0, down()];
          const line = lines[row]!;
          while (line.length < col) line.push(" ");
          line[col++] = part;
        }
      }
    },
    size: () => size,
    onKey: (l) => (keys.add(l), () => keys.delete(l)),
    onResize: (l) => (resized.add(l), () => resized.delete(l)),
    openUrl: (url) => opened.push(url),
    copy: (t) => copied.push(t),
  };
  const text = () => lines.map((l) => l.join("").trimEnd()).join("\n");
  const settled = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  };
  const key = async (name: string, over: Partial<Key> = {}) => {
    for (const l of [...keys]) l({ name, text: name.length === 1 ? name : "", ctrl: false, meta: false, shift: false, ...over });
    await settled();
  };
  return {
    tty,
    opened,
    copied,
    key,
    settled,
    /** Types the text, then presses Enter. */
    enter: async (typed = "") => {
      for (const c of typed) await key(c);
      await key("return");
    },
    type: async (typed: string) => {
      for (const c of typed) await key(c);
    },
    paste: (typed: string) => key("paste", { text: typed }),
    /** All of it, scrollback included. */
    text,
    /** What is in the window now. */
    window: () => text().split("\n").slice(top()).join("\n"),
    raw: () => raw,
    /** The shell's own screen, while the program is on the other one. */
    behind: () => (kept ? kept.lines.map((l) => l.join("").trimEnd()).join("\n") : null),
    cursor: () => ({ row: row - top(), col }),
    resize: async (columns_: number, rows_: number) => {
      // As xterm does: a shorter window first drops the rows below the cursor.
      const first = top();
      while (lines.length - first > rows_ && lines.length - 1 > row) lines.pop();
      size = { columns: columns_, rows: rows_ };
      for (const l of resized) l();
      await settled();
    },
  };
}
