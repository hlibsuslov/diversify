/** Made by scripts/mascot/cover.py together with cover.webp; don't edit. */
export const SHEET = { side: 288, columns: 8, count: 63, fps: 24 } as const;

/** Where the mascot can stay, and the picture of it. */
export const PLACES = {
  asleep: 0,
  awake: 1,
  covered: 2,
  peek: 3,
  kind: 4,
  opened: 5,
} as const;
export type Place = keyof typeof PLACES;

/** The ways between them, picture by picture. `back`: it may also be walked from its end. */
export const WAYS: readonly { from: Place; to: Place; back: boolean; cells: readonly number[] }[] = [
  { from: "asleep", to: "awake", back: true, cells: [0, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1] },
  { from: "awake", to: "covered", back: true, cells: [1, 16, 17, 18, 19, 20, 21, 22, 23, 24, 2] },
  { from: "covered", to: "peek", back: true, cells: [2, 25, 26, 27, 28, 29, 30, 31, 3] },
  { from: "awake", to: "kind", back: false, cells: [1, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 4] },
  { from: "kind", to: "awake", back: false, cells: [4, 45, 46, 47, 1] },
  { from: "covered", to: "opened", back: false, cells: [2, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 5] },
];
