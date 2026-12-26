// Runs in the page: draws one frame of the terminal on a canvas. Blocks and frames are drawn as shapes, as terminals do it, so they meet
// without gaps whatever the font; everything else is the panel's JetBrains Mono.
export function draw({ lines, cursor }, { columns, rows, theme }) {
  const [W, H, SIZE, PAD, BAR, EDGE] = [9, 20, 15, 22, 36, 1];
  const scale = 2;
  const width = columns * W + 2 * PAD + 2 * EDGE;
  const height = rows * H + BAR + PAD + 2 * EDGE;
  const canvas = document.querySelector("canvas");
  if (canvas.width !== width * scale) Object.assign(canvas, { width: width * scale, height: height * scale });
  const g = canvas.getContext("2d");
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.fillStyle = theme.page;
  g.fillRect(0, 0, width, height);
  g.beginPath();
  g.roundRect(0.5, 0.5, width - 1, height - 1, 11);
  g.fillStyle = theme.paper;
  g.fill();
  g.strokeStyle = theme.edge;
  g.stroke();
  for (const x of [0, 1, 2]) {
    g.beginPath();
    g.arc(22 + x * 18, 19, 5.5, 0, 7);
    g.fillStyle = theme.dots;
    g.fill();
  }

  const hex = (c) => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16));
  const css = (c) => `rgb(${c.join(" ")})`;
  /** The 256 colours every terminal has beyond its first 16. */
  const rgb = (c) => {
    if (Array.isArray(c)) return c;
    if (theme.own[c]) return theme.own[c];
    if (c < 16) throw new Error(`Colour ${c} is the terminal's own`);
    if (c >= 232) return [0, 1, 2].map(() => 8 + (c - 232) * 10);
    return [36, 6, 1].map((n) => Math.floor((c - 16) / n) % 6).map((v) => (v === 0 ? 0 : 55 + v * 40));
  };
  const light = (c) =>
    c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  /** Text that would be too pale on this background is darkened or lightened until it reads, as VS Code's terminal does it. */
  const readable = (ink, paper) => {
    const towards = light(paper) > 0.18 ? 0 : 255;
    let now = ink;
    for (let i = 0; i < 20 && contrast(now, paper) < 4.5; i++) now = now.map((v) => Math.round(v + (towards - v) * 0.1));
    return now;
  };

  /** Quarters of a cell: left and right above, left and right below. */
  const QUARTERS = { "▖": 4, "▗": 8, "▘": 1, "▙": 13, "▚": 9, "▛": 7, "▜": 11, "▝": 2, "▞": 6, "▟": 14, "▀": 3, "▄": 12, "█": 15, "▌": 5, "▐": 10 };
  const shape = (c, x, y) => {
    if (QUARTERS[c]) {
      for (const [bit, dx, dy] of [
        [1, 0, 0],
        [2, 1, 0],
        [4, 0, 1],
        [8, 1, 1],
      ])
        if (QUARTERS[c] & bit) g.fillRect(x + (dx * W) / 2, y + (dy * H) / 2, W / 2, H / 2);
      return true;
    }
    const eighths = "▏▎▍▌▋▊▉".indexOf(c) + 1;
    if (eighths > 0) g.fillRect(x, y, (W * eighths) / 8, H);
    else if (c === "░") {
      g.save();
      g.globalAlpha *= 0.25;
      g.fillRect(x, y, W, H);
      g.restore();
    } else if ("─━│╭╮╰╯".includes(c)) {
      const [cx, cy] = [x + W / 2, y + H / 2];
      g.beginPath();
      if (c === "│") g.rect(cx - 0.5, y, 1, H);
      else if (c === "─") g.rect(x, cy - 0.5, W, 1);
      else if (c === "━") g.rect(x, cy - 1, W, 2);
      if ("─━│".includes(c)) g.fill();
      else {
        const [right, below] = ["╭╰".includes(c), "╭╮".includes(c)];
        g.moveTo(cx, below ? y + H : y);
        g.arcTo(cx, cy, right ? x + W : x, cy, W / 2);
        g.lineTo(right ? x + W : x, cy);
        g.lineWidth = 1;
        g.strokeStyle = g.fillStyle;
        g.stroke();
      }
    } else if ("●○◉⏺".includes(c)) {
      g.beginPath();
      g.arc(x + W / 2, y + H / 2, c === "○" || c === "◉" ? 3.4 : 4, 0, 7);
      g.lineWidth = 1.2;
      g.strokeStyle = g.fillStyle;
      if (c === "○" || c === "◉") g.stroke();
      else g.fill();
      if (c === "◉") {
        g.beginPath();
        g.arc(x + W / 2, y + H / 2, 1.8, 0, 7);
        g.fill();
      }
    } else return false;
    return true;
  };

  const [plainInk, plainPaper] = [hex(theme.ink), hex(theme.paper)];
  g.textBaseline = "alphabetic";
  g.textAlign = "center";
  lines.forEach((line, row) => {
    const y = EDGE + BAR + row * H;
    line.forEach((cell, col) => {
      const x = EDGE + PAD + col * W;
      const paper = cell.paper === null ? plainPaper : rgb(cell.paper);
      g.fillStyle = css(paper);
      if (cell.paper !== null) g.fillRect(x, y, W, H);
      if (cell.c === " ") return;
      const ink = cell.ink === null ? plainInk : rgb(cell.ink);
      g.globalAlpha = cell.dim ? 0.62 : 1;
      g.fillStyle = css(ink);
      if (!shape(cell.c, x, y)) {
        g.fillStyle = css(readable(ink, paper));
        g.font = `${cell.bold ? 700 : 400} ${SIZE}px "JetBrains Mono", "Cascadia Mono", "DejaVu Sans Mono", "Segoe UI Symbol", monospace`;
        g.fillText(cell.c, x + W / 2, y + 15);
      }
      g.globalAlpha = 1;
    });
  });
  if (cursor) {
    g.globalAlpha = 0.75;
    g.fillStyle = theme.ink;
    g.fillRect(EDGE + PAD + cursor.col * W, EDGE + BAR + cursor.row * H + 1, 2, H - 2);
    g.globalAlpha = 1;
  }
  return canvas.toDataURL("image/png").split(",")[1];
}
