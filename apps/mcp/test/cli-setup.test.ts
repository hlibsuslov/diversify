import { MAX_BASKET_ITEMS } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/run.ts";
import { basketFixture, fakeApi, strategyFixture, timestamps, USDC, WETH, type RecordedCall } from "./helpers.ts";

/** export-setup, plan and apply against an engine that keeps what it is sent (docs/design/cli.md, "A setup as a file"). */
type Row = Record<string, unknown> & { id: string; name: string };
const uuid = (n: number) => `5b1e0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CORE = uuid(1);
const WEEKLY = uuid(2);

function engine(over: { owner?: boolean; scope?: string; strategy?: Record<string, unknown> } = {}) {
  const baskets: Row[] = [{ ...basketFixture, id: CORE, name: "Core" }];
  const strategies: Row[] = [strategyFixture({ id: WEEKLY, name: "Weekly", allocation: { mode: "basket", basketId: CORE }, ...over.strategy }) as Row];
  let made = 10;
  /** Runs before a request is answered: another person at work, an answer that is lost. */
  let before: (call: RecordedCall) => { status?: number; body?: unknown } | undefined = () => undefined;
  const writes: string[] = [];
  const answer = (call: RecordedCall): { status?: number; body?: unknown } => {
    const early = before(call);
    if (early) return early;
    if (call.method !== "GET")
      writes.push(`${call.method} ${call.path.replace(/[0-9a-f-]{36}/, (id) => [...baskets, ...strategies].find((x) => x.id === id)?.name ?? id)}`);
    const list = call.path.startsWith("/api/baskets") ? baskets : strategies;
    const id = call.path.split("/")[3];
    if (id === undefined) {
      if (call.method === "GET") return { body: structuredClone(list) };
      const row = { ...(list === strategies ? strategyFixture() : timestamps), ...(call.body as object), id: uuid(made++) } as unknown as Row;
      list.push(row);
      return { body: structuredClone(row) };
    }
    const row = list.find((x) => x.id === id);
    if (!row) return { status: 404, body: { error: "not_found", message: "gone" } };
    if (call.method !== "GET") Object.assign(row, call.body);
    return { body: structuredClone(row) };
  };
  const rights = { read: true, control: true, manageStrategies: true, trade: true, transfer: false, withdraw: false };
  const whoami = over.owner ? { kind: "owner", scope: "admin", permissions: rights } : { kind: "apikey", scope: over.scope ?? "admin", permissions: rights };
  const routes = new Proxy({} as Record<string, (call: RecordedCall) => { status?: number; body?: unknown }>, {
    get: (_, key) => {
      const path = String(key).split(" ")[1] ?? "";
      if (path === "/api/whoami") return () => ({ body: { ...whoami, vaultUnlocked: true, tradingMode: "paper", killSwitch: false } });
      if (path === "/api/settings") return () => ({ body: { defaultPricingPolicy: "ANY_TIME_DEX" } });
      return /^\/api\/(baskets|strategies)/.test(path) ? answer : undefined;
    },
  });
  const { fetchMock } = fakeApi(routes);
  return {
    baskets,
    strategies,
    writes,
    fetch: fetchMock as unknown as typeof fetch,
    when: (f: typeof before) => {
      before = f;
    },
  };
}
type Engine = ReturnType<typeof engine>;

async function cli(argv: string[], e: Engine, file: unknown = null, over: Partial<CliIo> = {}) {
  let out = "";
  let err = "";
  const asked: string[] = [];
  const saved: string[] = [];
  const code = await runCli(argv, {
    env: { DIVERSIFY_URL: "http://127.0.0.1:1", DIVERSIFY_API_KEY: "acr_key" },
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    outIsTerminal: false,
    canAsk: false,
    inIsTerminal: false,
    ask: async (q) => {
      asked.push(q);
      return "yes";
    },
    askSecret: async () => null,
    readFile: () => JSON.stringify(file),
    readStdin: async () => JSON.stringify(file),
    files: { read: () => null, write: () => {} },
    newFile: () => ({ save: (t) => saved.push(t), discard: () => {} }),
    deviceName: "test",
    wait: async () => {},
    fetch: e.fetch,
    ...over,
  });
  return { code, out, err, asked, saved };
}

const items = [
  { token: USDC, weightBps: 5000 },
  { token: WETH, weightBps: 5000 },
];
const strategy = (name: string, over: Record<string, unknown> = {}) => ({ name, allocation: { mode: "basket", basket: "Core" }, percentBps: 1000, ...over });
const setup = (over: Record<string, unknown> = {}) => ({ diversifySetup: 1, baskets: [{ name: "Core", chain: "ethereum", items }], ...over });
/** A basket changed, one made, two strategies on it, one of them to be switched on. */
const whole = setup({
  baskets: [
    { name: "Core", chain: "ethereum", items },
    { name: "New", chain: "ethereum", items },
  ],
  strategies: [
    strategy("One", { enabled: true, allocation: { mode: "basket", basket: "New" } }),
    strategy("Two", { allocation: { mode: "rotation", period: "week", baskets: ["new", "Core"], anchor: "2026-01-05T00:00:00.000Z" } }),
  ],
});
const steps = (r: { out: string }) => (JSON.parse(r.out).steps as { name: string; status: string }[]).map((s) => `${s.name} ${s.status}`);

describe("diversify export-setup and plan", () => {
  it("the export is the file, on stdout and with --file, and plans to nothing", async () => {
    const e = engine();
    const text = (await cli(["export-setup"], e)).out;
    const doc = JSON.parse(text);
    expect(JSON.parse((await cli(["export-setup", "--json"], e)).out)).toEqual(doc);
    expect(JSON.parse((await cli(["export-setup", "--file", "setup.json"], e)).saved[0]!)).toEqual(doc);
    expect(await cli(["plan", "setup.json"], e, doc)).toMatchObject({ code: 0, out: expect.stringContaining("No change") });
    expect(text).not.toContain(CORE);
  });

  it("a full basket over three chains is exported whole, plans to nothing, and one changed weight is one step", async () => {
    const e = engine();
    const token = (chain: string, i: number) =>
      chain === "solana" ? `So${"ABCDEFGHJK"[Math.floor(i / 10)]}${"ABCDEFGHJK"[i % 10]}${"1".repeat(40)}` : `0x${String(i).padStart(40, "0")}`;
    const wide = Array.from({ length: MAX_BASKET_ITEMS }, (_, i) => {
      const chain = i % 10 < 5 ? "solana" : i % 10 < 8 ? "bsc" : "ethereum";
      return { token: token(chain, i), weightBps: i < 40 ? 167 : 166, ...(chain === "ethereum" ? {} : { chain }) };
    });
    Object.assign(e.baskets[0]!, { items: wide });
    const exported = await cli(["export-setup"], e);
    if (exported.code !== 0) throw new Error(exported.err);
    const text = exported.out;
    const doc = JSON.parse(text) as { baskets: { items: { weightBps: number }[] }[] };
    expect(doc.baskets[0]!.items).toHaveLength(MAX_BASKET_ITEMS);
    // Under 10 kB with its strategy: a file a person can still read, far below anything a shell or an agent's answer cuts.
    expect(text.length).toBeLessThan(12_000);
    const same = await cli(["plan", "setup.json"], e, doc);
    expect(same).toMatchObject({ err: "", code: 0, out: expect.stringContaining("No change") });
    doc.baskets[0]!.items[0]!.weightBps += 1;
    doc.baskets[0]!.items[1]!.weightBps -= 1;
    const plan = await cli(["plan", "-", "--json"], e, doc);
    expect(JSON.parse(plan.out)).toMatchObject({ changes: 1, steps: [{ command: "update-basket" }] });
    // One token more than a basket holds is refused before anything is asked of the engine.
    doc.baskets[0]!.items[2]!.weightBps -= 1;
    doc.baskets[0]!.items.push({ token: token("bsc", 99), weightBps: 1, chain: "bsc" } as never);
    expect(await cli(["plan", "-"], e, doc)).toMatchObject({ code: 2, out: "", err: expect.stringContaining(`<=${MAX_BASKET_ITEMS} items`) });
  });

  it("changes are exit code 1, on stdout; a file that is wrong is 2, with the place and nothing on stdout", async () => {
    const e = engine();
    const plan = await cli(["plan", "-", "--json"], e, whole);
    expect(plan).toMatchObject({ code: 1, err: "" });
    expect(JSON.parse(plan.out)).toMatchObject({
      changes: 5,
      steps: [
        { command: "update-basket", consent: "confirm" },
        { command: "create-basket", consent: "none" },
        { command: "create-strategy" },
        { command: "create-strategy" },
        { command: "set-strategy-enabled", consent: "confirm" },
      ],
      notInFile: [{ kind: "strategy", name: "Weekly" }],
    });
    for (const [doc, place] of [
      [setup({ strategies: [strategy("X", { shedule: {} })] }), "strategies.0"],
      [setup({ strategies: [strategy("X", { schedule: { mode: "interval", every: "day", evry: "week" } })] }), "setup.strategies.0.schedule.evry"],
      [setup({ strategies: [strategy("X", { allocation: { mode: "basket", basket: "Nope" } })] }), "strategies.0.allocation.basket"],
      [setup({ diversifySetup: 9 }), "diversifySetup"],
    ] as const) {
      const r = await cli(["plan", "f"], e, doc);
      expect(r).toMatchObject({ code: 2, out: "" });
      expect(r.err).toContain(place);
    }
    expect(e.writes).toEqual([]);
  });
});

describe("diversify apply", () => {
  it("makes the planned changes in order, a new strategy off first, and nothing the second time", async () => {
    const e = engine();
    const r = await cli(["apply", "f", "--yes", "--json"], e, whole);
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(r.out)).toMatchObject({ finished: true });
    expect(e.writes).toEqual(["PUT /api/baskets/Core", "POST /api/baskets", "POST /api/strategies", "POST /api/strategies", "PATCH /api/strategies/One"]);
    const [, one, two] = e.strategies;
    const made = e.baskets[1]!.id;
    expect(one).toMatchObject({ enabled: true, allocation: { mode: "basket", basketId: made }, pricingPolicy: "ANY_TIME_DEX" });
    expect(two).toMatchObject({ enabled: false, allocation: { basketIds: [made, CORE] } });
    expect(await cli(["apply", "f", "--yes"], e, whole)).toMatchObject({ code: 0, out: expect.stringContaining("No change") });
    expect(e.writes).toHaveLength(5);
  });

  it("an edit sends the rest of the strategy as it was", async () => {
    const e = engine({ strategy: { dailyCapUsd: 70, enabled: true } });
    await cli(["apply", "f", "--yes"], e, setup({ baskets: [], strategies: [strategy("weekly", { slippageBps: 50, percentBps: 2500 })] }));
    expect(e.strategies[0]).toMatchObject({ name: "weekly", slippageBps: 50, dailyCapUsd: 70, enabled: true, walletId: "w1" });
  });

  it("without consent, or without the right, not one change is made", async () => {
    const e = engine();
    const r = await cli(["apply", "f"], e, whole);
    expect(r).toMatchObject({ code: 3, out: "" });
    expect(r.err).toContain('switch on strategy "One"');
    expect(await cli(["apply", "f", "--yes"], engine({ scope: "control" }), whole)).toMatchObject({ code: 4 });
    const away = setup({ strategies: [strategy("Weekly", { destination: { mode: "forward", address: "0x1111111111111111111111111111111111111111" } })] });
    expect(await cli(["apply", "f", "--yes"], e, away)).toMatchObject({ code: 4, err: expect.stringContaining("Only the owner") });
    expect(e.writes).toEqual([]);
    expect(await cli(["apply", "f", "--yes", "--dry-run"], e, whole)).toMatchObject({ code: 0, out: expect.stringContaining("5 changes") });
    expect(e.writes).toEqual([]);
  });

  it("a person agrees to the plan once, and to every strategy that goes on", async () => {
    const e = engine();
    const answers = ["yes", "no"];
    const r = await cli(["apply", "f"], e, whole, { canAsk: true, ask: async () => answers.shift()! });
    expect(r.code).toBe(3);
    expect(r.out).toContain('not started: switch on strategy "One"');
    expect(r.err).toContain("4 of 5 changes made");
    expect(e.strategies[1]).toMatchObject({ name: "One", enabled: false });
    expect(await cli(["apply", "f"], e, whole, { canAsk: true })).toMatchObject({ code: 0 });
    expect(e.strategies[1]).toMatchObject({ enabled: true });
  });

  it("stops at the first failure, says what was made, and finishes when it is run again", async () => {
    const e = engine();
    e.when((c) => (c.method === "POST" && c.path === "/api/strategies" ? { status: 409, body: { error: "conflict", message: "not now" } } : undefined));
    const r = await cli(["apply", "f", "--yes", "--json"], e, whole);
    expect(r.code).toBe(1);
    expect(steps(r)).toEqual(["Core done", "New done", "One failed", "Two not_started", "One not_started"]);
    expect(JSON.parse(r.err).error.message).toContain("2 of 5 changes made");
    e.when(() => undefined);
    expect(await cli(["apply", "f", "--yes"], e, whole)).toMatchObject({ code: 0 });
    expect(e.baskets).toHaveLength(2);
    expect(e.strategies).toHaveLength(3);
  });

  it("a lost answer is not known, and running it again does not make the thing twice", async () => {
    const e = engine();
    e.when((c) => {
      if (c.method !== "POST" || c.path !== "/api/baskets") return undefined;
      e.baskets.push({ ...(c.body as Row), id: uuid(77), ...timestamps });
      return { status: 502, body: { error: "bad_gateway", message: "lost" } };
    });
    const r = await cli(["apply", "f", "--yes", "--json"], e, whole);
    expect(r.code).toBe(75);
    expect(steps(r).slice(0, 3)).toEqual(["Core done", "New unknown", "One not_started"]);
    e.when(() => undefined);
    expect(await cli(["apply", "f", "--yes"], e, whole)).toMatchObject({ code: 0 });
    expect(e.baskets).toHaveLength(2);
  });

  it("what somebody else changed in between is not written over", async () => {
    const e = engine();
    const doc = setup({ strategies: [strategy("Weekly", { slippageBps: 50 })] });
    // The owner lowers the share by hand while the basket is being saved.
    e.when((c) => {
      if (c.method === "PUT" && c.path.startsWith("/api/baskets")) e.strategies[0]!.percentBps = 1;
      return undefined;
    });
    const r = await cli(["apply", "f", "--yes", "--json"], e, doc);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.err).error).toMatchObject({ code: "plan_changed", message: expect.stringContaining("percentBps") });
    expect(e.writes).toEqual(["PUT /api/baskets/Core"]);
    expect(e.strategies[0]).toMatchObject({ percentBps: 1, slippageBps: 100 });
  });

  it("a strategy does not go on when its basket became another", async () => {
    const e = engine();
    e.when((c) => {
      if (c.method === "POST" && c.path === "/api/strategies") e.baskets[1]!.items = [{ token: USDC, weightBps: 10_000 }];
      return undefined;
    });
    const r = await cli(["apply", "f", "--yes"], e, whole);
    expect(r).toMatchObject({ code: 1, err: expect.stringContaining('basket "New" was changed') });
    expect(e.strategies.every((s) => s.enabled === false)).toBe(true);
  });

  it("--plan-hash makes only the plan that was looked at", async () => {
    const e = engine();
    const { planHash } = JSON.parse((await cli(["plan", "f", "--json"], e, whole)).out);
    e.baskets[0]!.sector = "changed since";
    const r = await cli(["apply", "f", "--yes", "--plan-hash", planHash], e, whole);
    expect(r).toMatchObject({ code: 1, err: expect.stringContaining("by now") });
    expect(e.writes).toEqual([]);
    const now = JSON.parse((await cli(["plan", "f", "--json"], e, whole)).out).planHash;
    expect((await cli(["apply", "f", "--yes", "--plan-hash", now], e, whole)).code).toBe(0);
  });

  it("Ctrl+C lets the step that runs end and begins no other", async () => {
    const e = engine();
    let stop = () => {};
    e.when((c) => {
      if (c.method === "PUT") stop();
      return undefined;
    });
    const r = await cli(["apply", "f", "--yes", "--json"], e, whole, {
      onInterrupt: (f) => {
        stop = f;
        return () => {};
      },
    });
    expect(r.code).toBe(130);
    expect(steps(r).slice(0, 2)).toEqual(["Core done", "New not_started"]);
    expect(e.writes).toEqual(["PUT /api/baskets/Core"]);
  });
});
