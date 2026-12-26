import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders, type Server } from "node:http";
import { connect as connectTo, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Client, StreamableHTTPClientTransport, type ClientOptions } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HTTP_LIMITS, McpHttpServer, Slots } from "../src/http.ts";
import { DEFAULT_HTTP_PORT, parseMode, type HttpOptions } from "../src/options.ts";
import { createTools } from "../src/tools.ts";
import { overviewFixture } from "./helpers.ts";

// The real program as a process of its own: seconds, more when the computer is busy.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const VERSIONS: [string, ClientOptions, string][] = [
  ["a client from before 2026", {}, "2025-11-25"],
  ["a current client", { versionNegotiation: { mode: "auto" } }, "2026-07-28"],
];
const KEYS: Record<string, string> = { READKEYabc123def456: "read", ADMINKEYabc123def456: "admin", CONTROLKEYabc123: "control" };
const READ = "READKEYabc123def456";
const ADMIN = "ADMINKEYabc123def456";
const CONTROL = "CONTROLKEYabc123";

/** An engine that knows a few keys. `hold` keeps the answer of a path until it is let go. */
const seen: { method: string; url: string; key: string | undefined; cookie: string | undefined }[] = [];
/** The User-Agent of each of them. */
const agents: (string | undefined)[] = [];
const held = new Map<string, Promise<void>>();
function hold(path: string): () => void {
  let go!: () => void;
  held.set(path, new Promise((r) => (go = r)));
  return () => {
    held.delete(path);
    go();
  };
}
const whoami = (scope: string) => ({
  kind: "apikey",
  scope,
  permissions: { read: true, control: scope !== "read", manageStrategies: scope === "admin", trade: scope === "admin", transfer: false, withdraw: false },
  vaultUnlocked: true,
  tradingMode: "paper",
  killSwitch: false,
});
const engine: Server = createServer(async (req, res) => {
  const key = req.headers.authorization?.replace("Bearer ", "");
  seen.push({ method: req.method!, url: req.url!, key, cookie: req.headers.cookie });
  agents.push(req.headers["user-agent"]);
  const answer = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const scope = key && KEYS[key];
  if (!scope) return answer(401, { error: "unauthorized", message: "Sign in required" });
  await held.get(req.url!);
  if (req.url === "/api/whoami") return answer(200, whoami(scope));
  if (req.url === "/api/overview") return answer(200, overviewFixture);
  if (req.url === "/api/settings/kill-switch") return answer(200, { on: true });
  if (req.url === "/api/strategies") return answer(409, { error: "state", message: `upstream said ${req.headers.authorization}` });
  answer(404, { error: "not_found", message: "no route" });
});

interface Running {
  child: ChildProcess;
  url: URL;
  log: () => string;
}
const children: ChildProcess[] = [];
const engineUrl = () => `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;

/** Runs the program with these arguments until it says where it listens, or ends. */
async function run(args: string[], env: Record<string, string> = {}): Promise<Running & { code: number | null }> {
  const child = spawn(process.execPath, [MAIN, ...args], { env: { PATH: process.env.PATH ?? "", DIVERSIFY_URL: engineUrl(), ...env } });
  children.push(child);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const ready = new Promise<void>((done) =>
    child.stderr.on("data", (d) => {
      out += d;
      if (/ready at /.test(out)) done();
    }),
  );
  await Promise.race([ready, once(child, "exit")]);
  return { child, url: new URL(/ready at (\S+),/.exec(out)?.[1] ?? "http://none"), log: () => out, code: child.exitCode };
}

/** The same server inside the test, for what doesn't need a process: only what runs here counts as covered. */
let inside: McpHttpServer;
let server: Pick<Running, "url">;
beforeAll(async () => {
  engine.listen(0, "127.0.0.1");
  await once(engine, "listening");
  inside = new McpHttpServer(engineUrl(), parseMode(["--http", "127.0.0.1:0"]) as HttpOptions);
  server = { url: new URL(await inside.listen()) };
});
afterAll(async () => {
  await inside.close();
  for (const child of children) child.kill("SIGKILL");
  engine.close();
  engine.closeAllConnections();
});

async function connect(key: string, options: ClientOptions = {}, to: Pick<Running, "url"> = server): Promise<Client> {
  const client = new Client({ name: "test", version: "0" }, options);
  await client.connect(new StreamableHTTPClientTransport(to.url, { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  return client;
}

interface Raw {
  headers?: OutgoingHttpHeaders;
  body?: string;
  method?: string;
  path?: string;
  to?: Pick<Running, "url">;
}
function post(o: Raw) {
  const { url } = o.to ?? server;
  return request({
    host: url.hostname,
    port: url.port,
    path: o.path ?? "/mcp",
    method: o.method ?? "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...o.headers },
  });
}
/** One raw request: what no client library would send. */
async function raw(o: Raw = {}) {
  const req = post(o);
  req.end(o.body ?? JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }));
  const [res] = (await once(req, "response")) as [IncomingMessage];
  let text = "";
  for await (const chunk of res) text += chunk;
  return { status: res.statusCode, headers: res.headers, text };
}
const auth = (key: string) => ({ authorization: `Bearer ${key}` });
const named = (scope: "read" | "admin") =>
  createTools()
    .filter((t) => (scope === "read" ? t.scope === "read" : t.scope !== "full"))
    .map((t) => t.name)
    .sort();

describe("MCP over HTTP", () => {
  it.each(VERSIONS)("%s connects, lists the key's tools, calls one and reads the guide", async (_who, options, version) => {
    const client = await connect(READ, options);
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(named("read"));
    expect((await client.callTool({ name: "get_overview", arguments: {} })).structuredContent).toMatchObject({ tradingMode: "paper" });
    expect((await client.callTool({ name: "get_overview", arguments: { verbose: true } })).structuredContent).toMatchObject({
      error: { code: "invalid_arguments" },
    });
    expect((await client.readResource({ uri: "diversify://guide" })).contents).toHaveLength(1);
    await client.close();
  });

  it.each(VERSIONS)("two keys at once, %s: each has its own tools, and each call goes out with its own key", async (_who, options) => {
    const [reader, admin] = await Promise.all([connect(READ, options), connect(ADMIN, options)]);
    seen.length = 0;
    const [a, b, ra, rb] = await Promise.all([
      reader.listTools(),
      admin.listTools(),
      reader.callTool({ name: "get_permissions", arguments: {} }),
      admin.callTool({ name: "get_permissions", arguments: {} }),
    ]);
    expect(a.tools.map((t) => t.name).sort()).toEqual(named("read"));
    expect(b.tools.map((t) => t.name).sort()).toEqual(named("admin"));
    expect(ra.structuredContent).toMatchObject({ scope: "read" });
    expect(rb.structuredContent).toMatchObject({ scope: "admin" });
    expect(new Set(seen.map((s) => s.key))).toEqual(new Set([READ, ADMIN]));
    // What the admin key's calls did changed nothing for the reader.
    expect((await reader.listTools()).tools.map((t) => t.name).sort()).toEqual(named("read"));
    await expect(reader.callTool({ name: "emergency_stop", arguments: { reason: "x" } })).rejects.toThrow(/disabled|not found/i);
    await Promise.all([reader.close(), admin.close()]);
  });

  it("no key, another scheme, or a key the engine does not know: 401, and the process's own key is never used", async () => {
    seen.length = 0;
    for (const headers of [{}, { authorization: "Basic abc" }, { authorization: "Bearer " }, { cookie: "diversify_session=owner" }]) {
      const none = await raw({ headers });
      expect(none.status).toBe(401);
      expect(none.headers["www-authenticate"]).toMatch(/^Bearer realm="diversify"/);
      expect(none.text).toContain("Authorization: Bearer");
    }
    expect(seen).toEqual([]);
    const bad = await raw({ headers: { ...auth("NOTAKEYabc123"), cookie: "diversify_session=owner" } });
    expect(bad.status).toBe(401);
    expect(bad.headers["www-authenticate"]).toContain('error="invalid_token"');
    expect(bad.text).not.toContain("NOTAKEY");
    expect(seen).toEqual([{ method: "GET", url: "/api/whoami", key: "NOTAKEYabc123", cookie: undefined }]);
    await expect(connect("NOTAKEYabc123")).rejects.toThrow();
  });

  it("a page of another site, or this machine under another name: 403 before the key is looked at", async () => {
    for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { host: "evil.example" }, { host: "evil.example:8788" }])
      expect((await raw({ headers: { ...auth(READ), ...headers } })).status, JSON.stringify(headers)).toBe(403);
    expect((await raw({ headers: { ...auth(READ), origin: "http://localhost:3000", host: "localhost" } })).status).toBe(200);
  });

  it("anything but a POST to /mcp is not served", async () => {
    expect((await raw({ headers: auth(READ), path: "/" })).status).toBe(404);
    for (const method of ["GET", "DELETE"]) expect((await raw({ headers: auth(READ), method, body: "" })).status).toBe(405);
  });

  it("a body that is too large, declared or not, and one that is no JSON", async () => {
    const big = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { x: "x".repeat(HTTP_LIMITS.bodyBytes) } });
    expect((await raw({ headers: { ...auth(READ), "content-length": big.length }, body: big })).status).toBe(413);
    expect((await raw({ headers: { ...auth(READ), "transfer-encoding": "chunked" }, body: big })).status).toBe(413);
    expect((await raw({ headers: auth(READ), body: "{" })).status).toBe(400);
  });

  it("one key's calls at once are bounded; another key and the emergency stop still get through", async () => {
    const [one, other] = await Promise.all([connect(CONTROL), connect(READ)]);
    const letGo = hold("/api/overview");
    const waiting = Array.from({ length: HTTP_LIMITS.calls.perKey }, () => one.callTool({ name: "get_overview", arguments: {} }));
    await vi.waitFor(() => expect(seen.filter((s) => s.url === "/api/overview" && s.key === CONTROL)).toHaveLength(HTTP_LIMITS.calls.perKey), 10_000);
    const full = await raw({ headers: auth(CONTROL) });
    expect(full.status).toBe(429);
    expect(full.headers["retry-after"]).toBeDefined();
    expect((await other.listTools()).tools.length).toBeGreaterThan(0);
    expect((await one.callTool({ name: "emergency_stop", arguments: { reason: "test" } })).isError).toBeFalsy();
    letGo();
    for (const r of await Promise.all(waiting)) expect(r.structuredContent).toMatchObject({ tradingMode: "paper" });
    expect((await raw({ headers: auth(CONTROL) })).status).toBe(200);
  });

  const call = (name: string, args: Record<string, unknown>, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const fund = call("fund_strategy", { strategyId: "s1", asset: "native", amount: "5" });
  const stop = call("emergency_stop", { reason: "x" });
  const posts = () => seen.filter((s) => s.method === "POST").map((s) => s.url);

  it("a client that hung up before its call began gets nothing done; an emergency stop goes through all the same", async () => {
    for (const [body, sent] of [
      [fund, []],
      [stop, ["/api/settings/kill-switch"]],
    ] as const) {
      const letGo = hold("/api/whoami");
      seen.length = 0;
      const req = post({ headers: auth(ADMIN) });
      req.on("error", () => {});
      req.end(JSON.stringify(body));
      await vi.waitFor(() => expect(seen).toHaveLength(1), 10_000);
      req.destroy();
      await new Promise((r) => setTimeout(r, 200));
      letGo();
      if (sent.length > 0) await vi.waitFor(() => expect(posts()).toEqual(sent), 10_000);
      await new Promise((r) => setTimeout(r, 300));
      expect(posts()).toEqual(sent);
    }
    // The same request from a client that waits does write.
    seen.length = 0;
    await raw({ headers: auth(ADMIN), body: JSON.stringify(fund) });
    expect(posts()).toEqual(["/api/strategies/s1/fund"]);
  });

  it("connections that send no whole request keep nobody out: neither half a header nor half a body", async () => {
    const own = await run(["--http", "0"]);
    const port = Number(own.url.port);
    const halves = [
      "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\n",
      `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${CONTROL}\r\nContent-Length: 500\r\n\r\n{`,
    ];
    for (const half of halves) {
      const sockets = await Promise.all(
        Array.from({ length: 400 }, async () => {
          const socket = connectTo(port, "127.0.0.1");
          socket.on("error", () => {});
          socket.write(half);
          await Promise.race([once(socket, "connect"), once(socket, "close")]);
          return socket;
        }),
      );
      await new Promise((r) => setTimeout(r, 300));
      const at = Date.now();
      for (const key of [CONTROL, ADMIN]) {
        const answer = await raw({ to: own, headers: auth(key), body: JSON.stringify(stop) });
        expect(answer.status).toBe(200);
        expect(answer.text).toContain("killSwitch");
      }
      expect(Date.now() - at).toBeLessThan(HTTP_LIMITS.headersMs);
      // What never comes to an end is not kept: the last one goes with the time for a request.
      const last = sockets.at(-1)!;
      if (!last.destroyed) await once(last.resume(), "close");
      expect(Date.now() - at).toBeLessThan(HTTP_LIMITS.requestMs + 3_000);
      for (const socket of sockets) socket.destroy();
    }
  }, 40_000);

  it("a batch that can never be served is refused as such: more than one key's places, or a stream beside other calls", async () => {
    seen.length = 0;
    const many = Array.from({ length: HTTP_LIMITS.calls.perKey + 1 }, (_, i) => call("get_overview", {}, i + 1));
    const listen = { jsonrpc: "2.0", id: 9, method: "subscriptions/listen", params: {} };
    for (const body of [many, [listen, fund], [fund, listen]]) {
      const refused = await raw({ headers: auth(ADMIN), body: JSON.stringify(body) });
      expect(refused.status).toBe(400);
      expect(refused.text).toMatch(/batch/i);
    }
    expect(seen).toEqual([]);
  });

  it("no key in an answer or in the log", async () => {
    // A key in its environment is never lent to a client.
    const own = await run(["--http", "127.0.0.1:0"], { DIVERSIFY_API_KEY: ADMIN });
    expect((await raw({ to: own })).status).toBe(401);
    const client = await connect(ADMIN, {}, own);
    const quoted = await client.callTool({ name: "list_strategies", arguments: {} });
    expect(JSON.stringify(quoted)).toContain("[redacted]");
    const resource = await client.readResource({ uri: "diversify://strategies" }).catch((e: Error) => e.message);
    expect(JSON.stringify([quoted, resource])).not.toMatch(/KEYabc/);
    expect(own.log()).not.toMatch(/KEYabc/);
    expect(own.log()).toContain("not used over HTTP");
  });
});

describe("stopping", () => {
  it.each(VERSIONS)("%s: a write at work is finished, its client gone or not, and nothing new is taken", async (_who, options) => {
    for (const gone of [false, true]) {
      const own = await run(["--http", "0"]);
      const client = await connect(CONTROL, options, own);
      const letGo = hold("/api/settings/kill-switch");
      seen.length = 0;
      const answer = client.callTool({ name: "emergency_stop", arguments: { reason: "x" } }).catch(() => null);
      await vi.waitFor(() => expect(seen.filter((s) => s.url === "/api/settings/kill-switch")).toHaveLength(1), 10_000);
      if (gone) await client.close();
      const ended = once(own.child, "exit");
      own.child.kill("SIGTERM");
      await vi.waitFor(() => expect(own.log()).toContain("stopping"), 10_000);
      await expect(raw({ headers: auth(CONTROL), to: own })).rejects.toThrow(/ECONNREFUSED/);
      await new Promise((r) => setTimeout(r, 300));
      expect(own.child.exitCode).toBeNull();
      letGo();
      if (!gone) expect((await answer)?.structuredContent).toMatchObject({ killSwitch: true });
      expect(await ended).toEqual([0, null]);
    }
  });

  it("does not wait for an open stream, which holds none of the places for calls", async () => {
    const own = await run(["--http", "0"]);
    const client = await connect(READ, VERSIONS[1]![1], own);
    for (let i = 0; i < HTTP_LIMITS.streams.perKey; i++) await client.listen({ toolsListChanged: true });
    await expect(client.listen({ toolsListChanged: true })).rejects.toThrow();
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    const ended = once(own.child, "exit");
    own.child.kill("SIGTERM");
    expect(await ended).toEqual([0, null]);
  });
});

describe("the engine is not there", () => {
  it("a client still connects and sees read tools; a call says what is wrong", async () => {
    const own = await run(["--http", "0"], { DIVERSIFY_URL: "http://127.0.0.1:9" });
    const client = await connect(CONTROL, {}, own);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(named("read"));
    const stop = await client.callTool({ name: "emergency_stop", arguments: { reason: "x" } });
    expect(stop.structuredContent).toMatchObject({ error: { kind: "network", retryable: true } });
  });
});

describe("the command line", () => {
  it("reads where to listen and under which names", () => {
    const at = (...argv: string[]) => parseMode(argv) as HttpOptions;
    expect(parseMode([])).toEqual({ kind: "stdio" });
    expect(parseMode(["-h"])).toEqual({ kind: "help" });
    expect(at("--http")).toMatchObject({ kind: "http", host: "127.0.0.1", port: DEFAULT_HTTP_PORT, remote: false });
    expect(at("--http", "9000")).toMatchObject({ host: "127.0.0.1", port: 9000 });
    expect(at("--http", "[::1]:9000")).toMatchObject({ host: "[::1]", port: 9000, remote: false });
    expect(at("--http", "LocalHost", "--allow-host", "Box.lan").hostnames).toEqual(["localhost", "127.0.0.1", "[::1]", "box.lan"]);
    // Every address of the machine is nobody's name for it.
    expect(at("--http", "0.0.0.0", "--allow-remote")).toMatchObject({ remote: true, hostnames: ["localhost", "127.0.0.1", "[::1]"] });
    for (const wrong of [["--http", "127.0.0.1:70000"], ["--http", "a b"], ["--http", "10.0.0.5"], ["--allow-host", "x"], ["--nope"]])
      expect(() => parseMode(wrong), wrong.join(" ")).toThrow();
  });

  it("refuses an address others can reach unless told so, and then warns", async () => {
    const refused = await run(["--http", "0.0.0.0:0"]);
    expect(refused.log()).toContain("--allow-remote");
    expect(refused.child.exitCode).toBe(1);
    const open = await run(["--http", "0.0.0.0:0", "--allow-remote", "--allow-host", "Box.lan"]);
    expect(open.log()).toContain("WARNING");
    const to = { ...open, url: new URL(open.url.href.replace("0.0.0.0", "127.0.0.1")) };
    expect((await raw({ to, headers: { ...auth(READ), host: "box.lan:8788" } })).status).toBe(200);
    expect((await raw({ to, headers: { ...auth(READ), host: "0.0.0.0" } })).status).toBe(403);
  });

  it.each([["--http", "nonsense:port"], ["--htpp"], ["--allow-remote"]])("refuses %s", async (...args) => {
    const r = await run(args.filter((a) => typeof a === "string"));
    expect(r.child.exitCode).toBe(1);
    expect(r.log()).toMatch(/^diversify-mcp: /);
  });
});

describe("places for work at once", () => {
  it("counts per key and in all, and gives back what was taken", () => {
    const slots = new Slots({ total: 5, perKey: 3 });
    const a = slots.take("a", 3)!;
    expect(slots.take("a")).toBeNull();
    const b = slots.take("b", 2)!;
    expect(slots.take("c")).toBeNull();
    a();
    expect(slots.take("c", 4)).toBeNull();
    expect(slots.take("c", 3)).not.toBeNull();
    b();
    expect(slots.take("a", 2)).not.toBeNull();
  });
});

describe("how the MCP server names itself to the engine", () => {
  const named = expect.stringMatching(/^diversify-mcp\/\d+\.\d+\.\d+$/);

  it("over HTTP", async () => {
    const before = seen.length;
    const named0 = agents.length;
    const client = new Client({ name: "test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(server.url, { requestInit: { headers: { authorization: `Bearer ${READ}` } } }));
    await client.callTool({ name: "get_permissions", arguments: {} });
    await client.close();
    expect(seen.length).toBeGreaterThan(before);
    for (const agent of agents.slice(named0)) expect(agent).toEqual(named);
  });

  it("over stdio", async () => {
    const before = seen.length;
    const named0 = agents.length;
    const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH ?? "", DIVERSIFY_URL: engineUrl(), DIVERSIFY_API_KEY: READ } });
    children.push(child);
    let log = "";
    await new Promise<void>((done) =>
      child.stderr.on("data", (d) => {
        log += d;
        if (/ready, talking to /.test(log)) done();
      }),
    );
    expect(seen.slice(before).map((c) => c.url)).toEqual(["/api/whoami"]);
    expect(agents.slice(named0)).toEqual([named]);
    child.kill();
  });
});
