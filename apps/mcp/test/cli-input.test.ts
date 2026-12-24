import { describe, expect, it } from "vitest";
import { friendlyOf, fieldsOf, parseArgs } from "../src/cli/args.ts";
import { bareOf, resolveNames } from "../src/cli/resolve.ts";
import { allCommands } from "../src/cli/run.ts";
import { SHORT } from "../src/cli/short.ts";
import type { DiversifyClient } from "../src/client.ts";
import { complete, completionScript, SHELLS } from "../src/cli/completion.ts";
import { entriesFor, hintAt } from "../src/cli/ui/catalogue.ts";
import { dial, equally, levels, weights } from "../src/cli/ui/dials.ts";
import { prompt, type PromptHost } from "../src/cli/ui/prompt.ts";
import { levelsOf, scaleOf } from "../src/cli/ui/scales.ts";
import type { Key } from "../src/cli/ui/screen.ts";
import type { Choice } from "../src/cli/ui/sources.ts";
import { theme, width } from "../src/cli/ui/text.ts";
import { choice, question, type Widget } from "../src/cli/ui/widgets.ts";

const commands = allCommands();
const command = (name: string) => commands.find((c) => c.name === name)!;
const sources = { readFile: () => "", readStdin: async () => "" };
const read = async (name: string, ...words: string[]) =>
  (await parseArgs(words, command(name).inputSchema, sources, { secrets: command(name).owner?.secrets ?? [], bare: bareOf(command(name)) })).args;
const [A, B, C] = ["a", "b", "c"].map((x) => `${x.repeat(8)}-0000-4000-8000-000000000000`) as [string, string, string];
const strategies = [
  { id: A, name: "Weekly mix", enabled: true, walletId: "w" },
  { id: B, name: "Tech", enabled: false, walletId: "w" },
  { id: C, name: "tech", enabled: true, walletId: "w" },
];
let asked = 0;
const api = () => ({ get: async (_: string, schema: { parse: (v: unknown) => unknown }) => (asked++, schema.parse(strategies)) }) as unknown as DiversifyClient;

describe("a person's words for a command", () => {
  it("short names lead to a command, and take no other command's name", () => {
    for (const [word, tool] of SHORT) {
      expect([word, command(tool)?.name]).toEqual([word, tool]);
      expect(commands.some((c) => c.name.replaceAll("_", "-") === word)).toBe(false);
    }
    expect(new Set(SHORT.map(([w]) => w)).size).toBe(SHORT.length);
  });
  it("a bare word is the name of what the command is about, or a listed word of one that only reads", async () => {
    expect(await read("run_strategy_now", "Weekly", "mix")).toEqual({ strategyId: "Weekly mix" });
    expect(await read("get_portfolio_history", "90d", "Weekly mix")).toEqual({ period: "90d", strategyId: "Weekly mix" });
    await expect(read("run_strategy_now", "Tech", "--strategy-id", A)).rejects.toThrow("given already");
  });
  it("a bare word is taken by nothing that keeps a secret, sends to an address or is typed freely", async () => {
    for (const [name, ...words] of [
      ["unlock_vault", "hunter2"],
      ["search_tokens", "sk-key"],
      ["emergency_stop", "now"],
      ["create_api_key", "full"],
    ] as const) {
      const error = await read(name, ...words).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(words[0]);
    }
    for (const c of commands) {
      const { main } = bareOf(c);
      if (main) expect(main.name).toMatch(/Id$|^id$/);
      expect(c.owner?.secrets ?? []).not.toContain(main?.name);
    }
  });
  it("percent is said as percent, and every friendly option belongs to one field", async () => {
    expect(await read("trade", "--slippage", "1.5")).toEqual({ slippageBps: 150 });
    expect(await read("trade", "--slippage", "0.29%")).toEqual({ slippageBps: 29 });
    await expect(read("trade", "--slippage", "lots")).rejects.toThrow("percent");
    expect(await read("trade", "--slippage-bps", "150")).toEqual({ slippageBps: 150 });
    for (const c of commands) {
      const fields = fieldsOf(c.inputSchema);
      const all = fields.flatMap((f) => [f.option, friendlyOf(f, fields)?.option ?? []].flat());
      expect(new Set(all).size, c.name).toBe(all.length);
    }
  });
});

describe("names for ids", () => {
  const resolve = async (typed: string) => {
    const args: Record<string, unknown> = { strategyId: typed };
    return { found: await resolveNames(command("run_strategy_now"), args, api), args };
  };
  it("a whole name counts in any case; an id is not looked up", async () => {
    expect(await resolve("weekly  MIX")).toEqual({ found: { strategyId: "Weekly mix" }, args: { strategyId: A } });
    asked = 0;
    expect((await resolve(B)).args).toEqual({ strategyId: B });
    expect(asked).toBe(0);
  });
  it("part of a name is not enough for money, and what was typed is not repeated", async () => {
    const error = (await resolve("Weekly").catch((e) => e)) as Error;
    expect(error.message).toBe("--strategy-id: nothing here has that name or id. Did you mean Weekly mix?");
    expect(String((await resolve("sk-canary").catch((e) => e)) as Error)).not.toContain("canary");
  });
  it("a name two things share is refused with their ids", async () => {
    const error = (await resolve("tech").catch((e) => e)) as { message: string; info: { nextAction: string } };
    expect(error.message).toContain("2 have that name");
    expect(error.info.nextAction).toContain(B);
    expect(error.info.nextAction).toContain(C);
  });
});

const t = theme({ NO_COLOR: "1" });
/** Keys as a person gives them: "<right>", or the letters themselves. */
function press<T>(w: Widget<T>, ...keys: string[]): T | undefined {
  for (const k of keys.flatMap((x) => (x.startsWith("<") ? [x] : [...x]))) {
    const [name, ...mods] = k.startsWith("<") ? k.slice(1, -1).split("+").reverse() : [k];
    const key: Key = { name: name!, text: k.startsWith("<") ? "" : k, ctrl: mods.includes("ctrl"), meta: mods.includes("meta"), shift: mods.includes("shift") };
    const end = w.key(key);
    if (end) return end.done;
  }
  return undefined;
}
const seen = (w: Widget<unknown>, columns = 80, rows = 30): string =>
  w
    .view(columns, rows)
    .lines.join("\n")
    .replace(/\x1b\[[\d;]*m/g, "");

describe("the line that helps", () => {
  const names: Choice[] = [
    { value: A, label: "Weekly mix", note: "on" },
    { value: B, label: "Tech", note: "off" },
    { value: C, label: "tech", note: "on" },
  ];
  const line = (over: Partial<PromptHost> = {}) =>
    prompt({
      theme: t,
      entries: () => entriesFor(commands, null),
      history: ["/buys --limit 5", "/run Weekly mix"],
      names: () => names,
      suggest: "/portfolio",
      status: () => "TEST",
      plan: () => false,
      togglePlan: () => {},
      expand: () => {},
      redraw: () => {},
      suspend: () => {},
      ...over,
    });
  it("an empty line offers a command that Tab and → take and Enter does not run", () => {
    for (const key of ["<tab>", "<right>"]) {
      const w = line();
      expect(seen(w)).toContain("❯ /portfolio");
      expect(press(w, "<return>")).toBeUndefined();
      expect(press(w, key, "<return>")).toBe("/portfolio");
    }
  });
  it("the rest of a name is shown while it is typed; → takes it, and Enter runs it only when it is whole", () => {
    const w = line();
    press(w, "/run we");
    expect(seen(w)).toContain("❯ /run weekly mix");
    expect(press(w, "<right>")).toBeUndefined();
    expect(press(w, "<return>")).toBe("/run weekly mix");
    // Not whole: the first Enter finishes the name, so the second one is a decision.
    const half = line();
    expect(press(half, "/run we", "<return>")).toBeUndefined();
    expect(press(half, "<return>")).toBe("/run Weekly mix ");
  });
  it("a word at a time, and what ran before", () => {
    const w = line();
    press(w, "/buys --limit");
    expect(press(w, "<meta+right>", "<return>")).toBe("/buys --limit 5");
  });
  it("a name two things share is put as its id", () => {
    const w = line();
    expect(press(w, "/run tech", "<down>", "<tab>", "<return>")).toBe(`/run ${C} `);
  });
  it("a typed number stays as typed: 3 is not the beginning of 30", () => {
    expect(press(line({ history: [] }), "/buys --limit 3", "<return>")).toBe("/buys --limit 3");
    expect(press(line({ history: [] }), "/swap --slippage 2", "<return>")).toBe("/swap --slippage 2");
  });
  it("what is offered is said as a person says it", () => {
    const options = hintAt("/swap Main --", 13, entriesFor(commands, null))!;
    expect(options.kind).toBe("option");
    expect(options.options!.map((f) => f.name)).not.toContain("walletId");
    const w = line();
    press(w, "/swap Main --sl");
    expect(seen(w)).toContain("--slippage");
    expect(seen(w)).not.toContain("bps");
  });
});

describe("arrows instead of typing", () => {
  it("levels go by ← and → and stop at the ends", () => {
    const stops = ["read", "control", "admin", "full"].map((v) => ({ label: v, value: v }));
    expect(press(levels(t, { title: "Scope", stops }), "<right>", "<right>", "<return>")).toEqual({ v: "admin" });
    expect(press(levels(t, { title: "Scope", stops }), "<left>", "<return>")).toEqual({ v: "read" });
    expect(press(levels(t, { title: "Scope", stops }), "<escape>")).toBeNull();
    expect(seen(levels(t, { title: "Scope", stops }), 30)).toContain("◂ read ▸");
  });
  it("a level the engine adds later is not hidden: the plain list is shown then", () => {
    expect(levelsOf("scope", ["read", "control", "admin", "full"])).not.toBeNull();
    expect(levelsOf("scope", ["read", "control", "admin", "full", "root"])).toBeNull();
  });
  it("every scale and level is of a field some command has, and its stops are numbers the schema takes", () => {
    for (const c of commands)
      for (const f of fieldsOf(c.inputSchema)) {
        const scale = f.types.has("number") ? scaleOf(f.name) : null;
        if (!scale) continue;
        const stored = (n: number) => (/Bps$/.test(f.name) ? Math.round(n * 100) : n);
        expect(
          scale.stops.some((n) => c.inputSchema[f.name]!.safeParse(stored(n)).success),
          `${c.name} ${f.name}`,
        ).toBe(true);
      }
  });
  const slip = (now?: number) =>
    dial(t, { title: "Slippage", scale: scaleOf("slippageBps")!, now, check: (n) => (n > 0 && n <= 10 ? null : "From 0.01% to 10%.") });
  it("a number goes from stop to stop, starts at what is set, and can be typed", () => {
    expect(press(slip(), "<return>")).toBe(1);
    expect(press(slip(0.37), "<return>")).toBe(0.37);
    expect(press(slip(0.37), "<right>", "<return>")).toBe(0.5);
    expect(press(slip(), "2.2%", "<return>")).toBe(2.2);
    const w = slip();
    expect(press(w, "50", "<return>")).toBeUndefined();
    expect(seen(w)).toContain("From 0.01% to 10%.");
    // Esc first leaves the typing, then the question.
    expect(press(w, "<escape>", "<return>")).toBe(1);
    expect(press(slip(), "3", "<escape>", "<escape>")).toBeNull();
  });
  it("parts of a sum are put on the line, and what was typed is not replaced", () => {
    const picks = [
      { label: "25%", text: "0.1" },
      { label: "50%", text: "0.2" },
    ];
    expect(press(question(t, { title: "Amount", picks }), "<right>", "<right>", "<return>")).toBe("0.2");
    expect(press(question(t, { title: "Amount", picks }), "0.7", "<left>", "1", "<return>")).toBe("0.17");
    // No amount of money is chosen for the person.
    expect(press(question(t, { title: "Amount", picks }), "<return>") || "").toBe("");
  });
});

describe("weights of a basket", () => {
  const parts = [
    { label: "BTC", note: "0xb", bps: 6000 },
    { label: "ETH", note: "0xe", bps: 4000 },
  ];
  const ask = () => weights(t, { title: "Weights", parts, most: 20 });
  it("equal parts make a whole again", () => {
    for (let n = 1; n <= 20; n++) {
      expect(equally(n).reduce((a, b) => a + b, 0)).toBe(10_000);
      expect(Math.max(...equally(n)) - Math.min(...equally(n))).toBeLessThanOrEqual(1);
    }
  });
  it("Enter takes them only at 100%", () => {
    const w = ask();
    expect(press(w, "<right>", "<return>")).toBeUndefined();
    expect(seen(w)).toContain("101%, 1% too much");
    expect(press(w, "<down>", "f", "<return>")).toEqual({ bps: [6100, 3900], gone: [], next: "done" });
  });
  it("a typed weight, equal ones, one taken out", () => {
    expect(press(ask(), "12.5", "<return>", "f", "<return>")).toEqual({ bps: [1250, 8750], gone: [], next: "done" });
    expect(press(ask(), "e", "<return>")).toEqual({ bps: [5000, 5000], gone: [], next: "done" });
    expect(press(ask(), "x", "f", "<return>")).toEqual({ bps: [10_000], gone: [0], next: "done" });
    const w = ask();
    expect(press(w, "0", "<return>")).toBeUndefined();
    expect(seen(w)).toContain("A weight is from 0.01 to 100.");
    expect(press(ask(), "a")).toEqual({ bps: [6000, 4000], gone: [], next: "add" });
  });
});

describe("windows of every size", () => {
  const long = "Weekly mix of everything that has a very long name";
  const screens: Record<string, () => Widget<unknown>> = {
    prompt: () =>
      prompt({
        theme: t,
        entries: () => entriesFor(commands, null),
        history: [],
        names: () => [{ value: A, label: long, note: "on" }],
        suggest: "/portfolio",
        status: () => "TEST",
        plan: () => true,
        togglePlan() {},
        expand() {},
        redraw() {},
        suspend() {},
      }),
    levels: () =>
      levels(t, {
        title: long,
        body: [long],
        stops: ["read", "control", "admin", "full"].map((v) => ({ label: v, value: v })),
        ends: ["may do less", "may do more"],
      }),
    dial: () => dial(t, { title: long, body: [long], scale: scaleOf("maxTradeUsd")!, check: () => null }),
    amount: () => question(t, { title: long, body: [long], picks: ["25%", "50%", "75%", "max"].map((l) => ({ label: l, text: "0.123456789012345678" })) }),
    weights: () =>
      weights(t, {
        title: long,
        most: 20,
        parts: Array.from({ length: 12 }, (_, i) => ({ label: `TOKEN${i}`, note: `ethereum 0x${"b".repeat(40)}`, bps: 800 })),
      }),
    list: () => choice(t, { title: long, body: [long], options: Array.from({ length: 9 }, (_, i) => ({ label: `${long} ${i}`, value: i, note: long })) }),
  };
  it.each(Object.keys(screens))("%s: no row is wider than the window, and the cursor is in it", (name) => {
    for (const columns of [20, 28, 40, 60, 80, 120, 200])
      for (const rows of [10, 12, 16, 24, 50])
        for (const typed of [[], name === "prompt" ? ["/"] : ["<down>"], name === "prompt" ? ["/run "] : ["<right>"]]) {
          const w = screens[name]!();
          press(w, ...typed);
          const { lines, cursor } = w.view(columns, rows);
          expect(Math.max(...lines.map(width)), `${columns}x${rows} ${typed}`).toBeLessThanOrEqual(columns);
          if (cursor) expect(cursor.col, `${columns}x${rows} ${typed}`).toBeLessThan(columns);
        }
  });
  it("what is asked fits a window of 12 rows with its title", () => {
    for (const name of ["levels", "dial", "amount", "weights", "list"]) {
      const { lines } = screens[name]!().view(40, 12);
      expect(lines.length, name).toBeLessThan(12);
      expect(lines[0], name).toContain("Weekly mix");
    }
  });
});

describe("Tab in the shell", () => {
  const io = (fetch: typeof globalThis.fetch) => ({
    env: { DIVERSIFY_URL: "http://127.0.0.1:1", DIVERSIFY_API_KEY: "dvk_canary" },
    files: { read: () => null, write: () => {} },
    fetch,
  });
  const urls: string[] = [];
  const engine = (async (url: string | URL | Request) => (urls.push(String(url)), new Response(JSON.stringify(strategies)))) as typeof fetch;
  const values = async (words: string[], fetch = engine) => (await complete(words, commands, io(fetch))).map(([v]) => v);
  it("commands: the short ones first, all of them once a letter is there", async () => {
    expect(await values([""])).toContain("run");
    expect(await values([""])).not.toContain("run-strategy-now");
    expect(await values(["run"])).toEqual(["run", "run-strategy-now"]);
    expect(await values(["help", "watch-w"])).toEqual(["watch-wallet"]);
    expect(await values(["completion", ""])).toEqual(SHELLS);
  });
  it("names, also with a quote not closed and in several words; a shared one as its id", async () => {
    expect(await values(["run", "week"])).toEqual(["Weekly mix"]);
    expect(await values(["run", '"Week'])).toEqual(["Weekly mix"]);
    expect(await values(["run", "Weekly", ""])).toEqual(["mix"]);
    expect(await values(["run", ""])).toEqual(["Weekly mix", B, C]);
    expect(await values(["run", "--strategy", "w"])).toEqual(["Weekly mix"]);
  });
  it("options, listed words and files need no engine", async () => {
    urls.length = 0;
    expect(await values(["history", "--period", "3"])).toEqual(["30d", "365d"]);
    expect(await values(["swap", "--sl"])).toEqual(["--slippage"]);
    expect(await values(["portfolio", "--out", ""])).toEqual([":files"]);
    expect(await values(["unlock", "--password", ""])).toEqual([":files"]);
    expect(urls).toEqual([]);
  });
  it("an engine that is away or slow leaves the line alone", async () => {
    const never = ((_: unknown, init?: RequestInit) =>
      new Promise((_ok, no) => init!.signal!.addEventListener("abort", () => no(init!.signal!.reason)))) as typeof fetch;
    const start = Date.now();
    expect(await values(["run", ""], never).catch(() => [])).toEqual([]);
    expect(Date.now() - start).toBeLessThan(4_000);
  });
  it("a script for each shell, and nothing for another", () => {
    for (const shell of SHELLS) expect(completionScript([shell])).toContain("__complete");
    expect(completionScript([])).toContain("source <(diversify completion bash)");
    expect(() => completionScript(["tcsh"])).toThrow("bash, zsh, fish");
  });
});
