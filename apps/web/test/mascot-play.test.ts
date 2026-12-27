import { existsSync } from "node:fs";
import { MOODS } from "@diversify/shared/mascot";
import { describe, expect, it } from "vitest";
import { FILMS, SHEETS } from "../src/components/common/mascot-films";
import { directionOf, type Figure, lengthOf, nextPictureIn, nextVibe, onceMs, pictureAt, pictureOfGaze, VIBES } from "../src/components/common/mascot-play";

const figures = Object.keys(FILMS) as Figure[];

describe("the mascot's films in the panel", () => {
  it("are there for every mood", () => {
    expect(figures).toEqual(expect.arrayContaining([...MOODS]));
    for (const mood of figures) expect(existsSync(new URL(`../src/assets/mascot/${mood}.webp`, import.meta.url)), mood).toBe(true);
  });
  it("end one round at the picture the mood stands as, without a leap", () => {
    for (const mood of figures) {
      let last = pictureAt(mood, "once", 0).picture;
      for (let ms = 0; ; ms += 1000 / SHEETS.fps / 2) {
        const { picture, over } = pictureAt(mood, "once", ms);
        expect((picture - last + FILMS[mood].count) % FILMS[mood].count, `${mood} at ${ms}`).toBeLessThanOrEqual(1);
        last = picture;
        if (over) break;
        expect(ms, mood).toBeLessThan(2 * lengthOf(mood));
      }
      expect(last, mood).toBe(pictureAt(mood, false, 0).picture);
    }
  });
  it("need no work until the next picture", () => {
    for (const ms of [0, 10, 66, 1_000, 61_234.5]) {
      const now = pictureAt("send", true, ms).picture;
      const left = nextPictureIn(ms);
      expect(left).toBeGreaterThan(0);
      expect(pictureAt("send", true, ms + left - 0.01).picture).toBe(now);
      expect(pictureAt("send", true, ms + left + 0.01).picture).toBe((now + 1) % FILMS.send.count);
    }
  });
  it("say how long that round takes", () => {
    for (const mood of figures) {
      expect(pictureAt(mood, "once", onceMs(mood) + 1).over, mood).toBe(true);
      if (onceMs(mood) > 100) expect(pictureAt(mood, "once", onceMs(mood) - 100).over, mood).toBe(false);
    }
  });
  it("go round for as long as something happens", () => {
    expect(pictureAt("send", true, 3_600_000).over).toBe(false);
    expect(pictureAt("glad", true, 3_600_000)).toEqual({ picture: FILMS.glad.count - 1, over: true });
  });
});

describe("the mascot with nothing to do", () => {
  it("never does the same twice in a row", () => {
    for (const last of VIBES) for (const chance of [0, 0.5, 0.999, 1]) expect(VIBES.filter((v) => v !== last)).toContain(nextVibe(last, chance));
  });
});

describe("eyes that follow the pointer", () => {
  it("look straight at what is on the figure, and as far aside as they can at the edge of the window", () => {
    expect(pictureOfGaze(directionOf(0, 0))).toBe(FILMS.gaze.still);
    expect(pictureOfGaze(directionOf(-2_000, -2_000))).toBe(0);
    expect(pictureOfGaze(directionOf(2_000, 2_000))).toBe(FILMS.gaze.count - 1);
  });
});
