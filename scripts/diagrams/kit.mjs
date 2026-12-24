// What the README's pictures are drawn with: two themes, text that must fit its place, cards, icons and lines.

const FONT = "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace";

/** GitHub's own light and dark colours. The page shows through: no background is drawn, so the dimmed themes fit too. */
export const THEMES = {
  light: {
    ink: "#1F2328",
    mute: "#59636E",
    card: "#F6F8FA",
    edge: "#D0D7DE",
    accent: "#1D4ED8",
    accentSoft: "#E9EFFD",
    onAccent: "#FFFFFF",
    warn: "#8A5A00",
    warnSoft: "#FFF6DD",
    warnEdge: "#E3C26B",
    good: "#1A7F37",
    goodSoft: "#E3F6E8",
  },
  dark: {
    ink: "#E6EDF3",
    mute: "#9BA4AE",
    card: "#161B22",
    edge: "#3A424C",
    accent: "#6CA0FF",
    accentSoft: "#17264A",
    onAccent: "#0D1117",
    warn: "#E3B341",
    warnSoft: "#2C2413",
    warnEdge: "#6B5520",
    good: "#56D364",
    goodSoft: "#12301C",
  },
};

const esc = (s) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** Width of a text in the widest of the fonts above, a little more than measured: a reader's font isn't known. */
export function textWidth(s, size, { bold = false, mono = false } = {}) {
  if (mono) return s.length * size * 0.62;
  let em = 0;
  for (const c of s) {
    if ("iljI.,:;|'!()[] ".includes(c)) em += 0.31;
    else if ("ftr-/".includes(c)) em += 0.4;
    else if ("mwMW".includes(c)) em += 0.88;
    else if (c >= "A" && c <= "Z") em += 0.7;
    else em += 0.58;
  }
  return em * size * (bold ? 1.06 : 1);
}

/** A text that doesn't fit `max` stops the drawing: a renamed chain or a longer list must not run out of its card unseen. */
export function text(t, x, y, s, { size = 16, color = "ink", bold = false, mono = false, anchor = "start", max } = {}) {
  const w = textWidth(s, size, { bold, mono });
  if (max !== undefined && w > max) throw new Error(`"${s}" needs ${Math.ceil(w)} px at ${size} px and has ${Math.floor(max)}: shorten it or make room`);
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${t[color]}"${bold ? ' font-weight="600"' : ""}${mono ? ` font-family="${MONO}"` : ""}${anchor === "start" ? "" : ` text-anchor="${anchor}"`}>${esc(s)}</text>`;
}

/** The words of `s` in lines no wider than `max`. */
export function wrap(s, size, max, opts) {
  const lines = [];
  for (const word of s.split(" ")) {
    const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && textWidth(longer, size, opts) <= max) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

export const box = (t, x, y, w, h, { fill = "card", edge = "edge", width = 1.5, r = 14, dash } = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill === "none" ? "none" : t[fill]}" stroke="${t[edge]}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`;

export const badge = (t, x, y, label, color = "accent") =>
  `<circle cx="${x}" cy="${y}" r="13" fill="${t[color]}"/><text x="${x}" y="${y + 5}" text-anchor="middle" font-size="14" font-weight="700" fill="${t.onAccent}">${label}</text>`;

/** A line through `points` with round corners; `arrow` puts a head on its end. */
export function line(t, points, { color = "accent", width = 2.5, dash, arrow = true } = {}) {
  const r = 12;
  let d = `M${points[0].join(" ")}`;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    const next = points[i + 1];
    if (!next) {
      d += ` L${x} ${y}`;
      continue;
    }
    const [px, py] = points[i - 1];
    const toward = (a, b, len) => (a === b ? a : a + Math.sign(b - a) * Math.min(len, Math.abs(b - a) / 2));
    d += ` L${toward(x, px, r)} ${toward(y, py, r)} Q${x} ${y} ${toward(x, next[0], r)} ${toward(y, next[1], r)}`;
  }
  return `<path d="${d}" fill="none" stroke="${t[color]}" stroke-width="${width}" stroke-linecap="round"${dash ? ` stroke-dasharray="${dash}"` : ""}${arrow ? ` marker-end="url(#head-${color})"` : ""}/>`;
}

/** A row of chips from `x`, each as wide as its text; returns the drawing and where it ends. */
export function chips(t, x, y, labels, { size = 14, color = "accent", fill = "accentSoft", gap = 8, h = 28, max } = {}) {
  let at = x;
  const out = [];
  for (const label of labels) {
    const w = textWidth(label, size, { bold: true }) + 22;
    out.push(
      `<rect x="${at.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="${h / 2}" fill="${t[fill]}"/>`,
      text(t, (at + w / 2).toFixed(1), y + h / 2 + size * 0.35, label, { size, color, bold: true, anchor: "middle" }),
    );
    at += w + gap;
  }
  if (max !== undefined && at - gap > max) throw new Error(`The chips ${labels.join(", ")} end at ${Math.ceil(at - gap)} of ${max}`);
  return { svg: out.join(""), end: at - gap };
}

const ring = (cx, cy, r, from, to) => {
  const at = (share) => [cx + r * Math.sin(share * 2 * Math.PI), cy - r * Math.cos(share * 2 * Math.PI)].map((n) => n.toFixed(2)).join(" ");
  return `M${at(from)} A${r} ${r} 0 ${to - from > 0.5 ? 1 : 0} 1 ${at(to)}`;
};

/** Line icons on a 40 px square centred at (0, 0). */
const ICONS = {
  person: '<circle cy="-8" r="8"/><path d="M-15 17 C-15 5 15 5 15 17"/>',
  agent: '<rect x="-15" y="-9" width="30" height="24" rx="7"/><path d="M0 -9 V-16"/><circle cy="-18" r="2"/><path d="M-6 1 V5 M6 1 V5 M-20 1 V6 M20 1 V6"/>',
  phone: '<path d="M-18 1 L18 -15 L9 17 L-3 8 Z"/><path d="M18 -15 L-3 8 V16 L3 12"/>',
  deposit: '<path d="M0 -18 V6 M-8 -2 L0 6 L8 -2"/><path d="M-17 3 V16 H17 V3"/>',
  basket: `<path d="${ring(0, 0, 14, 0.02, 0.44)}" stroke-width="7"/><path d="${ring(0, 0, 14, 0.5, 0.73)}" stroke-width="7" opacity="0.6"/><path d="${ring(0, 0, 14, 0.79, 0.95)}" stroke-width="7" opacity="0.35"/>`,
  shield: '<path d="M0 -18 L15 -12 V0 C15 9 8 15 0 18 C-8 15 -15 9 -15 0 V-12 Z"/><path d="M-6 0 L-1 5 L7 -5"/>',
  key: '<circle cx="-8" cy="0" r="8"/><path d="M0 0 H18 V7 M11 0 V5"/>',
  wallet: '<rect x="-18" y="-11" width="36" height="26" rx="5"/><path d="M-13 -11 L9 -18 L11 -11"/><path d="M18 -2 H8 A4 4 0 0 0 8 6 H18"/>',
  swap: '<path d="M-16 -6 H15 M9 -12 L15 -6 L9 0"/><path d="M16 7 H-15 M-9 1 L-15 7 L-9 13"/>',
  hold: '<path d="M-10 -13 L-10 13 M10 -13 L10 13" stroke-width="5"/>',
};
export function icon(t, name, x, y, { color = "accent", scale = 1 } = {}) {
  if (!ICONS[name]) throw new Error(`No icon "${name}"`);
  return `<g transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="${t[color]}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</g>`;
}

export function page(t, w, h, title, body) {
  const heads = ["accent", "mute", "warn", "good"].map(
    (c) =>
      `<marker id="head-${c}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="${t[c]}"/></marker>`,
  );
  return `${[
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="${FONT}" role="img" aria-label="${esc(title)}">`,
    `<defs>${heads.join("")}</defs>`,
    ...body.flat(Number.POSITIVE_INFINITY).filter(Boolean),
    "</svg>",
  ].join("\n")}\n`;
}
