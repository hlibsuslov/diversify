import type { Clip, Eyes, Legs } from "./mascot.ts";

/**
 * What the mascot does in each mood, frame by frame. A frame states only what may live: the eyes, the tentacles, a hop of half a row and a small
 * mark beside the body. The rest is the drawing in mascot.ts.
 */

// The two pixel rows of the tentacles, 16 across. Four of them in every pose.
const LEGS = {
  rest: ["..##..#..#..##..", ".##..##..##..##."],
  /** Drawn in, straight down. */
  close: ["..##..#..#..##..", "..##..#..#..##.."],
  /** Bunched up, before a push and after it. */
  tight: ["...##.#..#.##...", "....#.#..#.#...."],
  wide: [".###..#..#..###.", "##...##..##...##"],
  left: ["..##..#..#..##..", "##..##..##..##.."],
  right: ["..##..#..#..##..", "..##..##..##..##"],
  /** One arm up, or both; the tip in the row above is the other half of the wave. */
  armRight: ["..##..#..#..####", ".##..##..##....."],
  armLeft: ["####..#..#..##..", ".....##..##..##."],
  arms: ["####..#..#..####", ".....##..##....."],
  /** Lifts one tentacle after another, as fingers on a table. */
  drum1: ["..##..#..#..##..", "......#..##..##."],
  drum2: ["..##..#..#..##..", ".##......##..##."],
  drum3: ["..##..#..#..##..", ".##..##......##."],
  drum4: ["..##..#..#..##..", ".##..##..#......"],
  /** The right one writes. */
  pen1: ["..##..#..#..###.", ".##..##..##...#."],
  pen2: ["..##..#..#..####", ".##..##..##....#"],
  pen3: ["..##..#..#..##..", ".##..##..##..#.."],
  flat: ["..##..#..#..##..", "####..#..#..####"],
} as const satisfies Record<string, Legs>;

// Each eye is two pixels wide and may open into the row above; the row below stays shut, or it would run into the gaps of the tentacles.
const EYES = {
  open: ["..", "##"],
  shut: ["..", ".."],
  up: ["##", ".."],
  big: ["##", "##"],
  left: ["..", "#."],
  right: ["..", ".#"],
  /** Slanted, for a worried look. */
  rising: [".#", "#."],
  falling: ["#.", ".#"],
} as const satisfies Record<string, Eyes>;
const both = (e: keyof typeof EYES) => [EYES[e], EYES[e]] as const;
const worried = [EYES.rising, EYES.falling] as const;

export const CLIPS = {
  // ---- they stand still: nothing happens, or somebody is waited for ----
  rest: { loop: false, frames: [{ ms: 1_000 }] },
  sleep: {
    loop: false,
    frames: [
      {
        ms: 1_000,
        eyes: both("shut"),
        legs: LEGS.flat,
        marks: [
          [0, 7, "z", "dim"],
          [1, 7, "z", "dim"],
        ],
      },
    ],
  },
  alarm: {
    loop: false,
    frames: [
      {
        ms: 1_000,
        eyes: both("big"),
        legs: LEGS.wide,
        marks: [
          [0, 0, "!", "bad"],
          [0, 7, "!", "bad"],
        ],
      },
    ],
  },
  guest: { loop: false, frames: [{ ms: 1_000, eyes: both("right"), legs: LEGS.right, marks: [[0, 7, "?", "accent"]] }] },
  away: { loop: false, frames: [{ ms: 1_000, eyes: [EYES.open, EYES.shut], legs: LEGS.left, marks: [[0, 7, "?", "warn"]] }] },
  wait: { loop: false, frames: [{ ms: 1_000, eyes: both("up"), legs: LEGS.close, marks: [[0, 7, "…", "dim"]] }] },

  // ---- something goes on ----
  /** Swims on the spot: gathers, pushes off, glides, opens. */
  connect: {
    loop: true,
    frames: [
      { ms: 200, legs: LEGS.wide },
      { ms: 90, legs: LEGS.close },
      { ms: 130, legs: LEGS.tight, up: true, eyes: both("shut"), marks: [[3, 1, "·", "dim"]] },
      { ms: 260, legs: LEGS.tight, up: true, marks: [[3, 6, "·", "dim"]] },
      { ms: 150, legs: LEGS.close, up: true },
      { ms: 170, legs: LEGS.rest },
    ],
  },
  login: {
    loop: true,
    frames: [
      { ms: 700 },
      { ms: 480, eyes: both("left"), legs: LEGS.left },
      { ms: 110, eyes: both("shut") },
      { ms: 480, eyes: both("right"), legs: LEGS.right },
      { ms: 260 },
      { ms: 150, legs: LEGS.armRight },
      { ms: 150, legs: LEGS.armRight, tips: "right" },
      { ms: 150, legs: LEGS.armRight },
      { ms: 200, legs: LEGS.armRight, tips: "right" },
    ],
  },
  /** Looks for a price: here, there, up. */
  look: {
    loop: true,
    frames: [
      { ms: 420, eyes: both("left"), legs: LEGS.left },
      { ms: 90, eyes: both("shut") },
      { ms: 420, eyes: both("right"), legs: LEGS.right },
      { ms: 140, legs: LEGS.rest },
      { ms: 320, eyes: both("big"), up: true, legs: LEGS.close, marks: [[0, 7, "?", "accent"]] },
      { ms: 120, legs: LEGS.rest },
    ],
  },
  /** Goes over the quote, one eye narrowed, then the other. */
  check: {
    loop: true,
    frames: [
      { ms: 420, eyes: [EYES.big, EYES.shut], legs: LEGS.close },
      { ms: 180, eyes: both("left"), legs: LEGS.close },
      { ms: 180, eyes: both("right"), legs: LEGS.close },
      { ms: 420, eyes: [EYES.shut, EYES.big], legs: LEGS.close },
      { ms: 180, eyes: both("right"), legs: LEGS.close },
      { ms: 180, eyes: both("left"), legs: LEGS.close },
    ],
  },
  sign: {
    loop: true,
    frames: [
      { ms: 140, eyes: both("right"), legs: LEGS.pen1 },
      { ms: 90, eyes: both("right"), legs: LEGS.pen2 },
      { ms: 140, eyes: both("right"), legs: LEGS.pen3 },
      { ms: 90, eyes: both("right"), legs: LEGS.pen1 },
      { ms: 260, eyes: both("right"), legs: LEGS.pen2 },
      { ms: 90, eyes: both("shut"), legs: LEGS.pen3 },
    ],
  },
  /** Crouches, then shoots up and leaves bubbles. */
  send: {
    loop: true,
    frames: [
      { ms: 240, eyes: both("up"), legs: LEGS.flat },
      { ms: 90, legs: LEGS.tight, up: true, marks: [[3, 1, "·", "dim"]] },
      {
        ms: 110,
        legs: LEGS.tight,
        up: true,
        marks: [
          [3, 1, "°", "dim"],
          [3, 6, "·", "dim"],
        ],
      },
      { ms: 160, legs: LEGS.close, up: true, marks: [[3, 7, "°", "dim"]] },
      { ms: 130, legs: LEGS.wide },
    ],
  },
  /** Drums its tentacles while the network takes its time. */
  confirm: {
    loop: true,
    frames: [
      { ms: 130, legs: LEGS.drum1 },
      { ms: 100, legs: LEGS.drum2 },
      { ms: 100, legs: LEGS.drum3 },
      { ms: 130, legs: LEGS.drum4 },
      { ms: 420 },
      { ms: 130, eyes: both("right"), legs: LEGS.drum1 },
      { ms: 100, eyes: both("right"), legs: LEGS.drum2 },
      { ms: 100, eyes: both("right"), legs: LEGS.drum3 },
      { ms: 130, eyes: both("right"), legs: LEGS.drum4 },
      { ms: 300, eyes: both("right") },
      { ms: 90, eyes: both("shut") },
    ],
  },

  // ---- something has just happened: once, then still ----
  hello: {
    loop: false,
    frames: [
      { ms: 90, eyes: both("shut"), legs: LEGS.close },
      { ms: 110, eyes: both("up"), legs: LEGS.close, up: true },
      { ms: 170, eyes: both("up"), legs: LEGS.armRight },
      { ms: 150, eyes: both("up"), legs: LEGS.armRight, tips: "right" },
      { ms: 150, eyes: both("up"), legs: LEGS.armRight },
      { ms: 150, eyes: both("up"), legs: LEGS.armRight, tips: "right" },
      { ms: 150, eyes: both("up"), legs: LEGS.armRight },
      { ms: 220, eyes: both("up"), legs: LEGS.armRight, tips: "right" },
      { ms: 90, eyes: both("shut") },
      { ms: 400 },
    ],
  },
  happy: {
    loop: false,
    frames: [
      { ms: 130, eyes: both("shut"), legs: LEGS.flat },
      { ms: 130, eyes: both("up"), legs: LEGS.tight, up: true },
      { ms: 150, eyes: both("up"), legs: LEGS.armLeft, tips: "left", marks: [[0, 1, "♪", "good"]] },
      { ms: 90, eyes: both("up"), legs: LEGS.close, up: true },
      { ms: 150, eyes: both("up"), legs: LEGS.armRight, tips: "right", marks: [[0, 6, "♪", "good"]] },
      { ms: 90, eyes: both("up"), legs: LEGS.close, up: true },
      { ms: 150, eyes: both("up"), legs: LEGS.armLeft, tips: "left", marks: [[0, 0, "♪", "good"]] },
      { ms: 110, eyes: both("up"), legs: LEGS.tight, up: true },
      { ms: 900, eyes: both("up"), legs: LEGS.arms, tips: "both", marks: [[0, 7, "✓", "good"]] },
    ],
  },
  partial: {
    loop: false,
    frames: [
      { ms: 130, eyes: both("up"), legs: LEGS.close, up: true },
      { ms: 300, eyes: both("up"), legs: LEGS.armLeft, tips: "left", marks: [[0, 0, "✓", "good"]] },
      { ms: 110, eyes: both("shut"), legs: LEGS.armLeft, marks: [[0, 0, "✓", "good"]] },
      {
        ms: 900,
        eyes: [EYES.open, EYES.up],
        legs: LEGS.armLeft,
        marks: [
          [0, 0, "✓", "good"],
          [0, 7, "?", "warn"],
        ],
      },
    ],
  },
  sad: {
    loop: false,
    frames: [
      { ms: 260 },
      { ms: 160, eyes: both("shut") },
      { ms: 340, eyes: worried, legs: LEGS.close },
      { ms: 220, eyes: both("shut"), legs: LEGS.close },
      { ms: 900, eyes: worried, legs: LEGS.flat },
    ],
  },
} as const satisfies Record<string, Clip>;
