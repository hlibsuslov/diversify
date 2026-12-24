import type { Mark, Pose } from "./mascot-body.ts";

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
  /** What it looks like where nothing may move, if not as it ends. */
  still?: Partial<Pose>;
}

const [ASKS, DONE, DONE_LEFT]: Mark[] = [
  [0, 8, "?", "accent"],
  [0, 8, "✓", "good"],
  [0, 1, "✓", "good"],
];
const bubble = (col: 1 | 8, text: "·" | "°"): Mark => [3, col, text, "dim"];
const ball = (row: 0 | 1): Mark => [row, 9, "●", "accent"];

/**
 * What the mascot does in each mood. The screen is drawn every 80 ms, so nothing is shorter than that. A push has a crouch before it and one
 * after it; the point of the head and the legs follow a lean by themselves, a moment late (`poseAt` in mascot.ts).
 */
export const CLIPS = {
  // ---- how things stand: one picture ----
  rest: {},
  /** Looks at what is being typed below. */
  menu: { pose: { eyes: "down" } },
  /** A secret is being typed: it does not look. */
  shy: { pose: { eyes: "hidden", left: "out", right: "out" } },
  sleep: {
    pose: {
      body: "low",
      eyes: "asleep",
      tone: "night",
      marks: [
        [0, 7, "z", "dim"],
        [0, 9, "Z", "dim"],
      ],
    },
  },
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
  },
  guest: { pose: { lean: -1, marks: [ASKS!] } },
  away: { pose: { eyes: "doubt", lean: 1, tone: "pale", marks: [[0, 9, "?", "warn"]] } },
  /** Sits and looks up: nothing to do until something else happens. */
  wait: { pose: { body: "low", legs: "tuck", gaze: [0, -1], marks: [[0, 8, "…", "dim"]] } },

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
  /** Reads what the engine answers, line after line, and looks up from it. */
  read: {
    loop: true,
    lasts: 4320,
    moves: {
      eyes: { 0: "down", 1040: "shut", 1120: "down", 2160: "shut", 2240: "down", 3280: "shut", 3360: "open", 4240: "shut" },
      gaze: { 0: [-1, 0], 400: [0, 0], every: 1120 },
      lean: { 0: -1, 400: 0, 640: 1, 1040: 0, every: 1120 },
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
      eyes: { 0: "open", 2560: "happy", 3520: "open" },
    },
    still: { lean: -1, right: "up" },
  },
  /** Looks for a price: here, there, up there. */
  look: {
    loop: true,
    lasts: 2080,
    moves: {
      lean: { 0: 0, 80: -1, 640: 0, 720: 1, 1280: 0 },
      gaze: { 0: [0, 0], 80: [-1, 0], 640: [0, 0], 1440: [0, -1], 2000: [0, 0] },
      eyes: { 0: "open", 640: "shut", 720: "open", 1280: "shut", 1360: "open" },
      left: { 0: "down", 1440: "out", 2000: "down" },
      right: { 0: "down", 1440: "out", 2000: "down" },
      marks: { 0: [], 1520: [ASKS!], 2000: [] },
    },
    still: { lean: 1, left: "out" },
  },
  /** Goes over the quote with a glass before one eye, then thinks for a moment. */
  check: {
    loop: true,
    lasts: 2800,
    moves: {
      eyes: { 0: "shut", 80: "glass", 2240: "shut", 2320: "open" },
      right: { 0: "out", 80: "half", 2240: "out", 2320: "down" },
      gaze: { 0: [0, 0], 80: [-1, 0], 480: [0, 0], 720: [1, 0], 1120: [-1, 0], 1520: [0, 0], 1760: [1, 0], 2240: [0, 0], 2320: [0, -1] },
      tip: { 0: 0, 560: 1, 640: 0, 1200: -1, 1280: 0 },
    },
    still: { eyes: "glass", right: "half" },
  },
  /** Writes, lifts the pen, looks up, writes on. */
  sign: {
    loop: true,
    lasts: 1600,
    moves: {
      right: { 0: "lift", 80: "pen", 240: "stroke", 320: "pen", 480: "stroke", 560: "pen", 640: "stroke", 800: "pen", 960: "stroke", 1040: "lift" },
      eyes: { 0: "open", 80: "down", 1040: "open" },
      tip: { 0: 0, 240: 1, 320: 0, 480: 1, 560: 0, 640: 1, 800: 0, 960: 1, 1040: 0 },
    },
    still: { right: "pen", eyes: "down" },
  },
  /** Throws it up and looks after it. */
  send: {
    loop: true,
    lasts: 2000,
    moves: {
      body: { 0: "low", 320: "stand", 400: "air", 640: "low", 720: "stand" },
      legs: { 0: "flat", 320: "close", 400: "tight", 640: "flat", 720: "rest" },
      right: { 0: "out", 240: "half", 320: "up", 400: "high", 960: "up", 1040: "half", 1120: "down" },
      lean: { 0: -1, 320: 0 },
      gaze: { 0: [0, 0], 320: [0, -1], 1440: [0, 0] },
      tip: { 0: 0, 720: 1, 800: 0 },
      marks: { 0: [ball(1)], 320: [ball(0)], 400: [] },
    },
    still: { right: "up", lean: -1, gaze: [0, -1], marks: [ball(0)] },
  },
  /** The network takes its time, seconds or minutes: it taps its legs, looks up, looks round. */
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
    },
    still: { legs: "tap1", gaze: [0, -1] },
  },

  // ---- something has just happened: once, then still ----
  /** To whoever has just signed in. */
  hello: {
    lasts: 1920,
    moves: {
      body: { 0: "low", 160: "air", 400: "low", 480: "stand" },
      legs: { 0: "flat", 160: "tight", 320: "trail", 400: "flat", 480: "wide", 560: "rest" },
      eyes: { 0: "open", 80: "shut", 160: "happy", 1680: "shut", 1760: "open" },
      lean: { 0: 0, 560: -1, 1600: 0 },
      right: { 0: "down", 480: "half", 560: "up", 720: "wave", 880: "up", 1040: "wave", 1200: "up", 1360: "wave", 1520: "up", 1600: "half", 1680: "down" },
      mouth: { 0: "none", 240: "small", 1600: "none" },
      cheeks: { 0: false, 480: true, 1680: false },
    },
    still: { eyes: "happy", lean: -1, right: "up", mouth: "small", cheeks: true },
  },
  /** What had to wait goes on: it gets up, relieved. */
  resume: {
    lasts: 720,
    moves: {
      body: { 0: "low", 160: "stand", 240: "air", 400: "low", 480: "stand" },
      legs: { 0: "tuck", 160: "close", 240: "tight", 400: "flat", 480: "rest" },
      eyes: { 0: "shut", 80: "open", 160: "happy", 640: "open" },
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
    lasts: 2720,
    moves: {
      body: { 0: "low", 160: "stand", 240: "air", 480: "low", 560: "stand", 1520: "low", 1600: "air", 1840: "low", 1920: "stand" },
      legs: {
        0: "flat",
        160: "close",
        240: "tight",
        480: "flat",
        560: "rest",
        1520: "flat",
        1600: "tight",
        1760: "trail",
        1840: "flat",
        1920: "wide",
        2000: "rest",
      },
      lean: { 0: 0, 560: -1, 1040: 1, 1520: 0 },
      gaze: { 0: [0, 0], 1040: [-1, 0], 1520: [0, 0] },
      left: {
        0: "down",
        80: "out",
        240: "high",
        480: "half",
        560: "out",
        1040: "half",
        1120: "up",
        1280: "wave",
        1440: "up",
        1520: "half",
        1600: "high",
        1840: "up",
        1920: "half",
      },
      right: {
        0: "down",
        80: "out",
        240: "high",
        480: "half",
        560: "up",
        720: "wave",
        880: "up",
        1040: "half",
        1120: "out",
        1520: "half",
        1600: "high",
        1840: "up",
        1920: "half",
      },
      eyes: { 0: "open", 80: "shut", 160: "happy" },
      mouth: { 0: "none", 240: "open", 560: "small", 1520: "open" },
      cheeks: { 0: false, 560: true },
      marks: { 0: [], 2000: [DONE!] },
    },
  },
  /** A part bought, a part not: shows the one, then sees the other. No dance. */
  partial: {
    lasts: 2000,
    moves: {
      left: { 0: "out", 80: "half", 160: "up", 720: "half" },
      lean: { 0: 0, 800: 1 },
      gaze: { 0: [0, 0], 160: [-1, 0], 720: [0, 0] },
      eyes: { 0: "open", 720: "shut", 800: "open", 1200: "shut", 1280: "doubt" },
      marks: { 0: [], 240: [DONE_LEFT!], 880: [DONE_LEFT!, [0, 9, "✗", "warn"]] },
    },
  },
  /** Nothing of it worked: takes it in, then sinks. */
  sad: {
    lasts: 2000,
    moves: {
      eyes: { 0: "open", 240: "shut", 400: "worried", 960: "shut", 1120: "worried" },
      mouth: { 0: "none", 480: "open", 960: "none" },
      tone: { 0: "calm", 400: "pale" },
      body: { 0: "stand", 1040: "low" },
      legs: { 0: "rest", 960: "wide", 1040: "flat" },
      tip: { 0: 0, 1200: 1, 1360: 2 },
    },
  },
} as const satisfies Record<string, Clip>;
export type Mood = keyof typeof CLIPS;
