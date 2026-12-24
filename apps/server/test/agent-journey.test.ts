import "./cheap-kdf.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NATIVE, type Strategy } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";

// An agent with a bounded key takes an engine that holds nothing to a confirmed buy. The engine, the MCP server and the command line are
// the real programs, each a process of its own but the engine; only the chain is the simulator.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 });

const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const program = (name: string) => fileURLToPath(new URL(`../../mcp/src/${name}`, import.meta.url));
type Json = Record<string, unknown>;
interface Answer {
  refused: boolean;
  text: string;
  data: Json;
}
/** A tool by its name, through one of the two ways in. */
type Door = (tool: string, args: Json) => Promise<Answer>;

let dir: string;
let app: App;
let server: FastifyInstance;
let engine: string;
const children: ChildProcess[] = [];

async function owner<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await server.inject({ method: method as "POST", url: path, payload: body as object });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as T;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-journey-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await owner("POST", "/api/vault/init", { password: "correct horse battery staple" });
  await owner("POST", "/api/vault/seed", { mode: "generate", words: 12 });
  await app.start();
  await server.listen({ host: "127.0.0.1", port: 0 });
  engine = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function start(file: string, args: string[], env: Record<string, string>): ChildProcess {
  const child = spawn(process.execPath, [program(file), ...args], { env: { PATH: process.env.PATH ?? "", HOME: dir, DIVERSIFY_URL: engine, ...env } });
  children.push(child);
  return child;
}

/** MCP over HTTP: the process holds no key, every request brings its own. */
async function overMcp(key: string): Promise<Door> {
  const child = start("main.ts", ["--http", "127.0.0.1:0"], {});
  let said = "";
  const url = await new Promise<string>((done, fail) => {
    child.stderr!.on("data", (d) => {
      said += d;
      const at = /ready at (\S+),/.exec(said)?.[1];
      if (at) done(at);
    });
    child.once("exit", () => fail(new Error(said)));
  });
  let id = 0;
  return async (name, args) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }),
    });
    const body = await res.text();
    const line = body.startsWith("{") ? body : (/^data: (\{.*)$/m.exec(body)?.[1] ?? "null");
    const { result, error } = (JSON.parse(line) ?? {}) as {
      result?: { isError?: boolean; content: { text: string }[]; structuredContent?: Json };
      error?: unknown;
    };
    if (!result) throw new Error(`${res.status} ${JSON.stringify(error)} ${body}`);
    return { refused: result.isError === true, text: result.content.map((c) => c.text).join("\n"), data: result.structuredContent ?? {} };
  };
}

/** The command line as a script calls it: one process per command, JSON out. */
async function overCli(key: string): Promise<Door> {
  return async (tool, args) => {
    const child = start("cli.ts", [tool.replaceAll("_", "-"), "--args", JSON.stringify(args), "--yes", "--json"], { DIVERSIFY_API_KEY: key });
    let [out, err] = ["", ""];
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (err += d));
    child.stdin!.end();
    const [code] = (await once(child, "close")) as [number];
    return { refused: code !== 0, text: `${code} ${out}${err}`, data: (out.trim() ? JSON.parse(out) : {}) as Json };
  };
}

describe.each<[string, (key: string) => Promise<Door>]>([
  ["MCP over HTTP", overMcp],
  ["the command line", overCli],
])("an agent with a bounded key, through %s", (_, open) => {
  it("goes from an empty engine to a confirmed buy, and not a step past its bounds", async () => {
    const { secret } = await owner<{ secret: string }>("POST", "/api/api-keys", {
      name: "agent",
      scope: "admin",
      bounds: { strategies: [], dailyBuyUsd: 150 },
    });
    const door = await open(secret);
    const ask = async (tool: string, args: Json = {}) => {
      const answer = await door(tool, args);
      expect(answer.refused, `${tool}: ${answer.text}`).toBe(false);
      return answer.data;
    };
    const refused = async (tool: string, args: Json, why: string) => {
      const answer = await door(tool, args);
      expect(answer.refused, `${tool}: ${answer.text}`).toBe(true);
      expect(answer.text).toContain(why);
    };

    expect(await ask("get_permissions")).toMatchObject({ scope: "admin", bounds: { strategies: [], buyLimit: { dailyUsd: 150, remainingUsd: 150 } } });

    const items = [
      { token: mBTC, weightBps: 6_000 },
      { token: mETH, weightBps: 4_000 },
    ];
    expect(await ask("check_basket", { chain: "mock", items, amountUsd: 100 })).toMatchObject({ refusal: null });
    const { basket } = await ask("create_basket", { name: "Core", chain: "mock", items });
    const { strategy: made } = (await ask("create_strategy", {
      name: "Steady",
      percentBps: 400,
      maxAssetsPerBuy: "all",
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: (basket as Json).id },
      schedule: {
        mode: "calendar",
        every: "month",
        times: ["09:00"],
        monthDays: [new Date(Date.now() + 14 * 86_400_000).getUTCDate()],
        timeZone: "Europe/Kyiv",
      },
    })) as { strategy: Strategy };
    // Always made switched off, on a wallet nobody had, and the key's own from then on.
    expect(made.enabled).toBe(false);
    expect(await ask("get_permissions")).toMatchObject({ bounds: { strategies: [made.id] } });

    const wallet = app.store.getWallet(made.walletId)!;
    app.chains.mock.injectDeposit(wallet.address, NATIVE, 10n ** 18n);
    app.chains.mock.injectDeposit(wallet.address, mUSD, 500_000_000n);
    await ask("set_strategy_enabled", { strategyId: made.id, enabled: true });
    // Its own share of the deposit comes by itself: 4% of $500.
    await vi.waitFor(async () => expect((await ask("get_strategy", { strategyId: made.id })).state).toMatchObject({ potUsd: 20 }), {
      timeout: 40_000,
      interval: 300,
    });

    await refused("fund_strategy", { strategyId: made.id, asset: mUSD, amount: "200", unit: "token" }, "own daily limit for buying is $150.00");
    await ask("fund_strategy", { strategyId: made.id, asset: mUSD, amount: "100", unit: "token" });
    await ask("run_strategy_now", { strategyId: made.id, confirm: true });
    await vi.waitFor(
      async () => {
        const { executions: buys } = (await ask("list_executions", { strategyId: made.id })) as { executions: { status: string; mode: string }[] };
        expect(buys.map((b) => `${b.mode} ${b.status}`)).toEqual(["paper confirmed", "paper confirmed"]);
      },
      { timeout: 40_000, interval: 500 },
    );
    // $100 it put in and the $20 of the deposit, which it was the key that spent.
    expect(await ask("get_permissions")).toMatchObject({ bounds: { buyLimit: { remainingUsd: 30 } } });

    // Another strategy is not its own.
    const foreign = await owner<Strategy>("POST", "/api/strategies", {
      name: "Owner's",
      enabled: false,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: (await owner<{ id: string }>("POST", "/api/baskets", { name: "Owner's", chain: "mock", items })).id },
    });
    await refused("set_strategy_enabled", { strategyId: foreign.id, enabled: true }, "not one of them");
    expect(app.store.getStrategy(foreign.id)!.enabled).toBe(false);
  });
});
