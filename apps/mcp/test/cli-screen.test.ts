import { describe, expect, it } from "vitest";
import { Screen } from "../src/cli/ui/screen.ts";
import { terminal } from "./terminal.ts";

const prompt = { lines: ["────", "> ", "────"], cursor: { row: 1, col: 2 } };
const said = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `line ${from + i}`);
function full(columns = 40, rows = 10) {
  const term = terminal(columns, rows);
  term.tty.write("$ diversify\r\n");
  const screen = new Screen(term.tty, { more: (n) => `${n} more` });
  return { term, screen, rows: () => term.window().split("\n") };
}

describe("the full screen", () => {
  it("takes the whole window: what was said from the top, the prompt at the bottom", () => {
    const { term, screen, rows } = full();
    screen.draw(prompt, ["hello"]);
    expect(rows()).toEqual(["hello", "", "", "", "", "", "", "────", ">", "────"]);
    expect(term.cursor()).toEqual({ row: 8, col: 2 });
  });
  it("gives the shell back as it was, with the last words under it", () => {
    const { term, screen } = full();
    screen.draw(prompt, ["hello"]);
    expect(term.behind()).toContain("$ diversify");
    screen.close(["bye"]);
    expect(term.text()).toBe("$ diversify\nbye\n");
    expect(term.raw()).toMatch(/\?1000l/);
  });
  it("scrolls back, stays there while more is said, and says how much is below", () => {
    const { screen, rows } = full();
    screen.draw(prompt, said(20));
    expect(rows().slice(0, 7)).toEqual(said(7, 14));
    screen.scroll(5);
    screen.draw(prompt);
    expect(rows().slice(0, 7)).toEqual([...said(6, 9), "6 more"]);
    screen.draw(prompt, ["news"]);
    expect(rows().slice(0, 7)).toEqual([...said(6, 9), "7 more"]);
    screen.scroll(999);
    screen.draw(prompt);
    expect(rows()[0]).toBe("line 1");
    screen.scroll(-999);
    screen.draw(prompt);
    expect(rows().slice(0, 7)).toEqual([...said(6, 15), "news"]);
  });
  it("follows the window's size, down to one with room for the question only", async () => {
    const { term, screen, rows } = full();
    screen.draw(prompt, said(20));
    await term.resize(30, 6);
    screen.draw(prompt);
    expect(rows()).toEqual(["line 18", "line 19", "line 20", "────", ">", "────"]);
    screen.draw({ lines: Array.from({ length: 9 }, (_, i) => `q${i}`) });
    expect(rows()).toEqual(["q3", "q4", "q5", "q6", "q7", "q8"]);
  });
  it("a secret has the window for itself and is nowhere afterwards", () => {
    const { term, screen } = full();
    screen.draw(prompt, ["hello"]);
    screen.other(true);
    screen.draw({ lines: ["the phrase"] });
    expect(term.window().trim()).toBe("the phrase");
    screen.other(false);
    screen.draw(prompt);
    expect(term.text()).not.toContain("phrase");
    expect(term.text()).toContain("hello");
  });
  it("writes only the rows that changed", () => {
    const { term, screen } = full();
    screen.draw(prompt, ["hello"]);
    const before = term.raw().length;
    screen.draw({ ...prompt, lines: ["────", "> a", "────"], cursor: { row: 1, col: 3 } });
    const wrote = term.raw().slice(before);
    expect(wrote).toContain("> a");
    expect(wrote).not.toContain("hello");
  });
});
