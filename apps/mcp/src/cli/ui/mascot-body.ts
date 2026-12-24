/**
 * The mascot's body: the parts it is put together from, and how a pose becomes four lines of cells (docs/design/cli.md, "The mascot").
 *
 * The drawing has two pixels to a cell across and two down. A cell of a terminal shows two colours at most, or one over nothing, so the parts
 * are cut to that: the eyes lie across the border of two rows, which leaves a row under them for the mouth and the cheeks; what is shade and
 * what is light goes by whole cells.
 */

export const COLUMNS = 10;
export const ROWS = 4;
const [ACROSS, DOWN] = [COLUMNS * 2, ROWS * 2];

/** One way a part may be drawn: from which row of pixels, and the pixels. "#" is body, the rest is in INKS below. */
type Rows = readonly string[];

/** The head, by its first row and the first and last pixel of each. It is as heavy crouching as standing: what it loses in height it gains in width. */
const BODIES = {
  stand: {
    top: 0,
    rows: [
      [8, 11],
      [6, 13],
      [3, 16],
      [2, 17],
      [2, 17],
      [2, 17],
    ],
  },
  /** Crouches: before a push and after a landing; sits. */
  low: {
    top: 1,
    rows: [
      [7, 12],
      [4, 15],
      [3, 16],
      [2, 17],
      [2, 17],
      [2, 17],
    ],
  },
  /** Off the ground, drawn out. */
  air: {
    top: 0,
    rows: [
      [8, 11],
      [6, 13],
      [4, 15],
      [3, 16],
      [3, 16],
      [3, 16],
    ],
  },
} as const satisfies Record<string, { top: number; rows: readonly (readonly [number, number])[] }>;
export type Body = keyof typeof BODIES;

/** The two rows under the head. Left to right: arm, leg, leg, arm. */
const LEGS = {
  rest: ["..###.###..###.###..", ".##...##....##...##."],
  /** The tips lag behind a move to the other side. */
  left: ["..###.###..###.###..", "##...##....##...##.."],
  right: ["..###.###..###.###..", "..##...##....##...##"],
  close: ["...##.###..###.##...", "...##..##..##..##..."],
  wide: [".####.###..###.####.", "##...##......##...##"],
  /** Together and trailing, as in a jump. */
  tight: ["....##.##..##.##....", "...................."],
  trail: [".....#.##..##.#.....", "....#...#..#...#...."],
  /** One after another off the ground, as fingers on a table. */
  tap1: ["..###.###..###.###..", "......##....##...##."],
  tap2: ["..###.###..###.###..", ".##.........##...##."],
  tap3: ["..###.###..###.###..", ".##...##.........##."],
  tap4: ["..###.###..###.###..", ".##...##....##......"],
  /** Under a crouching head there is one row for them. */
  flat: ["", "#####.###..###.#####"],
  tuck: ["", "...##.###..###.##..."],
} as const satisfies Record<string, Rows>;
export type Legs = keyof typeof LEGS;

/** An arm in the two columns beside the head, the left one; the right one is its mirror. By how high it is, so that a change passes through what lies between. */
const ARMS = {
  down: { from: 0, rows: [] },
  out: { from: 4, rows: ["#.", "##"] },
  half: { from: 3, rows: ["#.", "##", ".#"] },
  up: { from: 2, rows: ["#.", "#.", "##", ".#"] },
  high: { from: 1, rows: ["#.", "#.", "##", ".#", ".#"] },
  /** The other half of a wave. */
  wave: { from: 2, rows: [".#", "#.", "##", ".#"] },
  /** Holds a pen: down on the paper, drawn aside, lifted. */
  pen: { from: 3, rows: ["y.", "y#", "y#", ".y"] },
  stroke: { from: 3, rows: [".y", "y#", "y#", "y."] },
  lift: { from: 2, rows: ["y.", "y.", "y#", "y#"] },
} as const satisfies Record<string, { from: number; rows: Rows }>;
export type Arm = keyof typeof ARMS;
const ARM_LEVELS = ["down", "out", "half", "up", "high"] as const satisfies readonly Arm[];
/** Where an arm with something else to do is, among them. */
const levelOf = (arm: Arm): number => Math.max(ARM_LEVELS.indexOf(arm as (typeof ARM_LEVELS)[number]), 0) || (arm === "down" ? 0 : 2);

/** Left and right eye, three pixels wide; what is wider begins further out. `k` is dark, `K` too and has a glint somewhere, `W` is white. */
const EYES = {
  open: [
    ["KKK", "kkk"],
    ["KKK", "kkk"],
  ],
  shut: [
    ["...", "kkk"],
    ["...", "kkk"],
  ],
  happy: [
    [".k.", "k.k"],
    [".k.", "k.k"],
  ],
  asleep: [
    ["k.k", ".k."],
    ["k.k", ".k."],
  ],
  worried: [
    ["..k", "kk."],
    ["k..", ".kk"],
  ],
  /** Looks down: the lids are half closed. */
  down: [
    ["...", "KKK"],
    ["...", "KKK"],
  ],
  /** One brow up. */
  doubt: [
    ["...", "kkk"],
    ["KKK", "kkk"],
  ],
  wide: [
    ["WWWW", "WkkW", "WWWW"],
    ["WWWW", "WkkW", "WWWW"],
  ],
  /** Behind its own arms, which reach over from the sides. */
  hidden: [
    ["..aaaa", "aaaaaa"],
    ["aaaa..", "aaaaaa"],
  ],
  /** The right eye behind a glass. */
  glass: [
    ["...", "kkk"],
    ["WWWW", "WkkW", "WWWW"],
  ],
} as const satisfies Record<string, readonly [Rows, Rows]>;
export type Eyes = keyof typeof EYES;
const EYE = { row: 3, at: [5, 13] } as const;

const MOUTHS = { none: "", small: ".#.", open: "###" } as const;
export type Mouth = keyof typeof MOUTHS;

/** A sign beside the body, by cell. */
export type Mark = readonly [row: number, col: number, text: string, tone: "dim" | "good" | "warn" | "bad" | "accent"];

export interface Pose {
  body: Body;
  /** The head leans: -1 left, 1 right. */
  lean: number;
  /** The point of the head, which is soft and lags behind. */
  tip: number;
  legs: Legs;
  left: Arm;
  right: Arm;
  eyes: Eyes;
  /** Pixels across and down from straight ahead. */
  gaze: readonly [number, number];
  mouth: Mouth;
  cheeks: boolean;
  tone: Tone;
  marks: readonly Mark[];
}
export const REST: Pose = {
  body: "stand",
  lean: 0,
  tip: 0,
  legs: "rest",
  left: "down",
  right: "down",
  eyes: "open",
  gaze: [0, 0],
  mouth: "none",
  cheeks: false,
  tone: "calm",
  marks: [],
};

/** A true colour, the nearest of 256, of 16. */
type Ink = readonly [exact: string, near: number, basic: number];
/** Dark, the pupil of a big eye (dark too, but it stays where there are no colours), glint, white, cheeks, pen. */
const INKS = {
  k: ["#0E1B28", 234, 30],
  q: ["#0E1B28", 234, 30],
  g: ["#FFFFFF", 231, 97],
  W: ["#FFFFFF", 231, 97],
  p: ["#F7A8C4", 218, 95],
  y: ["#FFD98A", 222, 93],
} as const;
/** `b` is the brand's own colour, `t` its light above, `s` its shade below, in raised arms and in those before the eyes (`a`). */
const TONES = {
  calm: { t: ["#86D6FA", 117, 96], b: ["#68C9F5", 81, 96], s: ["#4AADDB", 74, 36] },
  /** Of fright and worry. */
  pale: { t: ["#BCE4F5", 195, 96], b: ["#A3D8EF", 153, 96], s: ["#7DB8D6", 110, 36] },
  /** Asleep: the light is off. */
  night: { t: ["#5AAAD0", 74, 36], b: ["#4C9CC4", 74, 36], s: ["#3A7FA6", 67, 36] },
} as const;
export type Tone = keyof typeof TONES;

/** Eight rows of twenty pixels; "." is nothing. */
export function pixelsOf(p: Pose): string[][] {
  const px = Array.from({ length: DOWN }, () => Array<string>(ACROSS).fill("."));
  const put = (row: number, col: number, ink: string) => {
    if (px[row]?.[col] !== undefined) px[row]![col] = ink;
  };
  const { top, rows } = BODIES[p.body];
  // Legs first; a raised arm leaves a stump where it hung.
  const legs = p.body === "low" ? (["", LEGS[p.legs][0] === "" ? LEGS[p.legs][1] : LEGS.flat[1]] as const) : LEGS[p.legs];
  for (const [i, row] of legs.entries())
    for (const [col, on] of [...row].entries()) {
      const arm = col < 5 ? p.left : col >= ACROSS - 5 ? p.right : "down";
      if (on === "#" && (arm === "down" || (i === 0 && col > 2 && col < ACROSS - 3) || (p.body === "low" && col > 1 && col < ACROSS - 2)))
        put(DOWN - 2 + i, col, "b");
    }
  // A leaning head moves the more the higher.
  for (const [i, [from, to]] of rows.entries()) {
    const by = i === 0 ? p.lean * 2 + p.tip : i < 4 ? p.lean : 0;
    for (let col = from + by; col <= to + by; col++) put(top + i, col, "b");
  }
  for (const [side, arm] of [p.left, p.right].entries()) {
    const { from, rows: art } = ARMS[arm];
    // It grows out of the head, however far that is drawn in.
    if (art.length > 0)
      for (let col = 1; px[top + 5]![side === 0 ? col : ACROSS - 1 - col] === "."; col++) put(top + 5, side === 0 ? col : ACROSS - 1 - col, "b");
    for (const [i, row] of art.entries())
      for (const [col, on] of [...row].entries()) if (on !== ".") put(top + from + i, side === 0 ? col : ACROSS - 1 - col, on === "#" ? "b" : on);
  }
  const [dx, dy] = p.gaze;
  for (const [side, art] of EYES[p.eyes].entries()) {
    const big = art.length === 3;
    const wide = art[0]!.length;
    const at = wide === 3 ? EYE.at[side]! : side === 0 ? EYE.at[0] + 3 - wide : EYE.at[1] - 1;
    // Of a big eye only the pupil looks.
    const [col, row] = [at + p.lean + (big ? 0 : dx), top + EYE.row + (big ? 0 : dy)];
    for (const [i, line] of art.entries())
      for (const [c, ink] of [...line].entries()) {
        if (ink !== ".") put(row + i, col + c, big && ink === "k" ? "W" : ink === "K" ? "k" : ink);
        // Eyes that look up or far aside keep a rim, or they would run into the background.
        for (const [y, x] of [
          [row - 1, col + c],
          [row + i, col - 1],
          [row + i, col + line.length],
        ] as const)
          if (px[y]![x] === ".") put(y, x, "b");
      }
    if (big) for (const c of [1, 2]) put(row + 1 + Math.max(0, dy), col + c + Math.sign(dx), "q");
  }
  if (p.mouth !== "none") for (let col = 8; col < 13; col++) put(top + 6, col, "b"); // A chin, or it would open into the gap between the legs.
  for (const [c, on] of [...MOUTHS[p.mouth]].entries()) if (on === "#") put(top + 5, 9 + c, "k");
  // Drawn out in the air, the head has no room for cheeks.
  if (p.cheeks && p.body !== "air") for (const col of [2, 3, 16, 17]) put(top + 5 - (top % 2), col, "p");
  // The glint goes where both eyes have a colour to spare for it, the light's side first; looking far aside they have none.
  const lit = EYES[p.eyes].flatMap((art, side) => {
    const row = (art as Rows).indexOf("KKK");
    return row < 0 ? [] : [[top + EYE.row + dy + row, EYE.at[side]! + p.lean + dx] as const];
  });
  const spare = [0, 2, 1].find((c) =>
    lit.every(([row, at]) => {
      const cell = cellAt(px, row >> 1, (at + c) >> 1);
      cell[(row % 2) * 2 + ((at + c) % 2)] = "g";
      return new Set(cell).size < 3;
    }),
  );
  if (spare !== undefined) for (const [row, at] of lit) put(row, at + spare, "g");
  return px;
}

/** Upper left, upper right, lower left, lower right. */
export const cellAt = (px: readonly (readonly string[])[], row: number, col: number): string[] =>
  [0, 1].flatMap((r) => [0, 1].map((c) => px[row * 2 + r]![col * 2 + c]!));

/** Four pixels as one character, by which of them are on. */
const SHAPES = " ▗▖▄▝▐▞▟▘▚▌▙▀▜▛█";
const shape = (cell: readonly string[], on: (ink: string) => boolean): string => SHAPES[cell.reduce((n, ink) => n * 2 + (on(ink) ? 1 : 0), 0)]!;

export type Depth = "true" | "256" | "16" | "none";

/** Without colours the shape says it all: what is dark or white is left open, and the pupil of a white eye stands in it. */
const OPEN = ".kW";

/** Four lines of ten columns. Each closes its colours; the terminal's own background is touched only under the body. */
export function linesOf(p: Pose, depth: Depth, tones: Record<Mark[3], (s: string) => string>): string[] {
  const px = pixelsOf(p);
  const tone = TONES[p.tone];
  const inks: Record<string, Ink> = { ...INKS, ...tone, a: tone.s };
  const code = (ink: string, ground: boolean): string => {
    const [exact, near, basic] = inks[ink]!;
    if (depth === "true") return `${ground ? 48 : 38};2;${[1, 3, 5].map((i) => Number.parseInt(exact.slice(i, i + 2), 16)).join(";")}`;
    return depth === "256" ? `${ground ? 48 : 38};5;${near}` : String(basic + (ground ? 10 : 0));
  };
  /** The character of a cell and its colours. */
  const draw = (r: number, c: number): readonly [text: string, style: string] => {
    const mark = p.marks.find((m) => m[0] === r && m[1] === c);
    if (mark) return [tones[mark[3]](mark[2]), ""];
    if (depth === "none") return [shape(cellAt(px, r, c), (ink) => !OPEN.includes(ink)), ""];
    // Light falls from above; raised arms and what is under the head lie in the shade.
    const arm = (c === 0 && p.left !== "down") || (c === COLUMNS - 1 && p.right !== "down");
    const body = r === 0 ? "t" : r === ROWS - 1 || arm ? "s" : "b";
    const cell = cellAt(px, r, c).map((ink) => (ink === "b" ? body : ink));
    // The body is the ground where it can be: a terminal that leaves gaps between rows shows the ground in them.
    const last = (ink: string) => (ink === "." ? 2 : ink === body ? 1 : 0);
    const [one, two] = [...new Set(cell)].sort((a, b) => last(a) - last(b));
    if (one === ".") return [" ", ""];
    return [shape(cell, (ink) => ink === one), two === "." ? code(one!, false) : `${code(one!, false)};${code(two ?? one!, true)}`];
  };
  return Array.from({ length: ROWS }, (_, r) => {
    let out = "";
    let now = "";
    for (let c = 0; c < COLUMNS; c++) {
      const [text, style] = draw(r, c);
      if (style !== now) out += `${now && "\x1b[39;49m"}${style && `\x1b[${style}m`}`;
      now = style;
      out += text;
    }
    return `${out}${now && "\x1b[39;49m"}`;
  });
}

/** Halfway from one pose to another: the arms pass through what lies between, and a change of face happens behind closed eyes. */
export function between(a: Pose, b: Pose): Pose {
  const arm = (x: Arm, y: Arm): Arm => (x === y ? x : ARM_LEVELS[Math.round((levelOf(x) + levelOf(y)) / 2)]!);
  return {
    ...b,
    body: a.body === b.body ? b.body : "stand",
    legs: a.body === b.body ? b.legs : "close",
    lean: Math.trunc((a.lean + b.lean) / 2),
    tip: Math.sign(a.tip + a.lean - b.tip - b.lean),
    left: arm(a.left, b.left),
    right: arm(a.right, b.right),
    eyes: a.eyes === b.eyes ? b.eyes : "shut",
    gaze: [Math.trunc((a.gaze[0] + b.gaze[0]) / 2), 0],
    mouth: a.mouth === b.mouth ? b.mouth : "none",
    marks: [],
  };
}
