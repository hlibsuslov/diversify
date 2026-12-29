import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { CLOSE_CONFIRMATION } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fieldsOf, GLOBAL_OPTIONS, parseArgs } from "../src/cli/args.ts";
import { consentFor, consentLevels, hasExplicitConsent } from "../src/cli/consent.ts";
import { exitCodeOf } from "../src/cli/exit.ts";
import { commandOf, similar } from "../src/cli/names.ts";
import { allCommands, runCli, type CliIo } from "../src/cli/run.ts";
import { createTools } from "../src/tools.ts";
import { defineTool, READ_ONLY, type Shape } from "../src/toolkit.ts";
import { basketFixture as basket, fakeApi, overviewFixture, strategyFixture, tool } from "./helpers.ts";

/** With an id as the engine makes them: anything else is taken for a name and looked up. */
const basketFixture = { ...basket, id: "5b1e0000-0000-4000-8000-0000000000b1" };

const KEY = "acr_canary-key-that-must-never-be-printed";
const whoami = (scope: "read" | "control" | "admin" | "full") => ({
  body: {
    kind: "apikey",
    scope,
    permissions: { read: true, control: scope !== "read", manageStrategies: scope === "admin", trade: scope === "admin", transfer: false, withdraw: false },
    vaultUnlocked: true,
    tradingMode: "paper",
    killSwitch: false,
  },
});
const refused = () =>
  Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) }));

type Routes = Parameters<typeof fakeApi>[0];
async function cli(argv: string[], routes: Routes = {}, over: Partial<CliIo> = {}) {
  const { fetchMock, calls } = fakeApi(routes);
  let out = "";
  let err = "";
  const asked: string[] = [];
  const code = await runCli(argv, {
    env: { DIVERSIFY_URL: "http://127.0.0.1:1", DIVERSIFY_API_KEY: KEY },
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    outIsTerminal: false,
    canAsk: false,
    ask: async (q) => {
      asked.push(q);
      return "";
    },
    readFile: () => {
      throw new Error("no such file");
    },
    readStdin: async () => "",
    askSecret: async () => null,
    files: { read: () => null, write: () => {} },
    inIsTerminal: over.canAsk ?? false,
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "test",
    wait: async () => {},
    fetch: fetchMock as unknown as typeof fetch,
    ...over,
  });
  expect(out + err).not.toContain(KEY);
  return { code, out, err, asked, calls, writes: calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`) };
}

describe("a person's words in the shell", () => {
  const S1 = "5b1e0000-0000-4000-8000-000000000051";
  const routes = {
    "GET /api/whoami": whoami("full"),
    "GET /api/strategies": {
      body: [
        { id: "5b1e0000-0000-4000-8000-000000000052", name: "Weekly mix", enabled: true, walletId: "w" },
        { id: S1, name: "Weekly", enabled: true, walletId: "w" },
      ],
    },
    [`GET /api/strategies/${S1}`]: { body: { ...strategyFixture(), id: S1 } },
    [`PATCH /api/strategies/${S1}`]: { body: { ...strategyFixture(), id: S1 } },
    [`POST /api/strategies/${S1}/run-now`]: { body: { executions: 1 } },
  };
  it("a name reaches the engine as the id of exactly that strategy", async () => {
    const r = await cli(["off", "weekly"], routes);
    expect(r).toMatchObject({ code: 0, writes: [`PATCH /api/strategies/${S1}`] });
    expect(r.calls.at(-1)!.body).toEqual({ enabled: false });
    expect((await cli(["off", "Week"], routes)).writes).toEqual([]);
  });
  it("a short command keeps what it stands for", async () => {
    expect(await cli(["off", "Weekly", "--enabled"], routes)).toMatchObject({ code: 2, writes: [] });
    expect(await cli(["on", "Weekly"], routes)).toMatchObject({ code: 3, writes: [] });
  });
  it("the name is said before the consent is asked for", async () => {
    let shown = "";
    const r = await cli(["run", "WEEKLY"], routes, {
      canAsk: true,
      err: (x) => {
        shown += x;
      },
      ask: async () => {
        expect(shown).toContain("strategy: Weekly\n");
        return "yes";
      },
    });
    expect(r.writes).toEqual([`POST /api/strategies/${S1}/run-now`]);
  });
  it("an id costs no extra request, a provider's too", async () => {
    expect((await cli(["off", S1], routes)).calls.map((c) => c.path)).not.toContain("/api/strategies");
    expect((await cli(["test-provider", "--id", "jupiter"], { "GET /api/whoami": whoami("full") })).calls.map((c) => c.path)).not.toContain("/api/providers");
  });
});

describe("what the prototype got wrong (docs/design/cli.md)", () => {
  it("1: help needs no key", async () => {
    for (const argv of [[], ["--help"], ["-h"], ["help"], ["help", "create-basket"], ["create-basket", "--help"], ["commands"], ["version"], ["--version"]]) {
      const r = await cli(argv, {}, { env: {} });
      expect([argv, r.code, r.err, r.calls]).toEqual([argv, 0, "", []]);
      expect(r.out).not.toBe("");
    }
  });

  const basket = [
    "create-basket",
    "--name",
    "X",
    "--chain",
    "ethereum",
    "--items",
    '[{"token":"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48","weightBps":10000}]',
  ];
  it("a lost answer to something that is made anew is not 'try later': it would be made twice", async () => {
    const r = await cli([...basket, "--json"], { "GET /api/whoami": whoami("admin"), "POST /api/baskets": { status: 502, body: {} } });
    expect(r.code).toBe(1);
    expect(JSON.parse(r.err).error).toMatchObject({ retryable: false, nextAction: expect.stringContaining("may have gone through") });
  });
  it("2: an engine that is down is code 75, not a missing right, and says a write may be repeated", async () => {
    const r = await cli([...basket, "--json"], {}, { fetch: refused as typeof fetch });
    expect(r.code).toBe(75);
    expect(JSON.parse(r.err).error).toMatchObject({ kind: "network", retryable: true });
    expect(r.err).not.toContain("scope");
  });

  it("3: a rejected key is code 4 and is called that", async () => {
    const r = await cli(basket, {
      "GET /api/whoami": { status: 401, body: { error: "unauthorized", message: "Sign in required" } },
      "POST /api/baskets": { status: 401, body: { error: "unauthorized", message: "Sign in required" } },
    });
    expect(r.code).toBe(4);
    expect(r.err).toContain("API key was rejected");
  });

  it("a key too narrow: code 4, the scope is named, nothing is sent", async () => {
    const r = await cli(basket, { "GET /api/whoami": whoami("read") });
    expect(r.code).toBe(4);
    expect(r.err).toContain('create-basket needs a key with the "admin" scope; this key has "read"');
    expect(r.writes).toEqual([]);
  });

  it("4: a slip gets up to three suggestions and runs nothing", async () => {
    const r = await cli(["get-overveiw"]);
    expect(r).toMatchObject({ code: 2, out: "", calls: [] });
    expect(r.err).toContain("Did you mean get-overview?");
    expect((await cli(["list-events", "--limt", "5"])).err).toContain("Did you mean --limit?");
    expect(
      similar(
        "strategy",
        createTools().map((t) => commandOf(t.name)),
      ).length,
    ).toBeLessThanOrEqual(3);
    expect((await cli(["qqqqqq"])).err).not.toContain("Did you mean");
  });

  it("5: a switch needs no value, and has a --no- form", async () => {
    const shape = tool("get_portfolio").inputSchema;
    const read = async (...w: string[]) => (await parse(w, shape)).args;
    expect(await read("--include-paper")).toEqual({ includePaper: true });
    expect(await read("--no-include-paper")).toEqual({ includePaper: false });
    expect(await read("--include-paper", "false", "--chain", "bsc")).toEqual({ includePaper: false, chain: "bsc" });
    expect(await read("--include-paper=true")).toEqual({ includePaper: true });
  });

  it("6: a missing sign-in is explained for a shell, and MCP keeps its own words", async () => {
    const r = await cli(["get-overview"], { "GET /api/overview": { status: 401, body: { error: "unauthorized", message: "Sign in required" } } }, { env: {} });
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/Not signed in to 127.0.0.1:8787.*\nNext: Run diversify login/);
    expect(r.err).not.toContain("MCP");
    expect((await cli(["get-overview"], {}, { env: { DIVERSIFY_API_KEY: "x", DIVERSIFY_URL: "nonsense" } })).code).toBe(2);
  });

  it("7: a dry run and switching off ask nothing; switching on does", async () => {
    const off = await cli(["set-strategy-enabled", "--strategy-id", "5b1e0000-0000-4000-8000-000000000051", "--no-enabled"], {
      "GET /api/whoami": whoami("control"),
      "PATCH /api/strategies/5b1e0000-0000-4000-8000-000000000051": { body: strategyFixture() },
    });
    expect(off).toMatchObject({ code: 0, writes: ["PATCH /api/strategies/5b1e0000-0000-4000-8000-000000000051"] });
    const on = await cli(["set-strategy-enabled", "--strategy-id", "5b1e0000-0000-4000-8000-000000000051", "--enabled"], {
      "GET /api/whoami": whoami("control"),
    });
    expect(on).toMatchObject({ code: 3, calls: [] });
    expect(consentFor(tool("replan_strategy"), {})).toBe("none");
    expect(consentFor(tool("replan_strategy"), { dryRun: false })).toBe("confirm");
  });

  it("8: one consent is enough: the CLI fills in the tool's confirm", async () => {
    const r = await cli(["run-strategy-now", "--strategy-id", "5b1e0000-0000-4000-8000-000000000051"]);
    expect(r).toMatchObject({ code: 3, calls: [] });
    expect(r.err).not.toContain("--confirm");
    const confirming = defineTool({
      name: "tidy_up",
      title: "Tidy",
      description: "Tidies.",
      inputSchema: { confirm: z.literal(true) },
      annotations: { ...READ_ONLY, readOnlyHint: false },
      run: async ({ confirm }) => ({ text: "tidied", data: { confirm } }),
    });
    expect(await cli(["tidy-up", "--yes", "--json"], { "GET /api/whoami": whoami("admin") }, { tools: [confirming] })).toMatchObject({
      code: 0,
      out: '{"confirm":true}\n',
    });
    expect((await cli(["tidy-up"], {}, { tools: [confirming] })).code).toBe(3);
  });
});

async function parse(words: string[], shape: Shape, over: Partial<{ readFile: (p: string) => string; readStdin: () => Promise<string> }> = {}) {
  return parseArgs(words, shape, { readFile: () => "[]", readStdin: async () => "", ...over });
}

describe("reading the command line", () => {
  const shape = {
    name: z.string().optional(),
    limit: z.number().int().optional(),
    cap: z.number().nullable().optional(),
    tags: z.array(z.string()).optional(),
    sizes: z.array(z.number()).optional(),
    items: z.array(z.object({ a: z.number() })).optional(),
    dex: z.union([z.literal("auto"), z.object({ id: z.string() })]).optional(),
  };
  it("takes values by the schema's type", async () => {
    expect((await parse(["--name", "7", "--limit", "-5", "--cap", "null"], shape)).args).toEqual({ name: "7", limit: -5, cap: null });
    expect((await parse(["--name=--x", "--tags", "a,b", "--tags=c", "--sizes", "1,2.5"], shape)).args).toEqual({
      name: "--x",
      tags: ["a", "b", "c"],
      sizes: [1, 2.5],
    });
    expect((await parse(["--tags", '["Yes, buy","No"]'], shape)).args).toEqual({ tags: ["Yes, buy", "No"] });
    expect((await parse(["--dex", "auto"], shape)).args).toEqual({ dex: "auto" });
    expect((await parse(["--dex", '{"id":"x"}'], shape)).args).toEqual({ dex: { id: "x" } });
  });
  it("takes objects from a file, stdin or --args; an option wins over --args", async () => {
    const files: string[] = [];
    const readFile = (p: string) => {
      files.push(p);
      return '[{"a":1}]';
    };
    expect((await parse(["--items", "@b.json"], shape, { readFile })).args).toEqual({ items: [{ a: 1 }] });
    expect(files).toEqual(["b.json"]);
    expect((await parse(["--items", "-"], shape, { readStdin: async () => '[{"a":2}]' })).args).toEqual({ items: [{ a: 2 }] });
    expect((await parse(["--name", "x", "--args", '{"name":"y","limit":3}'], shape)).args).toEqual({ name: "x", limit: 3 });
    await expect(parse(["--items", "-", "--args", "-"], shape, { readStdin: async () => "[]" })).rejects.toThrow("Only one option can read stdin");
  });
  it("refuses what it can't place, without repeating the value", async () => {
    await expect(parse(["--name"], shape)).rejects.toThrow("--name needs a value");
    await expect(parse(["--name", "a", "--name", "b"], shape)).rejects.toThrow("given twice");
    await expect(parse(["--key=s3cret"], shape)).rejects.toThrow(/^Unknown option --key\.$/);
    await expect(parse(["s3cret"], shape)).rejects.toThrow(/^Unexpected value: /);
    await expect(parse(["--", "x"], shape)).rejects.toThrow("only named options");
    await expect(parse(["--items", "{oops"], shape)).rejects.toThrow("not valid JSON");
    expect((await parse(["--limit", "5", "--"], shape)).args).toEqual({ limit: 5 });
  });
  it("refuses unknown arguments inside --args and names the option of a bad value", async () => {
    const r = await cli(["list-events", "--args", '{"limt":5}']);
    expect(r.code).toBe(2);
    expect(r.err).toContain("unknown argument limt. Did you mean limit?");
    expect((await cli(["list-events", "--limit", "soon"])).err).toContain("--limit: ");
    expect((await cli(["get-strategy"])).err).toContain("--strategy-id is required");
  });
  it("no argument hides an option of the CLI, except two dry runs of the engine's own", () => {
    const clashes = allCommands().flatMap((t) =>
      fieldsOf(t.inputSchema)
        .filter((f) => [...GLOBAL_OPTIONS, "--args"].includes(f.option))
        .map((f) => `${t.name} ${f.option}`),
    );
    expect(clashes).toEqual(["replan_strategy --dry-run", "apply_pricing_policy --dry-run"]);
  });
  it("every tool's simple arguments go through the command line and back", async () => {
    for (const t of createTools()) {
      for (const f of fieldsOf(t.inputSchema)) {
        const word =
          f.words[0] ?? (f.entries ? "1,2" : f.types.has("number") ? "3" : f.types.has("boolean") ? "true" : f.types.has("string") ? "text" : '{"a":1}');
        const { args } = await parse([f.option, word], t.inputSchema);
        expect(args[f.name], `${t.name} ${f.option}`).toBeDefined();
      }
    }
  });
});

describe("consent", () => {
  const writing = createTools().filter((t) => !t.annotations.readOnlyHint);
  it("is stated for every tool that writes", () => {
    expect(writing.filter((t) => !hasExplicitConsent(t.name)).map((t) => t.name)).toEqual([]);
  });
  it("is asked by default for a write nobody listed", () => {
    expect(consentFor({ name: "new_write", annotations: { readOnlyHint: false } }, {})).toBe("confirm");
    expect(consentFor({ name: "constructor", annotations: { readOnlyHint: false } }, {})).toBe("confirm");
  });
  it("never stands in the way of stopping", () => {
    expect(consentLevels(tool("emergency_stop"))).toEqual(["none"]);
    expect(consentFor(tool("set_strategy_enabled"), { enabled: false })).toBe("none");
  });
  it.each(writing.filter((t) => consentLevels(t).includes("spend")).map((t) => t.name))("%s asks before it spends; --yes is the consent", async (name) => {
    // Values the schema takes, so that only the consent stands between the command and the engine.
    const samples: Record<string, unknown> = {
      run_strategy_now: { strategyId: "5b1e0000-0000-4000-8000-000000000051" },
      fund_strategy: { strategyId: "5b1e0000-0000-4000-8000-000000000051", asset: "native", amount: "1" },
      manage_execution: { executionId: "e1", action: "retry" },
      confirm_run: { runId: "r1", planHash: "a".repeat(64) },
      execute_run: { runId: "r1" },
    };
    const args = samples[name];
    if (!args) return expect(consentFor(tool(name), {})).toBe("spend");
    const command = [commandOf(name), "--args", JSON.stringify(args)];
    const script = await cli(command);
    expect(script).toMatchObject({ code: 3, out: "", calls: [] });
    expect(script.err).toContain("moves money");
    const live = { ...whoami("full").body, tradingMode: "live" };
    const no = await cli(
      command,
      {
        "GET /api/whoami": { body: live },
        "GET /api/strategies/5b1e0000-0000-4000-8000-000000000051": { body: strategyFixture() },
        "GET /api/runs": { body: [{ id: "r1", state: "confirmed", amount: "25" }] },
      },
      { canAsk: true },
    );
    expect(no).toMatchObject({ code: 3, writes: [] });
    expect(no.err).toContain("REAL MONEY");
    expect(
      (
        await cli([...command, "--yes"], {
          "GET /api/whoami": whoami("full"),
          "GET /api/strategies/5b1e0000-0000-4000-8000-000000000051": { body: strategyFixture() },
        })
      ).writes,
    ).toHaveLength(1);
  });

  const edit = {
    "GET /api/whoami": whoami("admin"),
    "GET /api/baskets": { body: [basketFixture] },
    "PUT /api/baskets/5b1e0000-0000-4000-8000-0000000000b1": { body: { ...basketFixture, name: "Bluer" } },
  };
  const update = ["update-basket", "--basket-id", "5b1e0000-0000-4000-8000-0000000000b1", "--name", "Bluer"];
  it("without a terminal: code 3 and no write; with --yes it goes", async () => {
    expect(await cli(update, edit)).toMatchObject({ code: 3, calls: [] });
    expect(await cli([...update, "--yes"], edit)).toMatchObject({ code: 0, writes: ["PUT /api/baskets/5b1e0000-0000-4000-8000-0000000000b1"], asked: [] });
  });
  it("in a terminal: shows what changes, then takes only yes", async () => {
    const answer = (text: string) => ({ canAsk: true, ask: async () => text });
    const no = await cli(update, edit, answer("y"));
    expect(no).toMatchObject({ code: 3, writes: [] });
    expect(no.err).toContain('name: "Blue chips" -> "Bluer"');
    expect(no.err).not.toContain("items:");
    expect(await cli(update, edit, answer("yes"))).toMatchObject({ code: 0, writes: ["PUT /api/baskets/5b1e0000-0000-4000-8000-0000000000b1"] });
    expect(await cli([...update, "--no-input"], edit, answer("yes"))).toMatchObject({ code: 3, calls: [] });
  });
  it("--dry-run shows the request and sends nothing, for spending too", async () => {
    const r = await cli([...update, "--dry-run", "--json"], edit);
    expect(r).toMatchObject({ code: 0, writes: [] });
    expect(JSON.parse(r.out)).toMatchObject({
      dryRun: true,
      request: { method: "PUT", path: "/api/baskets/5b1e0000-0000-4000-8000-0000000000b1", changes: [{ field: "name", from: "Blue chips", to: "Bluer" }] },
    });
    const run = await cli(["execute-run", "--run-id", "r1", "--dry-run"], {});
    expect(run).toMatchObject({ code: 0, writes: [] });
    expect(run.out).toContain("POST /api/runs/r1/execute");
  });
  it("a strategy is closed by its phrase alone, and by nothing else", async () => {
    const close = ["close-strategy", "--strategy-id", "5b1e0000-0000-4000-8000-000000000051"];
    expect((await cli([...close, "--yes"])).code).toBe(3);
    expect((await cli([...close, "--confirm", "close"])).code).toBe(3);
    const r = await cli([...close, "--confirm", CLOSE_CONFIRMATION], { "GET /api/whoami": whoami("admin") });
    expect(r.writes).toEqual(["POST /api/strategies/5b1e0000-0000-4000-8000-000000000051/close"]);
  });
});

describe("what the review of PR 1 found", () => {
  const lost = (method: string) => async (url: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === method)
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }) });
    const body = String(url).endsWith("/api/whoami") ? whoami("admin").body : [basketFixture];
    return new Response(JSON.stringify(body));
  };
  it("a change whose answer was lost is 1; a stop may be repeated, so it is 75", async () => {
    const patch = { fetch: lost("PATCH") as unknown as typeof fetch };
    const on = await cli(["set-strategy-enabled", "--strategy-id", "5b1e0000-0000-4000-8000-000000000051", "--enabled", "--yes", "--json"], {}, patch);
    expect(on.code).toBe(1);
    expect(JSON.parse(on.err).error).toMatchObject({ retryable: false, nextAction: expect.stringMatching(/may have gone through/) });
    expect((await cli(["set-strategy-enabled", "--strategy-id", "5b1e0000-0000-4000-8000-000000000051", "--no-enabled"], {}, patch)).code).toBe(75);
    expect((await cli(["emergency-stop", "--reason", "x"], {}, { fetch: lost("POST") as unknown as typeof fetch })).code).toBe(75);
    expect(
      (
        await cli(
          ["update-basket", "--basket-id", "5b1e0000-0000-4000-8000-0000000000b1", "--name", "N", "--yes"],
          {},
          { fetch: lost("PUT") as unknown as typeof fetch },
        )
      ).code,
    ).toBe(1);
    // Never connected: nothing happened, so it may be repeated.
    expect(
      (await cli(["update-basket", "--basket-id", "5b1e0000-0000-4000-8000-0000000000b1", "--name", "N", "--yes"], {}, { fetch: refused as typeof fetch }))
        .code,
    ).toBe(75);
  });
  it("a broken key is code 4 before any request, and no part of it is shown", async () => {
    const r = await cli(["get-overview"], {}, { env: { DIVERSIFY_API_KEY: "acr_FIRST\nSECONDHALF" } });
    expect(r).toMatchObject({ code: 4, calls: [] });
    expect(r.err).not.toMatch(/FIRST|SECONDHALF/);
    expect((await cli(["get-overview"], {}, { env: { DIVERSIFY_API_KEY: "k", DIVERSIFY_URL: "acr_SWAPPED" } })).err).not.toContain("SWAPPED");
    expect((await cli(["acr_PASTED"])).err).not.toContain("PASTED");
  });
  it("a slip inside an object is refused, not dropped", async () => {
    const r = await cli(["update-settings", "--gas-top-up", '{"enbled":true}', "--yes"]);
    expect(r).toMatchObject({ code: 2, calls: [] });
    expect(r.err).toContain("gasTopUp.enbled");
  });
  it("a text with a comma is not cut in two", async () => {
    const ask = ["ask-owner", "--question", "q?", "--dry-run", "--json"];
    expect((await cli([...ask, "--options", "Yes, enable it", "--options", "No"])).code).toBe(2);
    expect(JSON.parse((await cli([...ask, "--options", '["Yes, enable it","No"]'])).out).request.body.options).toEqual(["Yes, enable it", "No"]);
  });
  it("shows a field that an edit puts back to its default", async () => {
    const r = await cli(["update-strategy", "--strategy-id", "5b1e0000-0000-4000-8000-000000000051", "--rebalance", "weights", "--dry-run"], {
      "GET /api/strategies/5b1e0000-0000-4000-8000-000000000051": { body: strategyFixture() },
    });
    expect(r.out).toContain('rebalance: "drift" -> "weights"');
    expect(r.out).toContain("catchUpBps: 10000 -> the engine's default");
  });
  it("reads no option from Object's own names, and no value from a short option", async () => {
    expect((await cli(["get-overview", "toString"])).code).toBe(2);
    expect((await cli(["emergency-stop", "--reason", "-y"])).code).toBe(2);
    expect((await cli(["get-overview", "--dry-run"])).code).toBe(2);
  });
});

describe("answers", () => {
  it("the emergency stop works with a control key, no terminal and no question", async () => {
    const r = await cli(["emergency-stop", "--reason", "strange buys"], {
      "GET /api/whoami": whoami("control"),
      "POST /api/settings/kill-switch": (c) => ({ body: c.body }),
    });
    expect(r).toMatchObject({ code: 0, writes: ["POST /api/settings/kill-switch"], asked: [] });
  });
  it("--json is what MCP answers in structuredContent: one line, indented in a terminal", async () => {
    const routes = { "GET /api/overview": { body: overviewFixture } };
    const r = await cli(["get-overview", "--json"], routes);
    expect(r.err).toBe("");
    expect(r.out.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(r.out)).toMatchObject({ tradingMode: "paper", counts: { wallets: 2 } });
    expect((await cli(["get-overview", "--json"], routes, { outIsTerminal: true })).out.split("\n").length).toBeGreaterThan(5);
  });
  it("a new MCP tool is a command at once", async () => {
    const fresh = defineTool({
      name: "brand_new",
      title: "New",
      description: "New.",
      inputSchema: {},
      annotations: READ_ONLY,
      run: async () => ({ text: "hello", data: { a: 1 } }),
    });
    expect(await cli(["brand-new"], {}, { tools: [fresh] })).toMatchObject({ code: 0, out: "hello\n" });
  });
  it("commands --json --full describes every tool, offline", async () => {
    const r = await cli(["commands", "--json", "--full"], {}, { env: {} });
    const { commands } = JSON.parse(r.out) as { commands: { name: string; scope: string; consent: string[]; inputSchema: { type: string } }[] };
    expect(commands.map((c) => c.name)).toEqual(allCommands().map((t) => commandOf(t.name)));
    expect(commands.find((c) => c.name === "manage-execution")).toMatchObject({
      scope: "admin",
      consent: ["confirm", "spend"],
      inputSchema: { type: "object" },
    });
  });
  it.each([
    ["auth", false, 4],
    ["forbidden", false, 4],
    ["invalid", false, 2],
    ["invalid_input", false, 2],
    ["not_found", false, 1],
    ["rejected", false, 1],
    // A locked vault (423) may be retried later; a write whose answer was lost may not.
    ["rejected", true, 75],
    ["rate_limited", true, 75],
    ["network", true, 75],
    ["timeout", false, 1],
    ["protocol", false, 1],
  ])("%s, retryable %s: exit code %i", (kind, retryable, code) => {
    expect(exitCodeOf({ kind, retryable })).toBe(code);
  });
});

describe("the command itself", () => {
  const entry = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  it("stops buying even when nobody reads its warnings", async () => {
    const posts: string[] = [];
    const engine = createServer((req, res) => {
      if (req.method === "POST") posts.push(req.url ?? "");
      res.end(JSON.stringify(req.url === "/api/whoami" ? whoami("control").body : {}));
    });
    await new Promise<void>((done) => engine.listen(0, "127.0.0.1", done));
    // This spelling of loopback isn't known as local, so a warning about plain http comes first.
    const url = `http://[::ffff:127.0.0.1]:${(engine.address() as AddressInfo).port}`;
    const child = spawn(process.execPath, [entry, "emergency-stop", "--reason", "x"], {
      env: { PATH: process.env.PATH, DIVERSIFY_URL: url, DIVERSIFY_API_KEY: "k" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr.destroy();
    const code = await new Promise((done) => child.on("exit", done));
    engine.close();
    expect({ code, posts }).toEqual({ code: 0, posts: ["/api/settings/kill-switch"] });
  });
  it("keeps stdout for data and stderr for errors", () => {
    const run = spawnSync(process.execPath, [entry, "get-overview"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, DIVERSIFY_URL: "http://127.0.0.1:1", DIVERSIFY_CONFIG_DIR: "/nonexistent" },
    });
    expect(run).toMatchObject({ status: 75, stdout: "" });
    expect(run.stderr).toMatch(/^diversify: Cannot reach diversify at/);
  });
  it("loads no MCP SDK", () => {
    for (const file of ["cli.ts", "cli/run.ts", "tools.ts", "toolkit.ts"]) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/^import (?!type )[^;]*"@modelcontextprotocol/m);
    }
  });
});
