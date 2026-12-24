import { describe, expect, it } from "vitest";
import { beside, type Clip, frameAt, lengthOf, MASCOT, mascot, MOODS, moodClock, pixelsOf, rowsOf } from "../src/cli/ui/mascot.ts";
import { CLIPS } from "../src/cli/ui/mascot-clips.ts";
import { moodOf } from "../src/cli/ui/live-view.ts";
import { theme, width } from "../src/cli/ui/text.ts";
import { header, moodOfState } from "../src/cli/ui/views.ts";

/** The brand's drawing at its full size, as it was given: 16×7 cells. The terminal shows it at half of that. */
const ORIGINAL = ["      ▄██▄      ", "    ▄██████▄    ", "   ██████████   ", "  ███  ██  ███  ", "  ▀██████████▀  ", "  ██▀ █  █ ▀██  ", " ██  █▀  ▀█  ██ "];
const SMALL = ["   ▄▄   ", " ▗████▖ ", " █▙▟▙▟█ ", "▗▛▗▌▐▖▜▖"];
const bare = (s: string) => s.replace(/\x1b\[[\d;]*m/g, "");
const exact = theme({ COLORTERM: "truecolor", TERM: "xterm-256color" });

describe("the mascot", () => {
  it("is the brand's drawing at half the size, in its own colour", () => {
    const px = pixelsOf({});
    // A cell of the original is a pixel here: body stays body and empty stays empty; a half cell may be either.
    for (const [r, row] of ORIGINAL.entries())
      for (const [c, cell] of [...row].entries()) if (cell === "█" || cell === " ") expect([r, c, px[r]![c]]).toEqual([r, c, cell === "█" ? "#" : "."]);
    expect(rowsOf({})).toEqual(SMALL);
    expect(mascot(exact, "rest").map(bare)).toEqual(SMALL);
    expect(mascot(exact, "rest").every((l) => l.startsWith("\x1b[38;2;104;201;245m"))).toBe(true);
    expect(MASCOT.color).toBe("#68C9F5");
  });
  it("shows a colour the terminal has: 256, 16 or none", () => {
    expect(mascot(theme({ TERM: "xterm-256color" }), "rest")[0]).toContain("38;5;81m");
    expect(mascot(theme({ TERM: "xterm" }), "rest")[0]).toContain("\x1b[96m");
    expect(mascot(theme({ NO_COLOR: "1", COLORTERM: "truecolor" }), "rest")).toEqual(SMALL);
  });
  it.each(MOODS)("%s: only eyes, tentacles and arms move, and it keeps its size", (mood) => {
    for (const f of (CLIPS[mood] as Clip).frames) {
      const px = pixelsOf(f);
      expect(px.map((r) => r.length)).toEqual(Array(7).fill(16));
      expect(px.slice(0, 2)).toEqual(MASCOT.head.slice(0, 2));
      for (const r of [2, 3, 4]) {
        const face = (row: string) => row.slice(1, 5) + row.slice(7, 9) + row.slice(11, 15);
        expect(face(px[r]!)).toBe(face(MASCOT.head[r]!));
      }
      expect(f.ms).toBeGreaterThanOrEqual(50);
      const rows = rowsOf(f);
      expect(rows.map((r) => width(r))).toEqual([8, 8, 8, 8]);
      // A mark stands beside the body, never on it.
      for (const [row, col, text] of f.marks ?? []) expect([rows[row]![col], width(text)]).toEqual([" ", 1]);
    }
    for (let ms = 0; ms < 4_000; ms += 90) for (const l of mascot(exact, mood, ms)) expect(width(l)).toBe(8);
  });
  it("goes round, or ends and stays so; stands still where nothing may move", () => {
    const round = CLIPS.connect.frames.reduce((n, f) => n + f.ms, 0);
    expect(frameAt("connect", 0)).toBe(frameAt("connect", round));
    expect(lengthOf("connect")).toBeNull();
    expect(frameAt("happy", 1e9)).toBe(CLIPS.happy.frames.at(-1));
    const still = theme({ DIVERSIFY_REDUCED_MOTION: "1" });
    for (const mood of MOODS) for (const ms of [140, 777, 1_900]) expect(mascot(still, mood, ms)).toEqual(mascot(still, mood, 0));
  });
  it("a mood that goes on does not start over", () => {
    const since = moodClock();
    const at = since("sign");
    expect(since("sign")).toBe(at);
  });
  it("makes room for words, and leaves where there is none", () => {
    const art = mascot(exact, "rest");
    expect(beside(art, ["Diversify"], 60).map(bare)[0]).toBe(`  ${SMALL[0]}  Diversify`);
    expect(beside(art, ["Diversify"], 30)).toEqual(["Diversify"]);
    for (const l of beside(art, ["x".repeat(99)], 50)) expect(width(l)).toBeLessThanOrEqual(50);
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
    const lines = header(exact, state, sum, 80).map(bare);
    expect(lines).toHaveLength(5);
    for (const [i, row] of SMALL.entries()) expect(lines[i + 1]!.slice(2, 10)).toBe(row);
    expect(lines[2]).toMatch(/ {2}Diversify v\d/);
    expect(lines[4]).toContain("› a · 1 more: /status");
  });
  it("leaves out what does not fit, and never cuts a sum", () => {
    expect(bare(header(exact, state, sum, 80)[3]!)).toMatch(/\$123,459\.67 in wallets · \$1,234,558\.25 bought -\$1\.75 test$/);
    expect(bare(header(exact, state, sum, 50)[3]!)).toMatch(/\$123,459\.67 in wallets$/);
    const unknown = { ...sum, walletsUsd: null, pnlUsd: -1_234.75 };
    expect(bare(header(exact, state, unknown, 39)[3]!)).toMatch(/\$1,234,558\.25 bought test$/);
    for (let columns = 20; columns < 130; columns++)
      for (const s of [sum, unknown]) expect(header(exact, state, s, columns).map(bare)[3] ?? "").not.toContain("…");
    for (let columns = 20; columns < 130; columns++) for (const l of header(exact, state, sum, columns)) expect(width(l)).toBeLessThanOrEqual(columns);
  });
  it("wears the face of how things stand, and none of these moves", () => {
    const faces = {
      rest: state,
      sleep: { ...state, who: { ...who, vaultUnlocked: false } },
      alarm: { ...state, who: { ...who, killSwitch: true } },
      guest: { ...state, who: null, problem: "Not signed in" },
      away: { ...state, who: null, problem: "no answer" },
    };
    for (const [mood, s] of Object.entries(faces)) expect(moodOfState(s)).toBe(mood);
    for (const still of ["rest", "sleep", "alarm", "guest", "away", "wait"] as const) expect(CLIPS[still].frames).toHaveLength(1);
  });
  it("follows the step of the buy, and stands while it only waits", () => {
    const leg = (status: string, executionId = "x") => ({ status, executionId });
    const scene = (over: object) => ({ going: [], away: false, since: () => 0, ...over }) as never as Parameters<typeof moodOf>[0];
    const at = (status: string) => moodOf(scene({ going: [{ state: "going", legs: [leg("confirmed", "a"), leg(status)] }] }));
    expect(["pending", "quoted", "simulated", "signed", "submitted"].map(at)).toEqual(["look", "check", "sign", "send", "confirm"]);
    expect(moodOf(scene({ going: [{ state: "waiting", legs: [leg("pending")] }] }))).toBe("wait");
    expect([moodOf(scene({})), moodOf(scene({ away: true }))]).toEqual(["rest", "away"]);
    expect(["done", "partial", "failed", "stopped"].map((state_) => moodOf(scene({ over: { state: state_ } })))).toEqual(["happy", "partial", "sad", "sad"]);
  });
});
