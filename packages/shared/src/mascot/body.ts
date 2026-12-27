/**
 * The mascot's body: the parts it is put together from, and how a pose becomes pixels (docs/design/mascot.md). The terminal draws them as
 * characters (apps/mcp/src/cli/ui/mascot.ts), the panel as SVG (apps/web/src/components/common/mascot.tsx).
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
  /** Its arms a little lower: it looks over them. */
  over: [
    ["...KKK", "aaaaaa"],
    [".KKK..", "aaaaaa"],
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
  /** Breathed in: the shoulders are a pixel wider on both sides. */
  full: boolean;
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
  full: false,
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
export type Ink = readonly [exact: string, near: number, basic: number];
/** Dark, the pupil of a big eye (dark too, but it stays where there are no colours), glint, white, cheeks, pen. */
export const INKS = {
  k: ["#0E1B28", 234, 30],
  q: ["#0E1B28", 234, 30],
  g: ["#FFFFFF", 231, 97],
  W: ["#FFFFFF", 231, 97],
  p: ["#F7A8C4", 218, 95],
  y: ["#FFD98A", 222, 93],
} as const;
/** `b` is the brand's own colour, `t` its light above, `s` its shade below, in raised arms and in those before the eyes (`a`). */
export const TONES = {
  calm: { t: ["#86D6FA", 117, 96], b: ["#68C9F5", 81, 96], s: ["#4AADDB", 74, 36] },
  /** Of fright and worry. */
  pale: { t: ["#BCE4F5", 195, 96], b: ["#A3D8EF", 153, 96], s: ["#7DB8D6", 110, 36] },
  /** Asleep: the light is off. */
  night: { t: ["#5AAAD0", 74, 36], b: ["#4C9CC4", 74, 36], s: ["#3A7FA6", 67, 36] },
} as const;
export type Tone = keyof typeof TONES;

type Pixels = string[][];
const put = (px: Pixels, row: number, col: number, ink: string) => {
  if (px[row]?.[col] !== undefined) px[row]![col] = ink;
};
const mirrored = (side: number, col: number): number => (side === 0 ? col : ACROSS - 1 - col);

/** Under a crouching head there is one row for the legs. A raised arm leaves a stump where it hung. */
function putLegs(px: Pixels, p: Pose) {
  const low = p.body === "low";
  const [upper, lower] = LEGS[p.legs];
  const rows = !low ? [upper, lower] : ["", upper === "" ? lower : LEGS.flat[1]];
  for (const [i, row] of rows.entries())
    for (const [col, on] of [...row].entries()) {
      const edge = Math.min(col, ACROSS - 1 - col);
      const raised = edge < 5 && (col < 5 ? p.left : p.right) !== "down";
      const stump = (i === 0 && edge > 2) || (low && edge > 1);
      if (on === "#" && (!raised || stump)) put(px, DOWN - 2 + i, col, "b");
    }
}

function putHead(px: Pixels, p: Pose) {
  const { top, rows } = BODIES[p.body];
  for (const [i, [from, to]] of rows.entries()) {
    // A leaning head moves the more the higher.
    const by = i === 0 ? p.lean * 2 + p.tip : i < 4 ? p.lean : 0;
    const more = p.full && (i === 1 || i === 2) ? 1 : 0;
    for (let col = from + by - more; col <= to + by + more; col++) put(px, top + i, col, "b");
  }
}

function putArm(px: Pixels, top: number, side: number, arm: Arm) {
  const { from, rows } = ARMS[arm];
  // It grows out of the head, however far that is drawn in.
  if (rows.length > 0) for (let col = 1; px[top + 5]![mirrored(side, col)] === "."; col++) put(px, top + 5, mirrored(side, col), "b");
  for (const [i, row] of rows.entries())
    for (const [col, on] of [...row].entries()) if (on !== ".") put(px, top + from + i, mirrored(side, col), on === "#" ? "b" : on);
}

/** Eyes that look up or far aside keep a rim, or they would run into the background. */
function putRim(px: Pixels, row: number, from: number, to: number) {
  for (let col = from; col <= to; col++) if (px[row]![col] === ".") put(px, row, col, "b");
}

/** Where the drawing of an eye begins; what is wider than three pixels begins further out. */
const eyeAt = (side: number, wide: number): number => (wide === 3 ? EYE.at[side]! : side === 0 ? EYE.at[0] + 3 - wide : EYE.at[1] - 1);

function putEye(px: Pixels, p: Pose, side: number, art: Rows) {
  const [dx, dy] = p.gaze;
  const big = art.length === 3;
  // Of a big eye only the pupil looks.
  const [col, row] = [eyeAt(side, art[0]!.length) + p.lean + (big ? 0 : dx), BODIES[p.body].top + EYE.row + (big ? 0 : dy)];
  for (const [i, line] of art.entries()) {
    for (const [c, ink] of [...line].entries()) if (ink !== ".") put(px, row + i, col + c, big && ink === "k" ? "W" : ink === "K" ? "k" : ink);
    putRim(px, row + i, col - 1, col - 1);
    putRim(px, row + i, col + line.length, col + line.length);
  }
  putRim(px, row - 1, col, col + art[0]!.length - 1);
  if (big) for (const c of [1, 2]) put(px, row + 1 + Math.max(0, dy), col + c + Math.sign(dx), "q");
}

/** The glint goes where both eyes have a colour to spare for it, the light's side first; looking far aside they have none. */
function putGlint(px: Pixels, p: Pose) {
  const lit = EYES[p.eyes].flatMap((art, side) => {
    const row = (art as Rows).findIndex((line) => line.includes("KKK"));
    return row < 0 ? [] : [[BODIES[p.body].top + EYE.row + p.gaze[1] + row, EYE.at[side]! + p.lean + p.gaze[0]] as const];
  });
  const spare = [0, 2, 1].find((c) =>
    lit.every(([row, at]) => {
      const cell = cellAt(px, row >> 1, (at + c) >> 1);
      cell[(row % 2) * 2 + ((at + c) % 2)] = "g";
      return new Set(cell).size < 3;
    }),
  );
  if (spare !== undefined) for (const [row, at] of lit) put(px, row, at + spare, "g");
}

/** Eight rows of twenty pixels; "." is nothing. */
export function pixelsOf(p: Pose): string[][] {
  const px: Pixels = Array.from({ length: DOWN }, () => Array<string>(ACROSS).fill("."));
  const { top } = BODIES[p.body];
  putLegs(px, p);
  putHead(px, p);
  for (const [side, arm] of [p.left, p.right].entries()) putArm(px, top, side, arm);
  for (const [side, art] of EYES[p.eyes].entries()) putEye(px, p, side, art);
  if (p.mouth !== "none") for (let col = 8; col < 13; col++) put(px, top + 6, col, "b"); // A chin, or it would open into the gap between the legs.
  for (const [c, on] of [...MOUTHS[p.mouth]].entries()) if (on === "#") put(px, top + 5, 9 + c, "k");
  // Drawn out in the air, the head has no room for cheeks.
  if (p.cheeks && p.body !== "air") for (const col of [2, 3, 16, 17]) put(px, top + 5 - (top % 2), col, "p");
  putGlint(px, p);
  return px;
}

/** Upper left, upper right, lower left, lower right. */
export const cellAt = (px: readonly (readonly string[])[], row: number, col: number): string[] =>
  [0, 1].flatMap((r) => [0, 1].map((c) => px[row * 2 + r]![col * 2 + c]!));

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
