import { describe, expect, it } from "vitest";
import { agentGuide } from "../src/cli/agent-guide.ts";
import { checkArgs, fieldsOf, parseArgs } from "../src/cli/args.ts";
import { mapHttpError } from "../src/client.ts";
import { weightLines } from "../src/cli/preview.ts";
import { pick } from "../src/cli/output.ts";
import { APPLY_SHAPE } from "../src/cli/apply.ts";
import { allCommands, runCli, wordsFor } from "../src/cli/run.ts";
import { fileWords } from "../src/cli/setup-commands.ts";
import { splitLine } from "../src/cli/words.ts";
import { table, tableView, when } from "../src/cli/ui/tables.ts";
import { theme, width } from "../src/cli/ui/text.ts";
import { watchOptions } from "../src/cli/watch.ts";
import { findTool } from "../src/cli/names.ts";
import { AGENT_RULES } from "../src/guide.ts";

const offline = async (argv: string[]) => {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    env: {},
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    outIsTerminal: false,
    inIsTerminal: false,
    canAsk: false,
    ask: async () => "",
    askSecret: async () => null,
    readFile: () => "",
    readStdin: async () => "",
    files: { read: () => null, write: () => {} },
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "test",
    wait: async () => {},
    fetch: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch,
  });
  return { code, out, err };
};

describe("the guide for agents", () => {
  const lines = agentGuide({ full: false, skill: false })
    .split("\n")
    .filter((l) => l.startsWith("diversify "));
  it.each(lines)("%s", async (line) => {
    const id = "432329fc-f2be-460b-bb37-bd612ddb3f4d";
    const [name, ...words] = splitLine(
      line
        .slice("diversify ".length)
        .replace(/WALLET_ID|BASKET_ID|STRATEGY_ID|BATCH_OR_TRANSACTION_ID/g, id)
        .replace("PLAN_HASH", "0123456789abcdef")
        .replace("PAYS_WITH_TOKEN", `0x${"b".repeat(40)}`),
    ).words.map((w) => w.text);
    if (name === "status") return expect(words).toEqual([]);
    if (name === "watch") return void watchOptions(words);
    const items = [{ token: `0x${"a".repeat(40)}`, weightBps: 10_000 }];
    const setup = { diversifySetup: 1, baskets: [{ name: "Core", chain: "ethereum", items: [{ token: items[0]!.token, weightBps: 10_000 }] }] };
    const files = { readFile: (path: string) => JSON.stringify(path === "setup.json" ? setup : items), readStdin: async () => "" };
    if (name === "apply") return checkArgs((await parseArgs(fileWords(words), APPLY_SHAPE, files)).args, APPLY_SHAPE);
    const command = findTool(allCommands(), name!);
    expect(command).toBeDefined();
    const { args } = await parseArgs(wordsFor(command!, words), command!.inputSchema, files);
    // --yes stands for it (run.ts prepareArgs).
    if ("confirm" in command!.inputSchema) args.confirm = true;
    checkArgs(args, command!.inputSchema);
  });
  it("names only commands there are", () => {
    const names = new Set([
      ...allCommands().map((c) => c.name.replaceAll("_", "-")),
      "login",
      "logout",
      "status",
      "watch",
      "apply",
      "profiles",
      "guide",
      "help",
      "commands",
      "version",
      "connect",
      "agent",
    ]);
    for (const [, name] of agentGuide({ full: false, skill: false }).matchAll(/`diversify ([a-z-]+)/g)) expect(names).toContain(name);
  });
  it("carries the same rules as the MCP server, never tells to install from npm, and is short enough to read", async () => {
    const r = await offline(["guide"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    for (const rule of AGENT_RULES) expect(r.out).toContain(rule);
    expect(r.out).not.toContain("npx");
    expect(r.out.length).toBeLessThan(12_000);
    expect((await offline(["guide", "--full"])).out).toContain("## Safety model");
    expect((await offline(["guide", "--skill"])).out).toMatch(/^---\nname: diversify\ndescription: .{20,1024}\n---\n/);
  });
});

describe("finding a command", () => {
  it("by words, short enough for an agent, with the schemas on request", async () => {
    const r = await offline(["commands", "basket", "--json"]);
    const { commands } = JSON.parse(r.out) as { commands: { name: string; required: string[] }[] };
    expect(commands.find((c) => c.name === "create-basket")?.required).toContain("--items");
    expect(commands.map((c) => c.name)).not.toContain("list-wallets");
    expect((await offline(["commands", "--json"])).out.length).toBeLessThan(60_000);
    expect(JSON.parse((await offline(["help", "create-basket", "--json"])).out)).toMatchObject({ name: "create-basket", inputSchema: { type: "object" } });
    expect((await offline(["commands", "zzz"])).code).toBe(0);
  });
});

describe("what an agent stumbled over", () => {
  it("every option says more than its own name", () => {
    for (const c of allCommands()) for (const f of fieldsOf(c.inputSchema)) expect([c.name, f.name, f.description !== f.name]).toEqual([c.name, f.name, true]);
  });
  it("an unknown option names those there are, and short help shows the JSON an option takes", async () => {
    expect((await offline(["get-tradability", "--amount-usd", "25"])).err).toContain("--sizes-usd");
    expect((await offline(["help", "create-strategy"])).out).toContain('{"mode":"per_deposit"}');
  });
  it("no recovery phrase: says who can make one", () => {
    expect(mapHttpError(409, JSON.stringify({ error: "no_seed", message: "Create or import a recovery phrase first" }), null).nextAction).toContain(
      "Only the owner",
    );
  });
  it("a change of weights is told token by token, and nothing else in an item is lost", () => {
    const was = [
      { token: "0xa", weightBps: 5000, chain: "bsc" },
      { token: "0xb", weightBps: 5000 },
    ];
    expect(
      weightLines(was, [
        { token: "0xb", weightBps: 4500 },
        { token: "0xc", weightBps: 5500 },
      ]),
    ).toEqual(["0xa on bsc: 50% -> not in it", "0xb: 50% -> 45%", "0xc: not in it -> 55%"]);
    expect(weightLines(was, [was[0], { ...was[1], alternatives: ["0xd"] }])!.join()).toContain('"alternatives":["0xd"]');
    expect(weightLines("a", was)).toBeNull();
  });
});

describe("--pick", () => {
  const value = {
    total: 2,
    items: [
      { id: "a", x: { y: 1 }, z: 0 },
      { id: "b", z: null },
    ],
  };
  it("keeps the fields asked for, a row together", () => {
    expect(pick(value, "items.id, items.x.y,total")).toEqual({
      items: [
        { id: "a", x: { y: 1 } },
        { id: "b", x: null },
      ],
      total: 2,
    });
    expect(pick(value, "items.z")).toEqual({ items: [{ z: 0 }, { z: null }] });
    expect(pick({ items: [] }, "items.id")).toEqual({ items: [] });
  });
  it("an unknown field is an error that names the known ones", () => {
    expect(() => pick(value, "items.nme")).toThrow(
      expect.objectContaining({ exit: 2, info: expect.objectContaining({ nextAction: "There is: items.id, items.x, items.z" }) }),
    );
    expect(() => pick(value, "__proto__")).toThrow();
    expect(() => pick(value, ",")).toThrow();
  });
});

describe("tables", () => {
  const t = theme({ NO_COLOR: "1" });
  it("a narrow window loses whole columns, never the end of a number", () => {
    const columns = [
      { head: "Name", of: (r: { n: string }) => r.n, min: 6 },
      { head: "Worth", of: () => "$123,456.78", right: true },
      { head: "Network", of: () => "ethereum", keep: 1 },
    ];
    for (const room of [60, 30, 22]) {
      const lines = table(t, [{ n: "a very long name 日本語" }], columns, room);
      for (const l of lines) expect(width(l)).toBeLessThanOrEqual(room);
      expect(lines[1]).toContain("$123,456.78");
    }
    expect(table(t, [{ n: "abc" }], columns, 22).join()).not.toContain("ethereum");
  });
  it("others' text can't move the cursor", async () => {
    const wallets = [{ label: "\x1b[2JMain", chain: "bsc", address: "0xa\u202e", enabled: true }];
    const lines = await tableView(t, { name: "list_wallets" }, { structuredContent: { wallets } } as never, 80, async () => () => null);
    expect(lines!.join("\n").replace(/\x1b\[2?[12]m/g, "")).not.toMatch(/[\x1b\u202e]/);
    expect(await tableView(t, { name: "get_token" }, {} as never, 80, async () => () => null)).toBeNull();
  });
  it("says the day of what is not from today", () => {
    const now = new Date(2026, 11, 24, 12);
    expect(when(new Date(2026, 11, 24, 9, 5).toISOString(), now)).toBe("09:05");
    expect(when(new Date(2025, 0, 2, 9, 5).toISOString(), now)).toBe("2 Jan 2025 09:05");
  });
});
