// As much of a terminal as the command line uses: rows of cells with their colours, a cursor, what scrolled away.

const PLAIN = { bold: false, dim: false, ink: null, paper: null };

/** The colour after `38;` or `48;`: a number of the 256, or [r, g, b]. */
function colour(codes) {
  return codes.shift() === 2 ? codes.splice(0, 3) : codes.shift();
}

function restyled(style, codes) {
  let now = style;
  while (codes.length > 0) {
    const c = codes.shift();
    if (c === 0) now = PLAIN;
    else if (c === 1) now = { ...now, bold: true };
    else if (c === 2) now = { ...now, dim: true };
    else if (c === 22) now = { ...now, bold: false, dim: false };
    else if (c === 38) now = { ...now, ink: colour(codes) };
    else if (c === 39) now = { ...now, ink: null };
    else if (c === 48) now = { ...now, paper: colour(codes) };
    else if (c === 49) now = { ...now, paper: null };
    else throw new Error(`The demo's terminal does not know the style ${c}`);
  }
  return now;
}

export function terminal(columns, rows) {
  let lines = [[]];
  let [row, col, style, cursor] = [0, 0, PLAIN, true];
  let rest = "";
  const top = () => Math.max(0, lines.length - rows);
  const down = () => {
    row++;
    while (lines.length <= row) lines.push([]);
  };
  const CSI = {
    m: (n) => {
      style = restyled(style, n);
    },
    A: ([n]) => {
      row = Math.max(top(), row - (n || 1));
    },
    C: ([n]) => {
      col = Math.min(columns - 1, col + (n || 1));
    },
    H: () => {
      [row, col] = [top(), 0];
    },
    K: () => {
      lines[row].length = Math.min(lines[row].length, col);
    },
    J: ([n]) => {
      if (n === 3) return;
      if (n === 2) lines = lines.map((l, i) => (i < top() ? l : []));
      else {
        lines[row].length = Math.min(lines[row].length, col);
        lines.length = row + 1;
      }
    },
  };
  const put = (c) => {
    if (c === "\r") col = 0;
    else if (c === "\n") {
      // As a terminal's own output settings do it.
      col = 0;
      down();
    } else if (c >= " ") {
      if (col >= columns) {
        col = 0;
        down();
      }
      const line = lines[row];
      while (line.length < col) line.push({ c: " ", ...PLAIN });
      line[col++] = { c, ...style };
    }
  };
  return {
    write(text) {
      const all = rest + text;
      // A code cut in two by the pipe waits for its end.
      const cutAt = /\x1b(?:\[[?\d;]*)?$/.exec(all)?.index ?? all.length;
      rest = all.slice(cutAt);
      for (const part of all.slice(0, cutAt).match(/\x1b\[[?\d;]*[a-zA-Z]|[\s\S]/gu) ?? []) {
        if (!part.startsWith("\x1b[")) put(part);
        else if (part.startsWith("\x1b[?")) {
          if (part.slice(3, 5) === "25") cursor = part.endsWith("h");
        } else CSI[part.at(-1)](part.slice(2, -1).split(";").map(Number));
      }
    },
    /** What is in the window now. */
    window: () => ({
      lines: lines.slice(top()).map((l) => l.map((cell) => ({ ...cell }))),
      cursor: cursor ? { row: row - top(), col } : null,
    }),
  };
}
