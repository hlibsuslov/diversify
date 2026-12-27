import { describe, expect, it } from "vitest";
import { between, cellAt, type Clip, CLIPS, director, lengthOf, MOODS, type Mood, pixelsOf, poseAt, poseOf, REST } from "@diversify/shared/mascot";
import { beside, type Depth, MASCOT, mascot, roomBeside } from "../src/cli/ui/mascot.ts";
import { moodOf } from "../src/cli/ui/live-view.ts";
import { theme, width } from "../src/cli/ui/text.ts";
import { header, moodOfState } from "../src/cli/ui/views.ts";

/** How it looks with nothing to do, as it was drawn. A change to these lines is a change of the character. */
const RESTS = ["   ▄██▄   ", " ▟█▀███▀▙ ", " █▙▄██▙▄█ ", "▗▛▘█▘▝█▝▜▖"];
const bare = (s: string) => s.replace(/\x1b\[[\d;]*m/g, "");
const themes: Record<Depth, ReturnType<typeof theme>> = {
  true: theme({ COLORTERM: "truecolor", TERM: "xterm-256color" }),
  256: theme({ TERM: "xterm-256color" }),
  16: theme({ TERM: "xterm" }),
  none: theme({ NO_COLOR: "1", COLORTERM: "truecolor" }),
};
const still = (env: Record<string, string>) => theme({ ...env, DIVERSIFY_REDUCED_MOTION: "1" });
const STILL: Mood[] = ["rest", "menu", "shy", "sleep", "alarm", "guest", "away", "wait"];
/** Every picture the eight show where the place asks for them to move: longer than any of their clocks. */
const IDLE = Array.from({ length: 21_000 / 80 }, (_, i) => i * 80);
/** The eight as they stand where nobody asks for that, as they were drawn. */
const STANDS: Record<string, string[]> = {
  rest: ["   ▄██▄   ", " ▟█▀███▀▙ ", " █▙▄██▙▄█ ", "▗▛▘█▘▝█▝▜▖"],
  menu: ["   ▄██▄   ", " ▟██████▙ ", " ██▄███▄█ ", "▗▛▘█▘▝█▝▜▖"],
  shy: ["   ▄██▄   ", "▗████████▖", "██████████", " ▝▘█▘▝█▝▘ "],
  sleep: ["   ▗▄▄▖z Z", " ▗██████▖ ", " █▙▚██▙▚█ ", "▄█▛█▛▜█▜█▄"],
  alarm: [" ! ▄██▄ ! ", "▖▟▀▀██▀▀▙▗", "▜█▝▘██▝▘█▛", " ▝▘█▘▝█▝▘ "],
  guest: ["  ▗██▄▖ ? ", "▗█▀███▀█▖ ", " █▄▟██▄▟█ ", "▗▛▘█▘▝█▝▜▖"],
  away: ["   ▗▄██▖ ?", " ▗█████▀█▖", " ██▄▟██▄▟ ", "▗▛▘█▘▝█▝▜▖"],
  wait: ["   ▗▄▄▖ … ", " ▗█▀███▀▖ ", " █▙▄██▙▄█ ", " ▜▛█▛▜█▜▛ "],
};
/** Every picture a mood shows: once round by the longest of its clocks, or until it ends. */
const moments = (mood: Mood): number[] => {
  const until = (CLIPS[mood] as Clip).lasts ?? 0;
  return Array.from({ length: Math.ceil(until / 80) + 1 }, (_, i) => i * 80);
};

describe("the mascot", () => {
  it("is this drawing, in the brand's colour", () => {
    expect(mascot(themes.none, { mood: "rest", ms: 0 })).toEqual(RESTS);
    expect(mascot(themes.true, { mood: "rest", ms: 0 }).join("")).toContain("2;104;201;245");
    expect(MASCOT.width).toBeLessThanOrEqual(12);
    expect(MASCOT.height).toBeLessThanOrEqual(5);
  });
  it("uses only colours the terminal has", () => {
    const codes = (depth: Depth, mood: Mood) =>
      [
        ...mascot(themes[depth], { mood, ms: 0 })
          .join("")
          .matchAll(/\x1b\[([\d;]*)m/g),
      ].map((m) => m[1]!);
    expect(codes("256", "rest").join()).toContain("38;5;81");
    expect(codes("16", "rest").join()).toContain("96");
    for (const mood of MOODS) {
      expect(codes("256", mood).filter((c) => c.includes("8;2;"))).toEqual([]);
      expect(codes("16", mood).filter((c) => c.includes("8;"))).toEqual([]);
      // Bold and dim are no colours.
      expect(codes("none", mood).filter((c) => !/^2?[12]$/.test(c))).toEqual([]);
    }
  });
  it.each(MOODS)("%s: every picture is four lines of ten columns, in two colours a cell, with the marks beside the body", (mood) => {
    const wrong: unknown[] = [];
    for (const ms of moments(mood)) {
      const pose = poseAt(mood, ms);
      const px = pixelsOf(pose);
      for (let r = 0; r < MASCOT.height; r++) for (let c = 0; c < MASCOT.width; c++) if (new Set(cellAt(px, r, c)).size > 2) wrong.push([ms, r, c]);
      for (const [r, c, text] of pose.marks) expect([ms, text, width(text), ...cellAt(px, r, c)]).toEqual([ms, text, 1, ".", ".", ".", "."]);
      for (const t of Object.values(themes)) {
        const lines = mascot(t, { mood, ms });
        expect(lines.map((l) => width(l))).toEqual([10, 10, 10, 10]);
        // Blocks every terminal font has, and nothing of its colours runs on into what follows.
        for (const l of lines) {
          expect(bare(l)).toMatch(/^[ ▖-▟▀▄█▌▐!?✓✗…zZ·°●]*$/u);
          if (t.colour && l.includes("\x1b[")) expect(l.slice(l.lastIndexOf("\x1b["))).toMatch(/^\x1b\[(?:39;49|39|22)m *$/);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
  it("paints no box behind itself: a cell without body has no ground of its own", () => {
    for (const mood of MOODS)
      for (const ms of moments(mood)) {
        const px = pixelsOf(poseAt(mood, ms));
        for (const [r, line] of mascot(themes.true, { mood, ms }).entries()) {
          let [col, ground] = [0, false];
          for (const [, code, char] of line.matchAll(/\x1b\[([\d;]*)m|(.)/gu)) {
            if (code !== undefined) ground = /48;2/.test(code) || (ground && !/49/.test(code));
            else if (char) {
              if (cellAt(px, r, col).includes(".")) expect([mood, ms, r, col, ground]).toEqual([mood, ms, r, col, false]);
              col++;
            }
          }
        }
      }
  });
  it("no two moods look alike where nothing moves, with colours or without, nor do two that stay", () => {
    for (const env of [{ COLORTERM: "truecolor" }, { TERM: "xterm" }, { NO_COLOR: "1" }] as Record<string, string>[]) {
      const seen = new Map<string, Mood>();
      for (const mood of MOODS) {
        const picture = mascot(still(env), { mood, ms: 0 }).join("\n");
        expect([mood, seen.get(picture)]).toEqual([mood, undefined]);
        seen.set(picture, mood);
      }
    }
    // Greeting and getting up end where they came from: at rest, on purpose.
    const ends = MOODS.filter((m) => lengthOf(m) !== null && !["hello", "resume"].includes(m)).map((m) => mascot(themes.none, { mood: m, ms: 1e6 }).join("\n"));
    expect(new Set(ends).size).toBe(ends.length);
    for (const m of ["hello", "resume"] as const) expect(poseAt(m, 1e6)).toEqual(REST);
  });
  it("how things stand is one picture, what goes on moves, what happened plays once and stays", () => {
    for (const mood of STILL) {
      expect((CLIPS[mood] as Clip).moves).toBeUndefined();
      for (const ms of [80, 1_950, 60_000]) expect(poseAt(mood, ms)).toEqual(poseAt(mood, 0));
    }
    for (const mood of MOODS.filter((m) => !STILL.includes(m))) {
      expect([mood, new Set(moments(mood).map((ms) => JSON.stringify(poseAt(mood, ms)))).size > 2]).toEqual([mood, true]);
      const ends = lengthOf(mood);
      if (ends !== null) for (const ms of [ends + 80, ends + 1_950, 1e6]) expect([mood, poseAt(mood, ms)]).toEqual([mood, poseAt(mood, ends)]);
    }
  });
  it("how things stand is, to the pixel, the picture it was wherever nobody asks for more", () => {
    for (const mood of STILL)
      for (const ms of IDLE) {
        const act = director();
        act(mood, 0);
        expect([mood, ms, mascot(themes.none, act(mood, ms)).map(bare)]).toEqual([mood, ms, STANDS[mood]]);
      }
  });
  it.each(STILL)("%s moves where the place asks for it: from its picture on, in two colours a cell, with the marks beside the body", (mood) => {
    const wrong: unknown[] = [];
    const act = director(true, { idle: true });
    expect(poseOf(act(mood, 0))).toEqual(poseAt(mood, 0));
    for (const ms of IDLE) {
      const pose = poseOf(act(mood, ms));
      const px = pixelsOf(pose);
      for (let r = 0; r < MASCOT.height; r++) for (let c = 0; c < MASCOT.width; c++) if (new Set(cellAt(px, r, c)).size > 2) wrong.push([ms, r, c]);
      for (const [r, c, text] of pose.marks) expect([ms, text, width(text), ...cellAt(px, r, c)]).toEqual([ms, text, 1, ".", ".", ".", "."]);
      for (const l of mascot(themes.none, { mood, ms, idle: true })) expect(bare(l)).toMatch(/^[ ▖-▟▀▄█▌▐!?…zZ·]*$/u);
    }
    expect(wrong).toEqual([]);
    expect(new Set(IDLE.map((ms) => JSON.stringify(poseAt(mood, ms, true, true)))).size).toBeGreaterThan(3);
    expect([lengthOf(mood), lengthOf(mood, true)]).toEqual([0, null]);
    // Where nothing may move, asking changes nothing.
    for (const ms of [0, 2_480, 60_000]) expect(poseOf({ mood, ms, idle: true }, false)).toEqual(poseAt(mood, 0));
  });
  it("a secret is not looked at, not even in passing: it peeks at you, over its arms", () => {
    const eyes = new Set(IDLE.map((ms) => poseAt("shy", ms, true, true)).map((p) => `${p.eyes} ${p.gaze}`));
    expect([...eyes].sort()).toEqual(["hidden 0,0", "over 0,0"]);
  });
  it("changes no part faster than the screen is drawn, and leans by way of the middle, also where it goes round", () => {
    for (const mood of MOODS) {
      const { moves, idle, lasts = 0, loop } = CLIPS[mood] as Clip;
      for (const [part, track] of [moves, idle].flatMap((m) => Object.entries(m ?? {}))) {
        const every = (track as { every?: number }).every ?? (loop && lasts);
        const at = Object.keys(track)
          .filter((k) => k !== "every")
          .map(Number);
        const gaps = [...at.slice(1), ...(every ? [every] : [])].map((ms, i) => ms - at[i]!);
        expect([mood, part, at[0], gaps.filter((ms) => ms < 80 || ms % 80 > 0)]).toEqual([mood, part, 0, []]);
      }
      for (const asked of [false, true]) {
        const leans = IDLE.map((ms) => poseAt(mood, ms, true, asked).lean);
        expect([mood, leans.findIndex((lean, i) => i > 0 && Math.abs(lean - leans[i - 1]!) > 1)]).toEqual([mood, -1]);
      }
    }
  });
  it("a hop has a crouch before it that is seen, whatever came before", () => {
    for (const mood of ["connect", "send", "hello", "resume", "happy"] as const)
      for (const from of ["rest", "confirm", "sleep", "wait"] as const) {
        const bodies = Array.from({ length: 6 }, (_, i) => poseOf({ mood, ms: i * 80, from: { mood: from, ms: 800 } }).body);
        expect([mood, from, bodies.slice(0, bodies.indexOf("air")).includes("low")]).toEqual([mood, from, true]);
      }
  });
  it("stands still where nothing may move, whatever it did before", () => {
    const t = still({ COLORTERM: "truecolor" });
    for (const mood of MOODS)
      for (const ms of [0, 80, 140, 777, 1_900, 1e6]) expect(mascot(t, { mood, ms, from: { mood: "happy", ms: 900 } })).toEqual(mascot(t, { mood, ms: 0 }));
  });
  it("is the same picture for the same moment, and blinks unevenly while something goes on", () => {
    for (const mood of MOODS) for (const ms of moments(mood)) expect(poseAt(mood, ms)).toEqual(poseAt(mood, ms));
    const shut = Array.from({ length: 21_000 / 20 }, (_, i) => i * 20).filter((ms) => poseAt("confirm", ms).eyes === "shut");
    const blinks = shut.filter((ms, i) => ms - (shut[i - 1] ?? -100) > 20);
    const gaps = blinks.slice(1).map((ms, i) => ms - blinks[i]!);
    expect(blinks.length).toBeGreaterThanOrEqual(5);
    expect(new Set(gaps).size).toBe(gaps.length);
  });
  it("every way from one mood to another keeps the size and the two colours", () => {
    const wrong: unknown[] = [];
    for (const a of MOODS)
      for (const b of MOODS)
        for (const was of [0, 640, 1_600])
          for (const ms of [0, 80, 160]) {
            const px = pixelsOf(poseOf({ mood: b, ms, from: { mood: a, ms: was } }));
            for (let r = 0; r < MASCOT.height; r++)
              for (let c = 0; c < MASCOT.width; c++) if (new Set(cellAt(px, r, c)).size > 2) wrong.push([a, b, was, ms, r, c]);
          }
    expect(wrong).toEqual([]);
    // An arm that was high comes down by way of what lies between, behind closed eyes.
    const half = between(poseAt("happy", 1_900), REST);
    expect([half.left, half.right, half.eyes]).toEqual(["half", "half", "shut"]);
  });
  it("makes room for words, and leaves where there is none", () => {
    const art = mascot(themes.true, { mood: "rest", ms: 0 });
    expect(beside(art, ["Diversify"], 60).map(bare)[0]).toBe(` ${RESTS[0]}  Diversify`);
    expect(roomBeside(30)).toBeNull();
    expect(beside(art, ["Diversify"], 30)).toEqual(["Diversify"]);
    for (const l of beside(art, ["x".repeat(99)], 50)) expect(width(l)).toBeLessThanOrEqual(50);
  });
});

describe("since when it does what", () => {
  it("a mood that goes on does not start over", () => {
    const act = director();
    expect(act("sign", 1_000)).toMatchObject({ mood: "sign", ms: 0 });
    expect(act("sign", 1_700)).toMatchObject({ mood: "sign", ms: 700 });
  });
  it("steps of 50 ms do not make it twitch: a gesture is finished, then it does what goes on by then", () => {
    const act = director();
    act("look", 0);
    expect(act("check", 50).mood).toBe("look");
    expect(act("sign", 100).mood).toBe("look");
    expect(act("send", 480)).toEqual({ mood: "send", ms: 0, from: { mood: "look", ms: 480 } });
  });
  it("an end, and how things stand, are shown at once", () => {
    for (const mood of MOODS.filter((m) => lengthOf(m) !== null)) {
      const act = director();
      act("send", 0);
      expect(act(mood, 50)).toMatchObject({ mood, ms: 0 });
    }
  });
  it("a clock that is set back holds nothing up", () => {
    const act = director();
    act("look", 3_600_000);
    act("check", 3_600_600);
    expect(act("check", 1_000)).toEqual({ mood: "check", ms: 0, from: undefined });
    expect(act("sign", 1_480).mood).toBe("sign");
  });
  it("changes only when things do where nothing may move", () => {
    const act = director(false);
    act("wait", 0);
    expect(act("look", 60_000).mood).toBe("look");
    expect(act("check", 60_050).mood).toBe("check");
  });
  it("what had to wait gets up before it goes on", () => {
    const act = director();
    act("wait", 0);
    expect(act("look", 60_000).mood).toBe("resume");
    expect(act("look", 60_400).mood).toBe("resume");
    expect(act("look", 60_000 + lengthOf("resume")!).mood).toBe("look");
    const over = director();
    over("wait", 0);
    expect(over("sad", 60_000).mood).toBe("sad");
  });
});

describe("where it is", () => {
  const who = { kind: "owner", scope: "admin", permissions: {}, vaultUnlocked: true, tradingMode: "paper", killSwitch: false } as never as NonNullable<
    Parameters<typeof moodOfState>[0]["who"]
  >;
  const state = { url: "http://127.0.0.1:8787", who, problem: null };
  const sum = {
    walletsUsd: 123_459.67,
    investedUsd: 1_234_558.25,
    valueUsd: 1_234_558.25,
    pnlUsd: -1.75,
    paper: true,
    strategiesOn: 12,
    strategies: 12,
    waiting: ["a", "b"],
  };
  it("beside the name on the first screen, which takes five rows of a laptop's 24", () => {
    const lines = header(themes.true, state, sum, 80).map(bare);
    const art = mascot(themes.true, { mood: "rest", ms: 0 }).map(bare);
    expect(lines).toHaveLength(5);
    for (const [i, row] of art.entries()) expect(lines[i + 1]!.slice(1, 11)).toBe(row);
    expect(lines[2]).toMatch(/ {2}Diversify v\d/);
    expect(lines[4]).toContain("› a · 1 more: /status");
  });
  it("leaves out what does not fit, and never cuts a sum", () => {
    expect(bare(header(themes.true, state, sum, 80)[3]!)).toMatch(/\$123,459\.67 in wallets · \$1,234,558\.25 bought -\$1\.75 test$/);
    expect(bare(header(themes.true, state, sum, 50)[3]!)).toMatch(/\$123,459\.67 in wallets$/);
    const unknown = { ...sum, walletsUsd: null, pnlUsd: -1_234.75 };
    expect(bare(header(themes.true, state, unknown, 39)[3]!)).toMatch(/\$1,234,558\.25 bought test$/);
    for (let columns = 20; columns < 130; columns++)
      for (const s of [sum, unknown]) expect(header(themes.true, state, s, columns).map(bare)[3] ?? "").not.toContain("…");
    for (let columns = 20; columns < 130; columns++) for (const l of header(themes.true, state, sum, columns)) expect(width(l)).toBeLessThanOrEqual(columns);
  });
  it("wears the face of how things stand, and none of these moves", () => {
    const faces = {
      rest: state,
      sleep: { ...state, who: { ...who, vaultUnlocked: false } },
      alarm: { ...state, who: { ...who, killSwitch: true } },
      guest: { ...state, who: null, problem: "Not signed in" },
      away: { ...state, who: null, problem: "no answer" },
    };
    for (const [mood, s] of Object.entries(faces)) {
      expect(moodOfState(s)).toBe(mood);
      expect(STILL).toContain(mood);
    }
  });
  it("follows the step of the buy, and stands while it only waits", () => {
    const leg = (status: string, executionId = "x") => ({ status, executionId });
    const scene = (over: object) => ({ going: [], away: false, since: () => 0, ...over }) as never as Parameters<typeof moodOf>[0];
    const at = (status: string) => moodOf(scene({ going: [{ state: "going", legs: [leg("confirmed", "a"), leg(status)] }] }));
    expect(["pending", "quoted", "simulated", "signed", "submitted"].map(at)).toEqual(["look", "check", "sign", "send", "confirm"]);
    expect(moodOf(scene({ going: [{ state: "waiting", legs: [leg("pending")] }] }))).toBe("wait");
    expect([moodOf(scene({})), moodOf(scene({ away: true }))]).toEqual(["rest", "away"]);
  });
  it("dances for a whole basket, nods at one thing, and does neither when a part of it failed", () => {
    const ended = (state_: string, total?: number) =>
      moodOf({ going: [], away: false, since: () => 0, over: { state: state_, total } } as never as Parameters<typeof moodOf>[0]);
    expect(["done", "partial", "failed", "stopped"].map((s) => ended(s, 2))).toEqual(["happy", "partial", "sad", "sad"]);
    expect([ended("done", 1), ended("done")]).toEqual(["glad", "glad"]);
    for (const mood of ["partial", "sad", "wait", "alarm", "away"] as const)
      for (const ms of moments(mood)) {
        const { eyes, cheeks, body } = poseAt(mood, ms);
        expect([mood, eyes === "happy", cheeks, body === "air"]).toEqual([mood, false, false, false]);
      }
  });
});
