import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Key } from "../src/cli/ui/screen.ts";
import { openTty } from "../src/cli/ui/tty.ts";

/** A terminal instead of the process's own. */
const real = { stdin: Object.getOwnPropertyDescriptor(process, "stdin")!, stdout: Object.getOwnPropertyDescriptor(process, "stdout")! };
let stdin: PassThrough & { isTTY?: boolean; setRawMode?: (on: boolean) => void };
let stdout: PassThrough & { isTTY?: boolean; columns?: number; rows?: number };
let raw: boolean[];
let written: string;
beforeEach(() => {
  raw = [];
  written = "";
  stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: (on: boolean) => void raw.push(on) });
  stdout = Object.assign(new PassThrough(), { isTTY: true, columns: 70, rows: 20 });
  stdout.on("data", (x) => (written += String(x)));
  Object.defineProperty(process, "stdin", { configurable: true, value: stdin });
  Object.defineProperty(process, "stdout", { configurable: true, value: stdout });
});
afterEach(() => {
  Object.defineProperty(process, "stdin", real.stdin);
  Object.defineProperty(process, "stdout", real.stdout);
});
const pause = (ms = 5) => new Promise((r) => setTimeout(r, ms));

describe("the real terminal", () => {
  it("is not there without a cursor to move", () => {
    expect(openTty({ TERM: "dumb" })).toBeNull();
    stdin.isTTY = false;
    expect(openTty({})).toBeNull();
    expect(raw).toEqual([]);
  });
  it("gives keys by name, a paste in one piece, and Shift+Enter as a new line", async () => {
    const { tty, close } = openTty({})!;
    const keys: Key[] = [];
    const off = tty.onKey((k) => keys.push(k));
    stdin.write("a");
    stdin.write("\x1b[A");
    stdin.write("\x1b[200~rm -rf\nx\x1b[201~");
    stdin.write("\x1b[13;2u");
    stdin.write("\x03");
    await pause();
    expect(keys.map((k) => [k.name, k.text, k.ctrl]).slice(0, 3)).toEqual([
      ["a", "a", false],
      ["up", "", false],
      // No Enter came out of the line break in it.
      ["paste", "rm -rf\nx", false],
    ]);
    expect(keys.some((k) => k.name === "return")).toBe(false);
    expect(keys.at(-1)).toMatchObject({ name: "c", ctrl: true });
    const before = keys.length;
    off();
    stdin.write("b");
    await pause();
    expect(keys).toHaveLength(before);
    close();
  });
  it("the wheel is a key of its own, clicks are nothing, and what is typed around them stays whole", async () => {
    const { tty, close } = openTty({})!;
    const keys: Key[] = [];
    tty.onKey((k) => keys.push(k));
    stdin.write("é\x1b[<64;10;5M\x1b[<0;1;1M\x1b[<0;1;1mb\x1b[<65;1");
    stdin.write(";2Mc");
    await pause();
    expect(keys.map((k) => k.name ?? k.text)).toEqual(["é", "wheelup", "b", "wheeldown", "c"]);
    close();
  });
  it("Escape alone is the key, after a moment", async () => {
    const { tty, close } = openTty({})!;
    const keys: Key[] = [];
    tty.onKey((k) => keys.push(k));
    stdin.write("\x1b");
    await pause(120);
    expect(keys.map((k) => k.name)).toEqual(["escape"]);
    close();
  });
  it("leaves the terminal as it was, and a secret on the other screen goes with it", () => {
    const { tty, close } = openTty({})!;
    expect(raw).toEqual([true]);
    tty.write("\x1b[?1049hthe phrase");
    close();
    expect(raw).toEqual([true, false]);
    expect(written).toMatch(/\x1b\[\?1000l.*\x1b\[2J\x1b\[\?1049l\x1b\[\?2004l\x1b\[\?25h$/);
    written = "";
    const again = openTty({})!;
    again.tty.write("\x1b[?1049hthe phrase\x1b[?1049l");
    written = "";
    again.close();
    expect(written).toBe("\x1b[?2004l\x1b[?25h");
  });
  it("knows its size, says when it changes, and copies through the terminal itself", () => {
    const { tty, close } = openTty({})!;
    expect(tty.size()).toEqual({ columns: 70, rows: 20 });
    stdout.columns = 0;
    expect(tty.size()).toEqual({ columns: 80, rows: 20 });
    let times = 0;
    const off = tty.onResize(() => times++);
    stdout.emit("resize");
    off();
    stdout.emit("resize");
    expect(times).toBe(1);
    written = "";
    tty.copy!("Вес");
    expect(written).toBe(`\x1b]52;c;${Buffer.from("Вес").toString("base64")}\x07`);
    close();
  });
});
