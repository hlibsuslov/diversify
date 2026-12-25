import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DOOR_HEADER, HOSTED_CLIENTS } from "@diversify/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_LIMITS, McpHttpServer } from "../src/http.ts";
import { OAUTH_LIMITS } from "../src/oauth.ts";
import { type HttpOptions, parseMode } from "../src/options.ts";
import { overviewFixture } from "./helpers.ts";

const HOST = "mcp.example.com";
const KEY = `acr_${"k".repeat(32)}`;
const [CHATGPT, CLAUDE] = HOSTED_CLIENTS as [(typeof HOSTED_CLIENTS)[number], (typeof HOSTED_CLIENTS)[number]];
const DAY = 86_400_000;
const newCode = () => randomBytes(32).toString("base64url");

/** An engine that trades each code once, for its app alone, and knows one key. */
let codes: Map<string, string>;
let up = true;
const seen: { url: string; door: unknown; body: string }[] = [];
const engine: Server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  seen.push({ url: req.url!, door: req.headers[DOOR_HEADER], body });
  if (!up) return void req.socket.destroy();
  const answer = (status: number, json: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  };
  if (req.url === "/api/auth/device/token") {
    const { deviceCode, client } = JSON.parse(body) as { deviceCode: string; client: string };
    if (codes.get(deviceCode) !== client) return answer(200, { status: "expired" });
    codes.delete(deviceCode);
    const expiresAt = new Date(Date.now() + 30 * DAY).toISOString();
    return answer(200, { status: "approved_key", key: KEY, keyId: "k1", name: "Chat", scope: "read", expiresAt });
  }
  if (req.headers.authorization !== `Bearer ${KEY}`) return answer(401, { error: "unauthorized", message: "Sign in required" });
  if (req.url === "/api/overview") return answer(200, overviewFixture);
  answer(200, {
    kind: "apikey",
    scope: "read",
    permissions: { read: true, control: false, manageStrategies: false, trade: false, transfer: false, withdraw: false },
    vaultUnlocked: true,
    tradingMode: "paper",
    killSwitch: false,
  });
});

let door: McpHttpServer;
let port: number;
let log: string;
const options = (...args: string[]) => parseMode(["--http", "127.0.0.1:0", ...args]) as HttpOptions;
const engineUrl = () => `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}
function ask(method: string, path: string, o: { headers?: Record<string, string>; body?: string; port?: number } = {}): Promise<Answer> {
  return new Promise((done, failed) => {
    const req = request({ host: "127.0.0.1", port: o.port ?? port, method, path, headers: { host: HOST, ...o.headers } }, async (res) => {
      let body = "";
      for await (const chunk of res) body += chunk;
      done({ status: res.statusCode!, headers: res.headers, body });
    });
    req.on("error", failed);
    req.end(o.body);
  });
}
const form = { "content-type": "application/x-www-form-urlencoded" };
const verifier = randomBytes(32).toString("base64url");
const request_ = (over: Record<string, string | null> = {}, app = CHATGPT) => {
  const all: Record<string, string | null> = {
    response_type: "code",
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: `https://${HOST}/mcp`,
    state: "s/1&2",
    scope: "diversify",
    ...over,
  };
  return `/oauth/authorize?${new URLSearchParams(Object.entries(all).filter((e): e is [string, string] => e[1] !== null))}`;
};
const paste = (code: string, path = request_()) => ask("POST", path, { headers: form, body: new URLSearchParams({ code }).toString() });
const exchange = (code: string, over: Record<string, string> = {}, headers: Record<string, string> = form) =>
  ask("POST", "/oauth/token", {
    headers,
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: CHATGPT.clientId,
      redirect_uri: CHATGPT.redirectUri,
      code_verifier: verifier,
      resource: `https://${HOST}/mcp`,
      ...over,
    }).toString(),
  });
const invited = (client = "chatgpt") => {
  const code = newCode();
  codes.set(code, client);
  return code;
};
/** What the app is sent back with. */
const back = (answer: Answer) => {
  expect(answer.status).toBe(303);
  const to = new URL(answer.headers.location!);
  return { page: to.origin + to.pathname, ...Object.fromEntries(to.searchParams) } as Record<string, string>;
};
const signedIn = async () => back(await paste(invited())).code!;
const mcp = (method: string, key: string | null, params: object = {}, extra: Record<string, string> = {}) =>
  ask("POST", "/mcp", {
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key && { authorization: `Bearer ${key}` }), ...extra },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

beforeAll(async () => {
  engine.listen(0, "127.0.0.1");
  await once(engine, "listening");
});
afterAll(() => {
  engine.close();
  engine.closeAllConnections();
});
beforeEach(async () => {
  codes = new Map();
  up = true;
  seen.length = 0;
  log = "";
  vi.spyOn(process.stderr, "write").mockImplementation((line) => {
    log += String(line);
    return true;
  });
  door = new McpHttpServer(engineUrl(), options("--door", HOST));
  port = Number(new URL(await door.listen()).port);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await door.close();
});

describe("an app that signs in", () => {
  it("finds its way from a 401 to a key, and uses it", async () => {
    const first = await mcp("tools/list", null);
    expect(first.status).toBe(401);
    const metadata = /resource_metadata="([^"]+)"/.exec(first.headers["www-authenticate"]!)![1]!;
    expect(metadata).toBe(`https://${HOST}/.well-known/oauth-protected-resource/mcp`);
    const resource = JSON.parse((await ask("GET", new URL(metadata).pathname)).body);
    expect(resource).toMatchObject({ resource: `https://${HOST}/mcp`, authorization_servers: [`https://${HOST}`] });
    const server = JSON.parse((await ask("GET", "/.well-known/oauth-authorization-server")).body);
    expect(server).toMatchObject({
      issuer: `https://${HOST}`,
      authorization_endpoint: `https://${HOST}/oauth/authorize`,
      token_endpoint: `https://${HOST}/oauth/token`,
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(server).not.toHaveProperty("registration_endpoint");

    expect((await ask("GET", request_())).body).toContain("Connect ChatGPT to diversify");
    const invite = invited();
    // As people paste it.
    const answer = back(await paste(`  ${invite}\n`));
    expect(answer).toMatchObject({ page: CHATGPT.redirectUri, state: "s/1&2", iss: `https://${HOST}`, code: expect.stringMatching(/^[\w-]{43}$/) });
    const token = await exchange(answer.code!);
    expect(token.headers["cache-control"]).toBe("no-store");
    const given = JSON.parse(token.body);
    expect(given).toMatchObject({ access_token: KEY, token_type: "Bearer", scope: "diversify" });
    expect(Math.abs(given.expires_in - 30 * 86_400)).toBeLessThan(5);

    const tools = await mcp("tools/list", KEY);
    expect(tools.body).toContain("get_overview");
    expect(tools.body).not.toContain("emergency_stop");
    expect((await mcp("tools/call", KEY, { name: "get_overview", arguments: {} })).status).toBe(200);
    // The engine knew every time that it was the door asking.
    expect(seen.every((s) => s.door === "1")).toBe(true);
    for (const secret of [KEY, invite, answer.code!, verifier]) expect(log).not.toContain(secret);
  });

  it("is Claude just as well, and a code for one app is none for the other", async () => {
    const code = invited("claude");
    expect((await paste(code)).status).toBe(400);
    expect(back(await paste(code, request_({}, CLAUDE))).page).toBe(CLAUDE.redirectUri);
  });
});

describe("the page", () => {
  it("is plain, says nothing of the request, and can't be framed", async () => {
    const { headers, body } = await ask("GET", request_({ state: "<script>x</script>" }));
    expect(headers["content-security-policy"]).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
    const style = /<style>([\s\S]*)<\/style>/.exec(body)![1]!;
    expect(headers["content-security-policy"]).toContain(createHash("sha256").update(style).digest("base64"));
    expect(headers["cache-control"]).toBe("no-store");
    expect(body).not.toContain("script");
  });

  it.each([
    ["another page of the app", { redirect_uri: "https://chatgpt.com/elsewhere" }],
    ["a page of somebody else", { redirect_uri: "https://evil.example/cb" }],
    ["the page of the other app", { redirect_uri: CLAUDE.redirectUri }],
    ["an unknown app", { client_id: "https://evil.example/client.json" }],
    ["no app", { client_id: null }],
  ])("sends nobody to %s", async (_, over) => {
    for (const method of ["GET", "POST"]) {
      const answer = await ask(method, request_(over), { headers: form, body: method === "POST" ? `code=${invited()}` : undefined });
      expect(answer.status).toBe(400);
      expect(answer.headers.location).toBeUndefined();
    }
    expect(codes.size).toBe(1);
    expect(log).toMatch(/not known here/);
  });

  it("refuses an address given twice", async () => {
    expect((await ask("GET", `${request_()}&redirect_uri=https%3A%2F%2Fevil.example`)).status).toBe(400);
  });

  it.each([
    ["unsupported_response_type", { response_type: "token" }],
    ["invalid_request", { code_challenge: null }],
    ["invalid_request", { code_challenge_method: "plain" }],
    ["invalid_target", { resource: "https://other.example/mcp" }],
  ])("tells the app of %s at its own page", async (error, over) => {
    const code = invited();
    expect(back(await paste(code, request_(over)))).toMatchObject({ page: CHATGPT.redirectUri, error, state: "s/1&2", iss: `https://${HOST}` });
    expect(codes.has(code)).toBe(true);
  });

  it("asks again after a wrong or used code, and never sends the engine what can't be one", async () => {
    const wrong = await paste(newCode());
    expect([wrong.status, wrong.body]).toEqual([400, expect.stringContaining("wrong, was used already or has expired")]);
    const code = invited();
    back(await paste(code));
    expect((await paste(code, request_({ code_challenge: newCode() }))).status).toBe(400);
    seen.length = 0;
    expect((await paste("<b>hello</b>")).body).not.toContain("hello");
    expect(seen).toEqual([]);
  });

  it("gives a form sent twice the same answer", async () => {
    const code = invited();
    const [a, b] = (await Promise.all([paste(code), paste(code)])).map(back);
    expect(a!.code).toBe(b!.code);
    expect(back(await paste(code)).code).toBe(a!.code);
    expect((await exchange(a!.code!)).status).toBe(200);
  });

  it("keeps a flood of guesses from the engine, for a second, and big forms out", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    for (let i = 0; i < OAUTH_LIMITS.triesPerSecond; i++) await paste(newCode());
    seen.length = 0;
    const code = invited();
    expect((await paste(code)).status).toBe(429);
    expect(seen).toEqual([]);
    vi.setSystemTime(Date.now() + 1_001);
    back(await paste(code));
    expect((await paste("x".repeat(OAUTH_LIMITS.formBytes))).status).toBe(413);
  });
});

describe("the token", () => {
  it.each([
    ["a wrong verifier", { code_verifier: newCode() }],
    ["another app", { client_id: CLAUDE.clientId }],
    ["another page", { redirect_uri: CLAUDE.redirectUri }],
  ])("isn't given for %s, nor afterwards for the right answer", async (_, over) => {
    const code = await signedIn();
    expect(JSON.parse((await exchange(code, over)).body).error).toBe("invalid_grant");
    expect(JSON.parse((await exchange(code)).body).error).toBe("invalid_grant");
  });

  it("is given once, within a minute", async () => {
    const first = await signedIn();
    expect((await exchange(first)).status).toBe(200);
    expect((await exchange(first)).status).toBe(400);
    const second = await signedIn();
    vi.useFakeTimers({ now: Date.now() + OAUTH_LIMITS.codeMs + 1, toFake: ["Date"] });
    expect(JSON.parse((await exchange(second)).body).error).toBe("invalid_grant");
  });

  it("isn't kept from its app by a stranger's requests", async () => {
    const code = await signedIn();
    for (let i = 0; i < 100; i++) await exchange("x");
    expect((await exchange(code)).status).toBe(200);
  });

  it("wants a form, the right grant and the right resource", async () => {
    const error = async (over: Record<string, string>, headers?: Record<string, string>) => JSON.parse((await exchange("x", over, headers)).body).error;
    expect(await error({}, { "content-type": "application/json" })).toBe("invalid_request");
    expect(await error({ grant_type: "refresh_token" })).toBe("unsupported_grant_type");
    expect(await error({ resource: "https://other.example/mcp" })).toBe("invalid_target");
    expect((await ask("GET", "/oauth/token")).status).toBe(405);
  });
});

describe("the door", () => {
  it("asks the engine about nothing that can't be a key, and reads no body before the engine knows the key", async () => {
    const odd = await mcp("tools/list", "hello");
    expect([odd.status, odd.headers["www-authenticate"]]).toEqual([401, expect.stringContaining("resource_metadata=")]);
    expect(seen).toEqual([]);
    const strange = await ask("POST", "/mcp", {
      headers: { authorization: `Bearer acr_${"x".repeat(32)}`, "content-length": String(HTTP_LIMITS.bodyBytes - 1) },
    }).catch((e: Error) => e);
    expect(strange).toMatchObject({ status: 401 });
  });

  it("stays open to a stop when slow forms fill it", async () => {
    expect((await mcp("tools/list", KEY)).status).toBe(200);
    const slow = Array.from({ length: HTTP_LIMITS.connections.total + 8 }, () => {
      const req = request({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: request_(),
        headers: { host: HOST, ...form, "content-length": "100" },
        agent: false,
      });
      req.on("error", () => {});
      req.write("c");
      return req;
    });
    try {
      await vi.waitFor(async () => expect((await mcp("tools/call", KEY, { name: "emergency_stop", arguments: { reason: "test" } })).status).toBe(200), 3_000);
    } finally {
      for (const req of slow) req.destroy();
    }
  });

  it("takes an app's first calls together, and a key it knows whatever strangers do", async () => {
    const first = await Promise.all(Array.from({ length: 6 }, () => mcp("tools/list", KEY)));
    expect(first.map((a) => a.status)).toEqual(Array(6).fill(200));
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const strangers = await Promise.all(Array.from({ length: 80 }, () => mcp("tools/list", `acr_${randomBytes(24).toString("base64url")}`)));
    expect(new Set(strangers.map((a) => a.status))).toEqual(new Set([401, 429]));
    expect((await mcp("tools/list", KEY)).status).toBe(200);
  });

  it("lets nobody in while the engine is down, but goes on for a key it accepted lately", async () => {
    up = false;
    expect((await mcp("tools/list", KEY)).status).toBe(503);
    expect((await paste(invited())).status).toBe(503);
    up = true;
    expect((await mcp("tools/list", KEY)).status).toBe(200);
    up = false;
    const stop = await mcp("tools/call", KEY, { name: "emergency_stop", arguments: { reason: "test" } });
    expect(stop.status).toBe(200);
    expect(seen.some((s) => s.url === "/api/settings/kill-switch")).toBe(true);
  });

  it("keeps its rules under any host name, and takes the apps' own origins", async () => {
    expect((await mcp("tools/list", "hello", {}, { host: "localhost" })).status).toBe(401);
    expect((await mcp("tools/list", KEY, {}, { host: "evil.example" })).status).toBe(403);
    expect((await mcp("tools/list", KEY, {}, { origin: "https://chatgpt.com" })).status).toBe(200);
    expect((await mcp("tools/list", KEY, {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await ask("GET", "/")).status).toBe(404);
    expect((await ask("GET", "//")).status).toBe(404);
  });

  it("without a name has no sign-in, and is still a door", async () => {
    const nameless = new McpHttpServer(engineUrl(), options("--door"));
    const at = Number(new URL(await nameless.listen()).port);
    try {
      expect((await ask("GET", "/.well-known/oauth-protected-resource", { port: at, headers: { host: "localhost" } })).status).toBe(404);
      const none = await ask("POST", "/mcp", { port: at, headers: { host: "localhost", authorization: "Bearer hello" } });
      expect([none.status, none.headers["www-authenticate"]]).toEqual([401, expect.not.stringContaining("resource_metadata")]);
    } finally {
      await nameless.close();
    }
  });
});

describe("the option", () => {
  it("takes a name on the internet or none", () => {
    expect(options("--door", "MCP.example.com")).toMatchObject({ door: { host: HOST }, hostnames: expect.arrayContaining([HOST]) });
    for (const none of [["--door"], ["--door="]]) expect(options(...none).door).toEqual({ host: null });
    expect(options().door).toBeNull();
    for (const wrong of ["https://mcp.example.com", "mcp.example.com:443", "10.0.0.1", "box.local"])
      expect(() => options("--door", wrong)).toThrow(/--door takes/);
    expect(() => parseMode(["--door", HOST])).toThrow(/belong to --http/);
  });
});
