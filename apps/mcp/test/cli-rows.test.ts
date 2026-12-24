import { describe, expect, it } from "vitest";
import { cell, csvText, idsText, isList, leftOut } from "../src/cli/rows.ts";
import { allCommands, runCli } from "../src/cli/run.ts";
import { fakeApi, strategyFixture } from "./helpers.ts";

/** `--csv` and `--ids` (docs/design/cli.md, "Lists"). */
async function cli(argv: string[], strategies: unknown[]) {
  let out = "";
  let err = "";
  const { fetchMock, calls } = fakeApi({ "GET /api/strategies": { body: strategies }, "GET /api/baskets": { body: [] } });
  const code = await runCli(argv, {
    env: { DIVERSIFY_URL: "http://127.0.0.1:1", DIVERSIFY_API_KEY: "acr_key" },
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    outIsTerminal: true,
    canAsk: false,
    inIsTerminal: false,
    ask: async () => "",
    askSecret: async () => null,
    readFile: () => "",
    readStdin: async () => "",
    files: { read: () => null, write: () => {} },
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "test",
    wait: async () => {},
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { code, out, err, calls };
}

describe("a cell", () => {
  it.each([
    ["=HYPERLINK(1)", "'=HYPERLINK(1)"],
    ["+1 USD", "'+1 USD"],
    ["-2+3", "'-2+3"],
    ["@SUM(A1)", "'@SUM(A1)"],
    ["\t=1", "' =1"],
    ["＝1", "'＝1"],
    ['=1,"x"', `"'=1,""x"""`],
    ["a;b", '"a;b"'],
    ["two\nlines", "two lines"],
    ["-12.5", "-12.5"],
    [-3, "-3"],
    [null, ""],
    [["=1"], `"[""=1""]"`],
  ])("%j is %s", (value, expected) => expect(cell(value)).toBe(expected));
});

describe("a list", () => {
  it("every list-... command is one, whose rows have ids or say that they have none", () => {
    for (const c of allCommands()) if (c.name.startsWith("list_")) expect([c.name, isList(c.name)]).toEqual([c.name, true]);
    const names = new Set(allCommands().map((c) => c.name));
    for (const n of ["get_wallet_balances", "search_tokens", "get_watchlist", "browse_assets"]) expect(names.has(n) && isList(n)).toBe(true);
  });
  it("a field inside a field is a column; an object missing in one row is no column of its own", () => {
    const data = {
      total: 5,
      strategies: [
        { id: "a", top: null, state: { usd: 1 } },
        { id: "b", top: { usd: 2 }, state: { usd: null } },
      ],
    };
    expect(csvText("list_strategies", data)).toBe("id,state.usd,top.usd\r\na,1,\r\nb,,2\r\n");
    expect(idsText("list_strategies", data)).toBe("a\nb\n");
    expect(leftOut("list_strategies", data)).toBe(3);
    expect(csvText("list_strategies", { strategies: [] })).toBe("");
  });
});

describe("in the shell", () => {
  const rows = [strategyFixture({ name: "=cmd|' /C calc'!A0" }), strategyFixture({ id: "s2", name: "Two" })];
  it("--csv, with --pick for the columns, and --ids for the next command", async () => {
    expect(await cli(["list-strategies", "--csv", "--pick", "strategies.name,strategies.percentBps"], rows)).toMatchObject({
      code: 0,
      err: "",
      out: "name,percentBps\r\n'=cmd|' /C calc'!A0,2500\r\nTwo,2500\r\n",
    });
    expect(await cli(["strategies", "--ids"], rows)).toMatchObject({ code: 0, err: "", out: "s1\ns2\n" });
  });
  it("what is no list, or two forms at once, is refused before anything is asked", async () => {
    for (const argv of [
      ["get-overview", "--csv"],
      ["search-tokens", "--ids"],
      ["strategies", "--csv", "--ids"],
      ["strategies", "--ids", "--json"],
    ]) {
      expect(await cli(argv, rows)).toMatchObject({ code: 2, out: "", calls: [] });
    }
  });
});
