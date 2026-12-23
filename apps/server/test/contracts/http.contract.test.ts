import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RouteOptions } from "fastify";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { apiKeyAllowed, buildServer, isReadRequest } from "../../src/api/http.ts";
import { createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { expectContract, sorted } from "./snapshot.ts";

const { routes } = vi.hoisted(() => ({ routes: [] as RouteOptions[] }));
vi.mock("fastify", async (original) => {
  const real = await original<typeof import("fastify")>();
  const make = (options?: Parameters<typeof real.default>[0]) => {
    const server = real.default(options);
    server.addHook("onRoute", (route) => void routes.push(route));
    return server;
  };
  return { ...real, default: Object.assign(make, real.default), fastify: make };
});

type Def = { type: string; checks?: { _zod: { def: { check: string } } }[] };

/**
 * A schema as JSON Schema. What JSON Schema can't say is marked: how many refinements a schema has and where a value is transformed. What
 * they do is left to the tests of the routes.
 */
function shape(schema: unknown, io: "input" | "output"): unknown {
  return z.toJSONSchema(schema as z.ZodType, {
    io,
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      const def = zodSchema._zod.def as unknown as Def;
      const custom = (def.checks ?? []).filter((c) => c._zod.def.check === "custom").length;
      if (custom > 0) jsonSchema["x-refinements"] = custom;
      if (def.type === "transform") jsonSchema["x-transform"] = true;
    },
  });
}

/**
 * The schemas once each, under the first route that uses them: most answers share theirs, and written out at every route they made a file
 * nobody could read.
 */
function describeRoutes() {
  const known = new Map<string, string>();
  const schemas: Record<string, unknown> = {};
  const refer = (at: string, schema: unknown, io: "input" | "output") => {
    if (schema === undefined) return undefined;
    const value = sorted(shape(schema, io));
    const text = JSON.stringify(value);
    if (!known.has(text)) {
      known.set(text, at);
      schemas[at] = value;
    }
    return known.get(text);
  };
  const list = routes
    .flatMap((r) => [r.method].flat().map((method) => ({ method, route: r })))
    .filter(({ method, route }) => method !== "HEAD" && route.url.startsWith("/api/"))
    .map(({ method, route }) => ({ id: `${method} ${route.url}`, method, route }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const described = list.map(({ id, method, route }) => {
    const s = (route.schema ?? {}) as { params?: unknown; querystring?: unknown; body?: unknown; headers?: unknown; response?: Record<string, unknown> };
    return {
      route: id,
      params: refer(`${id} params`, s.params, "input"),
      querystring: refer(`${id} querystring`, s.querystring, "input"),
      headers: refer(`${id} headers`, s.headers, "input"),
      body: refer(`${id} body`, s.body, "input"),
      response: s.response && Object.fromEntries(Object.entries(s.response).map(([code, r]) => [code, refer(`${id} ${code}`, r, "output")])),
      rateLimit: (route.config as { rateLimit?: unknown } | undefined)?.rateLimit,
      bodyLimit: route.bodyLimit,
      // Who may call it: the key scopes (the owner's session passes this check everywhere), and whether it counts as a read.
      keys: (["read", "control", "admin", "full"] as const).filter((scope) => apiKeyAllowed(scope, method, route.url)),
      read: isReadRequest(method, route.url),
    };
  });
  return { routes: described, schemas };
}

it("the HTTP API: paths, methods, schemas, limits and key scopes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "diversify-contract-"));
  const app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  const server = await buildServer(app);
  try {
    await server.ready();
    const contract = describeRoutes();
    expect(contract.routes.length).toBeGreaterThan(100);
    expectContract("http", contract);
  } finally {
    await server.close();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
