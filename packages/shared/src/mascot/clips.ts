import type { Mark, Pose } from "./body.ts";

/** What a part of the pose is, by when it becomes that, ms. `every`: goes round by a clock of its own, so that tracks do not meet the same way twice. */
type Track<T> = { readonly [at: number]: T; readonly every?: number };
export interface Clip {
  /** What stays all along, where it is not how the mascot rests. */
  pose?: Partial<Pose>;
  /** What changes, part by part. */
  moves?: { readonly [K in keyof Pose]?: Track<Pose[K]> };
  /** How long all of it takes, ms. */
  lasts?: number;
  /** Goes round until something else happens, and blinks now and then. Otherwise it plays once and stays as it ended. */
  loop?: true;
  /**
   * How things stand is one picture. This is what moves in it where the place asks for it (`director(true, { idle: true })`): a track with
   * `every` goes round, one without plays once. All of them begin at the picture.
   */
  idle?: Clip["moves"];
  /** What it looks like where nothing may move, if not as it ends. */
  still?: Partial<Pose>;
}

const [ASKS, ASKS_LEFT, DONE, DONE_LEFT]: Mark[] = [
  [0, 8, "?", "accent"],
  [0, 1, "?", "accent"],
  [0, 8, "✓", "good"],
  [0, 1, "✓", "good"],
];
const bubble = (col: 1 | 8, text: "·" | "°"): Mark => [3, col, text, "dim"];
const ball = (row: 0 | 1): Mark => [row, 9, "●", "accent"];
/** The same ball, up and away. */
const far = (text: "°" | "·"): Mark => [0, 8, text, "accent"];
/** Rises beside a sleeper, by the row and column it has got to. */
const zed = (row: 0 | 1, col: 7 | 8 | 9, text: "z" | "Z"): Mark => [row, col, text, "dim"];
const dots = (text: "·" | "…"): Mark => [0, 8, text, "dim"];
/** Breathes: in, held for a moment, out. */
const BREATH: Track<boolean> = { 0: false, 800: true, 1920: false, every: 3200 };

/**
 * What the mascot does in each mood. The screen is drawn every 80 ms, so nothing is shorter than that. A push has a crouch before it and one
 * after it; the point of the head and the legs follow a lean by themselves, a moment late (`poseAt` in act.ts).
 */
export const CLIPS = {
  // ---- how things stand: one picture, and what moves in it where that is asked for ----
  /** Breathes, blinks, and once in a while looks round and is back with you. */
  rest: {
    idle: {
      full: BREATH,
      gaze: { 0: [0, 0], 7280: [-1, 0], 8160: [0, 0], every: 12_800 },
      lean: { 0: 0, 7360: -1, 8080: 0, every: 12_800 },
    },
  },
  /** Looks at what is being typed below; idle, follows it along the line and looks up for what comes next. */
  menu: {
    pose: { eyes: "down" },
    idle: {
      full: BREATH,
      eyes: { 0: "down", 3280: "shut", 3360: "open", 4560: "shut", 4640: "down", every: 5600 },
      gaze: { 0: [0, 0], 640: [-1, 0], 1360: [0, 0], 2000: [1, 0], 3280: [0, 0], every: 5600 },
    },
  },
  /** A secret is being typed: it does not look. Idle, it peeks over its arms at you, never down, and ducks behind them. */
  shy: {
    pose: { eyes: "hidden", left: "out", right: "out" },
    idle: {
      eyes: { 0: "hidden", 2400: "over", 3520: "hidden", 4880: "over", 5120: "hidden", every: 7200 },
      body: { 0: "stand", 3520: "low", 3760: "stand", 5120: "low", 5280: "stand", every: 7200 },
      tip: { 0: 0, 3760: 1, 3840: 0, 5280: -1, 5360: 0, every: 7200 },
    },
  },
  /** Idle, it breathes slowly, and the z rise with the breath going out. */
  sleep: {
    pose: {
      body: "low",
      eyes: "asleep",
      tone: "night",
      marks: [zed(0, 7, "z"), zed(0, 9, "Z")],
    },
    idle: {
      full: { 0: false, 960: true, 2480: false, every: 4800 },
      tip: { 0: 0, 1120: 1, 2640: 0, every: 4800 },
      marks: {
        0: [zed(0, 7, "z"), zed(0, 9, "Z")],
        640: [zed(0, 9, "Z")],
        1280: [],
        2480: [zed(1, 9, "z")],
        3120: [zed(0, 8, "z")],
        3760: [zed(0, 9, "Z")],
        4320: [zed(0, 7, "z"), zed(0, 9, "Z")],
        every: 4800,
      },
    },
  },
  /** Idle, it jumps once, trembles for a moment, then stands on its guard. */
  alarm: {
    pose: {
      eyes: "wide",
      left: "half",
      right: "half",
      tone: "pale",
      marks: [
        [0, 1, "!", "bad"],
        [0, 8, "!", "bad"],
      ],
    },
    idle: {
      body: { 0: "stand", 160: "low", 240: "air", 480: "low", 560: "stand" },
      legs: { 0: "rest", 240: "tight", 480: "flat", 560: "wide", 640: "rest" },
      eyes: { 0: "wide", 160: "shut", 240: "wide", 480: "shut", 560: "wide" },
      left: { 0: "half", 240: "high", 480: "up", 1120: "half" },
      right: { 0: "half", 240: "high", 480: "up", 1120: "half" },
      lean: { 0: 0, 640: 1, 720: 0, 800: 1, 880: 0, 960: 1, 1040: 0 },
      tip: { 0: 0, 3360: 1, 3440: -1, 3520: 1, 3600: 0, every: 4800 },
      gaze: { 0: [0, 0], 1600: [-1, 0], 2320: [1, 0], 3040: [0, 0], every: 4800 },
    },
  },
  /** Idle, it tilts its head to one side, then to the other. */
  guest: {
    pose: { lean: -1, marks: [ASKS!] },
    idle: {
      full: BREATH,
      lean: { 0: -1, 2320: 0, 2400: 1, 4720: 0, every: 4800 },
      eyes: { 0: "open", 2320: "shut", 2400: "open", 4720: "shut", every: 4800 },
      marks: { 0: [ASKS!], 2240: [], 2560: [ASKS_LEFT!], 4640: [], every: 4800 },
    },
  },
  /** Idle, it straightens up, holds an arm out for a signal, moves it about, and listens again. */
  away: {
    pose: { eyes: "doubt", lean: 1, tone: "pale", marks: [[0, 9, "?", "warn"]] },
    idle: {
      lean: { 0: 1, 1600: 0, 4080: 1, every: 6400 },
      eyes: { 0: "doubt", 1600: "shut", 1680: "open", 4000: "shut", 4160: "doubt", every: 6400 },
      gaze: { 0: [0, 0], 1840: [0, -1], 4000: [0, 0], every: 6400 },
      left: {
        0: "down",
        1680: "out",
        1760: "half",
        1840: "up",
        1920: "high",
        2480: "wave",
        2720: "high",
        3120: "wave",
        3360: "high",
        3840: "half",
        3920: "out",
        4000: "down",
        every: 6400,
      },
    },
  },
  /** Sits and looks up: nothing to do until something else happens. Idle, it shifts its weight, looks at you and up again. */
  wait: {
    pose: { body: "low", legs: "tuck", gaze: [0, -1], marks: [dots("…")] },
    idle: {
      full: BREATH,
      lean: { 0: 0, 2080: -1, 3840: 0, 6080: 1, 7600: 0, every: 8000 },
      gaze: { 0: [0, -1], 2000: [0, 0], 3920: [0, -1], 6000: [0, 0], 7680: [0, -1], every: 8000 },
      marks: { 0: [dots("…")], 2000: [], 3920: [dots("·")], 4400: [dots("…")], 6000: [], 7680: [dots("·")], every: 8000 },
    },
  },

  // ---- something goes on ----
  /** Swims on the spot: gathers, pushes off, glides. */
  connect: {
    loop: true,
    lasts: 1040,
    moves: {
      body: { 0: "low", 240: "stand", 320: "air", 800: "stand" },
      legs: { 0: "flat", 240: "close", 320: "tight", 560: "trail", 800: "wide" },
      gaze: { 0: [0, 0], 320: [0, -1], 720: [0, 0] },
      marks: { 0: [], 320: [bubble(1, "·")], 480: [bubble(1, "°"), bubble(8, "·")], 640: [bubble(8, "°")], 800: [] },
    },
    still: { body: "air", legs: "trail", gaze: [0, -1], marks: [bubble(1, "°")] },
  },
  /** Reads what the engine answers: two lines, half a third, then looks up from it at you. */
  read: {
    loop: true,
    lasts: 4320,
    moves: {
      eyes: { 0: "down", 1040: "shut", 1120: "down", 2160: "shut", 2240: "down", 3120: "shut", 3200: "open", 4240: "shut" },
      gaze: { 0: [-1, 0], 400: [0, 0], 1120: [-1, 0], 1520: [0, 0], 2240: [-1, 0], 2640: [0, 0] },
      lean: { 0: -1, 400: 0, 640: 1, 1040: 0, 1120: -1, 1520: 0, 1760: 1, 2160: 0, 2240: -1, 2640: 0 },
    },
    still: { eyes: "down", lean: -1, gaze: [-1, 0] },
  },
  /** The owner confirms the sign-in elsewhere: it looks at them, at the code beside it, and waves now and then. */
  login: {
    loop: true,
    lasts: 4160,
    moves: {
      lean: { 0: 0, 1200: 1, 1920: 0, 2560: -1, 3600: 0 },
      right: { 0: "down", 2480: "out", 2560: "up", 2720: "wave", 2880: "up", 3040: "wave", 3200: "up", 3440: "half", 3520: "down" },
      eyes: { 0: "open", 1120: "shut", 1200: "open", 2480: "shut", 2560: "happy", 3520: "shut", 3600: "open" },
      gaze: { 0: [0, 0], 1200: [1, 0], 1920: [0, 0] },
    },
    still: { lean: -1, right: "up" },
  },
  /** Looks for a price: here, there, up there. */
  look: {
    loop: true,
    lasts: 2080,
    moves: {
      lean: { 0: 0, 80: -1, 640: 0, 720: 1, 1280: 0 },
      gaze: { 0: [0, 0], 80: [-1, 0], 640: [0, 0], 720: [1, 0], 1280: [0, 0], 1440: [0, -1], 2000: [0, 0] },
      eyes: { 0: "open", 640: "shut", 720: "open", 1280: "shut", 1360: "open" },
      left: { 0: "down", 1440: "out", 2000: "down" },
      right: { 0: "down", 1440: "out", 2000: "down" },
      marks: { 0: [], 1520: [ASKS!], 2000: [] },
    },
    still: { lean: 1, left: "out", gaze: [1, 0] },
  },
  /** Goes over the quote with a glass before one eye, then thinks for a moment. */
  check: {
    loop: true,
    lasts: 2800,
    moves: {
      eyes: { 0: "shut", 80: "glass", 2240: "shut", 2320: "open" },
      right: { 0: "out", 80: "half", 2240: "out", 2320: "down" },
      gaze: { 0: [0, 0], 720: [1, 0], 1120: [0, 0], 1760: [1, 0], 2240: [0, 0], 2320: [0, -1] },
      lean: { 0: 0, 80: -1, 480: 0, 1120: -1, 1520: 0 },
    },
    still: { eyes: "glass", right: "half" },
  },
  /** Writes, lifts the pen, looks up, writes on. */
  sign: {
    loop: true,
    lasts: 1600,
    moves: {
      right: { 0: "lift", 80: "pen", 240: "stroke", 320: "pen", 480: "stroke", 560: "pen", 640: "stroke", 800: "pen", 960: "stroke", 1040: "lift" },
      eyes: { 0: "open", 80: "down", 1040: "shut", 1120: "open" },
      gaze: { 0: [0, 0], 80: [1, 0], 1040: [0, 0] },
      tip: { 0: 0, 240: 1, 320: 0, 480: 1, 560: 0, 640: 1, 800: 0, 960: 1, 1040: 0 },
    },
    still: { right: "pen", eyes: "down", gaze: [1, 0] },
  },
  /** Throws it up and looks after it. */
  send: {
    loop: true,
    lasts: 2000,
    moves: {
      body: { 0: "low", 320: "stand", 400: "air", 640: "low", 800: "stand" },
      legs: { 0: "flat", 320: "close", 400: "tight", 560: "trail", 640: "flat", 800: "rest" },
      right: { 0: "out", 240: "half", 320: "up", 400: "high", 960: "up", 1040: "half", 1120: "out", 1200: "down" },
      lean: { 0: -1, 320: 0 },
      tip: { 0: 0, 640: 1, 880: 0 },
      gaze: { 0: [0, 0], 320: [0, -1], 1520: [0, 0] },
      marks: { 0: [ball(1)], 320: [ball(0)], 400: [far("°")], 560: [far("·")], 640: [] },
    },
    still: { right: "up", lean: -1, gaze: [0, -1], marks: [ball(0)] },
  },
  /** The network takes its time, seconds or minutes: it taps its legs, looks up at what it has thrown and holds an arm out for it, looks round. */
  confirm: {
    loop: true,
    lasts: 7440,
    moves: {
      legs: {
        0: "rest",
        720: "tap1",
        800: "tap2",
        880: "tap3",
        960: "tap4",
        1040: "rest",
        1280: "tap1",
        1360: "tap2",
        1440: "tap3",
        1520: "tap4",
        1600: "rest",
        every: 2640,
      },
      gaze: { 0: [0, 0], 1600: [0, -1], 2560: [0, 0], 6720: [-1, 0] },
      lean: { 0: 0, 4000: 1, 4800: 0, 6720: -1 },
      right: { 0: "down", 1680: "out", 2560: "down" },
      marks: { 0: [], 1680: [far("·")], 1920: [far("°")], 2240: [far("·")], 2480: [] },
    },
    still: { legs: "tap1", right: "out", gaze: [0, -1], marks: [far("°")] },
  },

  // ---- something has just happened: once, then still ----
  /** To whoever has just signed in. */
  hello: {
    lasts: 2080,
    moves: {
      body: { 0: "low", 240: "air", 480: "low", 640: "stand" },
      legs: { 0: "flat", 240: "tight", 400: "trail", 480: "flat", 640: "wide", 720: "rest" },
      eyes: { 0: "open", 80: "shut", 240: "happy", 1840: "shut", 1920: "open" },
      lean: { 0: 0, 720: -1, 1760: 0 },
      right: {
        0: "down",
        560: "out",
        640: "half",
        720: "up",
        880: "wave",
        1040: "up",
        1200: "wave",
        1360: "up",
        1520: "wave",
        1680: "up",
        1760: "half",
        1840: "out",
        1920: "down",
      },
      mouth: { 0: "none", 320: "small", 1840: "none" },
      cheeks: { 0: false, 640: true, 1840: false },
    },
    still: { eyes: "happy", lean: -1, right: "up", mouth: "small", cheeks: true },
  },
  /** What had to wait goes on: it gets up, relieved. */
  resume: {
    lasts: 800,
    moves: {
      body: { 0: "low", 160: "stand", 240: "air", 400: "low", 480: "stand" },
      legs: { 0: "tuck", 160: "close", 240: "tight", 400: "flat", 480: "wide", 560: "rest" },
      eyes: { 0: "shut", 160: "happy", 720: "shut", 800: "open" },
      left: { 0: "down", 160: "out", 240: "half", 400: "out", 480: "down" },
      right: { 0: "down", 160: "out", 240: "half", 400: "out", 480: "down" },
    },
    still: { eyes: "happy", left: "out", right: "out" },
  },
  /** One thing done: a nod. */
  glad: {
    lasts: 1200,
    moves: {
      body: { 0: "stand", 160: "low", 320: "stand" },
      legs: { 0: "rest", 320: "close", 400: "rest" },
      eyes: { 0: "open", 80: "shut", 320: "happy" },
      mouth: { 0: "none", 320: "small" },
      cheeks: { 0: false, 400: true },
      marks: { 0: [], 480: [DONE!] },
    },
  },
  /** All of a basket bought: dances. */
  happy: {
    lasts: 2880,
    moves: {
      body: { 0: "low", 240: "stand", 320: "air", 560: "low", 640: "stand", 1120: "low", 1200: "stand", 1680: "low", 1840: "air", 2080: "low", 2160: "stand" },
      legs: {
        0: "flat",
        240: "close",
        320: "tight",
        560: "flat",
        640: "rest",
        1680: "flat",
        1840: "tight",
        2000: "trail",
        2080: "flat",
        2160: "wide",
        2240: "rest",
      },
      lean: { 0: 0, 640: -1, 1120: 0, 1200: 1, 1680: 0 },
      gaze: { 0: [0, 0], 1200: [-1, 0], 1680: [0, 0] },
      left: {
        0: "down",
        160: "out",
        320: "high",
        560: "half",
        640: "out",
        1120: "half",
        1200: "up",
        1360: "wave",
        1520: "up",
        1680: "half",
        1840: "high",
        2080: "up",
        2160: "half",
      },
      right: {
        0: "down",
        160: "out",
        320: "high",
        560: "half",
        640: "up",
        800: "wave",
        960: "up",
        1120: "half",
        1200: "out",
        1680: "half",
        1840: "high",
        2080: "up",
        2160: "half",
      },
      eyes: { 0: "open", 80: "shut", 240: "happy" },
      mouth: { 0: "none", 320: "open", 640: "small", 1680: "open" },
      cheeks: { 0: false, 640: true },
      marks: { 0: [], 2240: [DONE!] },
    },
  },
  /** A part bought, a part not: shows the one, then sees the other. No dance. */
  partial: {
    lasts: 2000,
    moves: {
      left: { 0: "out", 80: "half", 160: "up", 720: "half" },
      lean: { 0: 0, 800: 1 },
      gaze: { 0: [0, 0], 160: [-1, 0], 720: [0, 0], 800: [1, 0], 1280: [0, 0] },
      eyes: { 0: "open", 720: "shut", 800: "open", 1280: "shut", 1360: "doubt" },
      marks: { 0: [], 240: [DONE_LEFT!], 640: [DONE_LEFT!, [0, 9, "✗", "warn"]] },
    },
  },
  /** Nothing of it worked: takes it in, then sinks. */
  sad: {
    lasts: 2000,
    moves: {
      eyes: { 0: "open", 240: "shut", 400: "worried", 960: "shut", 1120: "worried", 1680: "shut", 1920: "worried" },
      mouth: { 0: "none", 480: "open", 960: "none" },
      tone: { 0: "calm", 400: "pale" },
      body: { 0: "stand", 1040: "low" },
      legs: { 0: "rest", 960: "wide", 1040: "flat" },
      tip: { 0: 0, 1200: 1, 1360: 2 },
    },
  },
} as const satisfies Record<string, Clip>;
export type Mood = keyof typeof CLIPS;
