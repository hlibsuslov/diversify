/**
 * The dev mock (src/dev/mock.ts) is written by hand and drifts from the server over time; end-to-end tests against a
 * drifted mock test an API that does not exist. Every mock answer must encode with the schema the server declares for
 * that route, the way the server serializes its own responses (`z.safeEncode`, see @fastify/type-provider-zod), and
 * must carry nothing the server would drop on the way out.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ActivityFeedPage,
  type AddressBookEntry,
  type Basket,
  ErrorBody,
  type Execution,
  type Strategy,
  type Token,
  type Wallet,
} from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { ROUTES, type Seed } from "./api-contract.ts";
import { loadMock, type MockCall, unloadMock } from "./mock-api.ts";

const WEB = join(import.meta.dirname, "..");
const SERVER_API = join(WEB, "../server/src/api");

/** First-load flags the mock understands (see the comment at the top of src/dev/mock.ts). */
const FLAGS = [
  "signin",
  "setup",
  "vault-new",
  "vault-locked",
  "live",
  "kill",
  "empty",
  "error",
  "bulk",
  "noseed",
  "unbacked",
  "passkeys",
  "strategies-2",
  "tg-active",
  "tg-error",
  "tg-waiting",
  "proposal",
  "lanes-off",
  "errors",
];

/** The routes the mock registers, read from its source: every `route("GET", "/path", ...)` call. */
function mockRoutes(): string[] {
  const source = readFileSync(join(WEB, "src/dev/mock.ts"), "utf8");
  return [...source.matchAll(/\broute\(\s*"([A-Z]+)",\s*"([^"]+)"/g)].map(([, method, path]) => `${method} ${path}`);
}

/** The expression after `200:` up to the comma or bracket that closes it, with whitespace collapsed. */
function expressionAt(source: string, start: number): string {
  let depth = 0;
  let end = start;
  for (; end < source.length; end++) {
    const c = source[end];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) break;
      depth--;
    } else if (c === "," && depth === 0) break;
  }
  return source.slice(start, end).replace(/\s+/g, " ").trim();
}

/** Every route the server registers ("POST /api/vault/init") with its declared 200 response schema, read from its source. */
function serverRoutes(): Map<string, string | null> {
  const routes = new Map<string, string | null>();
  for (const file of readdirSync(SERVER_API).filter((f) => f.endsWith(".ts"))) {
    const source = readFileSync(join(SERVER_API, file), "utf8");
    const calls = [...source.matchAll(/\br\.(get|post|put|patch|delete)\(\s*"([^"]+)"/g)];
    calls.forEach((call, i) => {
      const end = calls[i + 1]?.index ?? source.length;
      const body = source.slice(call.index, end);
      const response = body.indexOf("response:");
      const ok = response < 0 ? -1 : body.indexOf("200:", response);
      routes.set(`${call[1]!.toUpperCase()} ${call[2]}`, ok < 0 ? null : expressionAt(body, ok + "200:".length));
    });
  }
  return routes;
}

/** Fails with the schema's own message when the body does not encode, and when it holds fields the server would strip. */
function expectEncodes(schema: z.ZodType, body: unknown, label: string) {
  const result = z.safeEncode(schema, body as never);
  if (!result.success) expect.fail(`${label}: the mock's answer does not match the API schema\n${z.prettifyError(result.error)}`);
  // What the server would actually send. Anything else in the mock's answer is something the real panel never receives.
  expect(body, `${label}: the mock sends fields the server does not`).toStrictEqual(JSON.parse(JSON.stringify(result.data)));
}

async function readSeed(call: MockCall): Promise<Seed> {
  const get = async <T>(path: string): Promise<T> => {
    const res = await call("GET", path);
    expect(res.status, `GET ${path}`).toBe(200);
    return res.body as T;
  };
  return {
    wallets: await get<Wallet[]>("/wallets"),
    strategies: await get<Strategy[]>("/strategies"),
    baskets: await get<Basket[]>("/baskets"),
    book: await get<AddressBookEntry[]>("/address-book"),
    executions: (await get<{ items: Execution[] }>("/executions?limit=500")).items,
    tokens: (await get<{ items: Token[] }>("/tokens?limit=500")).items,
    feed: await get<ActivityFeedPage>("/activity/feed?limit=500"),
  };
}

afterEach(unloadMock);

describe("route map", () => {
  it("covers every route the mock answers, and only those", () => {
    expect(mockRoutes().sort()).toEqual(Object.keys(ROUTES).sort());
  });

  it("declares what the server declares for each route", () => {
    const server = serverRoutes();
    for (const [route, contract] of Object.entries(ROUTES)) {
      const [method, path] = route.split(" ");
      for (const serverRoute of contract.server ?? [`${method} /api${path}`]) {
        if (contract.unbuilt && !server.has(serverRoute)) continue;
        expect(server.has(serverRoute), `${serverRoute} is not a server route (mock route ${route})`).toBe(true);
        expect(server.get(serverRoute), `200 response schema of ${serverRoute}`).toBe(contract.declared);
      }
    }
  });
});

describe("mock answers match the API schemas", () => {
  it.each(Object.entries(ROUTES))("%s", async (route, contract) => {
    const method = route.split(" ")[0]!;
    const call = await loadMock(contract.flags ?? []);
    const samples = await contract.samples(await readSeed(call), call);
    expect(samples.length, "at least one request to send").toBeGreaterThan(0);
    for (const { path, body } of samples) {
      const label = `${method} ${path}`;
      if (contract.input) contract.input.parse(body);
      const res = await call(method, path, body);
      if (contract.refuses) {
        expect(res.status, label).toBeGreaterThanOrEqual(400);
        expectEncodes(ErrorBody, res.body, label);
      } else {
        expect(res.status, `${label}: ${JSON.stringify(res.body)}`).toBe(200);
        expectEncodes(contract.schema, res.body, label);
      }
    }
  });
});

describe.each(FLAGS)("?mock=%s", (flag) => {
  const reads = Object.entries(ROUTES).filter(([route, contract]) => route.startsWith("GET ") && !route.includes(":") && !contract.refuses);

  it.each(reads)("%s", async (route, contract) => {
    const path = route.slice("GET ".length) + (contract.read ?? "");
    const call = await loadMock([flag]);
    const res = await call("GET", path);
    if (res.status === 500 && flag === "error") expectEncodes(ErrorBody, res.body, route);
    else {
      expect(res.status, route).toBe(200);
      expectEncodes(contract.schema, res.body, route);
    }
  });
});
