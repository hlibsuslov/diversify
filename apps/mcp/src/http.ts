import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { createMcpHandler, validateHostHeader, validateOriginHeader, type McpHttpHandler } from "@modelcontextprotocol/server";
import { HOSTED_CLIENTS } from "@diversify/shared";
import { createClient, mcpUserAgent, type DiversifyClient } from "./client.ts";
import { Arrivals, Budget, Queue, Refusal } from "./http-request.ts";
import { OAuthDoor, strangerLine } from "./oauth.ts";
import type { HttpOptions } from "./options.ts";
import { checkKey } from "./scope.ts";
import { createMcpServer, logLine } from "./server.ts";
import { createTools, type Tool } from "./tools.ts";
import type { Scope } from "./toolkit.ts";
import { DRAIN_MS } from "./transport.ts";

/**
 * MCP over Streamable HTTP (docs/design/mcp.md, 2026-12-24). No session: every request brings its own API key and gets a server, an API
 * client and a token cache of its own, dropped with the answer, so nothing of one client can reach another. The process has no key, and
 * the engine decides every call, as over stdio.
 */

const PATH = "/mcp";
/** At the door only: the apps' own pages may name themselves. Nothing there depends on it, because only a key lets anyone in. */
const HOSTED_ORIGINS = HOSTED_CLIENTS.map((c) => new URL(c.redirectUri).hostname);
/** A key as the engine makes them (api/key-issue.ts): anything else can't be one, and strangers don't get to ask the engine about it. */
const KEY_SHAPE = /^acr_[\w-]{32}$/;

export const HTTP_LIMITS = {
  /** The engine's own limit of a request's body. */
  bodyBytes: 256 * 1024,
  /** Open connections, and those among them that wait: for the rest of a header, or for the next request. Past that the oldest one closes. */
  connections: { total: 512, waiting: 128 },
  /** Requests whose body is still coming, before anything is known of them but a key. Past that the oldest one is dropped. */
  bodies: { total: 64, perKey: 16 },
  /** Requests at work at once, of all clients and of one key: one agent's loop leaves room for the others. */
  calls: { total: 64, perKey: 16 },
  /** Open `subscriptions/listen` streams: they last as long as the client likes, so they have places of their own. */
  streams: { total: 64, perKey: 4 },
  /**
   * At the public door: keys the engine has not accepted yet, being checked there at once and begun in any second (it trades in the same
   * process), and how many accepted ones are remembered.
   */
  unproven: { total: 16, perKey: 1 },
  unprovenPerSecond: 50,
  proven: 256,
  /** From the start of a request to the end of its header, and to the end of its body. */
  headersMs: 5_000,
  requestMs: 10_000,
  /** Silence on a connection: longer than the longest call to the engine. */
  idleMs: DRAIN_MS + 60_000,
};

/** Places for work at once, some per key. */
export class Slots {
  private used = 0;
  private readonly byKey = new Map<string, number>();
  private readonly limit: { total: number; perKey: number };
  constructor(limit: { total: number; perKey: number }) {
    this.limit = limit;
  }

  /** Takes `n` places and returns how to give them back; null when there are not that many. */
  take(key: string, n = 1): (() => void) | null {
    const mine = this.byKey.get(key) ?? 0;
    if (mine + n > this.limit.perKey || this.used + n > this.limit.total) return null;
    this.used += n;
    this.byKey.set(key, mine + n);
    return () => {
      this.used -= n;
      const left = this.byKey.get(key)! - n;
      if (left > 0) this.byKey.set(key, left);
      else this.byKey.delete(key);
    };
  }
}

/** Closes the connections that wait longest when too many do. One with a request at work is not among them. */
function boundWaiting(server: Server): void {
  const { waiting: total } = HTTP_LIMITS.connections;
  const waiting = new Queue<Socket>({ total, perKey: total });
  // A client may send its next request before the answer to the last one.
  const atWork = new Map<Socket, number>();
  const wait = (socket: Socket) => waiting.add(socket, () => socket.destroy());
  server.on("connection", (socket: Socket) => {
    wait(socket);
    socket.once("close", () => {
      waiting.delete(socket);
      atWork.delete(socket);
    });
  });
  server.on("request", ({ socket }: IncomingMessage, res: ServerResponse) => {
    waiting.delete(socket);
    atWork.set(socket, (atWork.get(socket) ?? 0) + 1);
    res.once("close", () => {
      const left = (atWork.get(socket) ?? 0) - 1;
      if (left > 0) return void atWork.set(socket, left);
      atWork.delete(socket);
      if (!socket.destroyed) wait(socket);
    });
  });
}

const unauthorized = (message: string, detail = "") =>
  new Refusal(
    401,
    `${message} Send your diversify API key as "Authorization: Bearer <key>"; the owner makes keys in the panel, Settings > Agents & API keys.`,
    {
      "www-authenticate": `Bearer realm="diversify"${detail}`,
    },
  );

/** The key of this request, from its Authorization header alone. */
function keyOf(req: IncomingMessage, refused: typeof unauthorized): string {
  const header = req.headers.authorization;
  if (!header) throw refused("No API key.");
  // Only what a header can carry again, unchanged.
  const key = /^bearer +([\x21-\x7e]+) *$/i.exec(header)?.[1];
  if (!key) throw refused("The Authorization header is not a Bearer key.", ', error="invalid_request"');
  return key;
}

/** Whom the request is for and where it comes from: a page that points its own name at this machine (DNS rebinding) stops here. */
function checkAddress(req: IncomingMessage, { hostnames, door }: HttpOptions): void {
  const host = validateHostHeader(req.headers.host, hostnames);
  if (!host.ok) throw new Refusal(403, `${host.message.slice(0, 200)}. A name clients use for this server is allowed with --allow-host.`);
  const origin = validateOriginHeader(req.headers.origin, door ? [...hostnames, ...HOSTED_ORIGINS] : hostnames);
  if (!origin.ok) throw new Refusal(403, origin.message.slice(0, 200));
}

function checkEndpoint(req: IncomingMessage): void {
  if (req.url?.split("?")[0] !== PATH) throw new Refusal(404, `Not found: the MCP endpoint is ${PATH}.`);
  if (req.method !== "POST") throw new Refusal(405, "Method not allowed: this server keeps no sessions, every message is a POST.", { allow: "POST" });
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Refusal(400, "The body is not valid JSON.", {}, -32_700);
  }
}

interface Message {
  method?: unknown;
  id?: unknown;
  params?: { name?: unknown };
}

interface Asked {
  /** Requests that want an answer: one, or as many as an old client put in a batch. */
  count: number;
  calls: boolean;
  stream: boolean;
  /** Stopping never waits for a place, and is done even when its client is gone. */
  stop: boolean;
}

function whatIsAsked(body: unknown): Asked {
  const messages = (Array.isArray(body) ? body : [body]) as (Message | null)[];
  const is = (method: string) => messages.some((m) => m?.method === method);
  const count = Math.max(1, messages.filter((m) => m?.id !== undefined).length);
  const alone = messages.length === 1;
  // Refused for good, not "later": it would never fit.
  if (count > HTTP_LIMITS.calls.perKey) throw new Refusal(400, `A batch holds at most ${HTTP_LIMITS.calls.perKey} requests: send it in parts.`);
  // A stream is cut when the program ends, and a call must not be: they never share an answer.
  if (!alone && is("subscriptions/listen")) throw new Refusal(400, "subscriptions/listen can't be part of a batch: send it by itself.");
  return {
    count,
    calls: is("tools/call"),
    stream: is("subscriptions/listen"),
    stop: alone && is("tools/call") && messages[0]?.params?.name === "emergency_stop",
  };
}

/** What one request's server is made of, handed to the SDK's factory beside the request. */
interface Client {
  api: DiversifyClient;
  scope: Scope;
  /** Tool calls at work. They go on when the client hangs up, and a write is let finish before the program ends. */
  work: Set<Promise<unknown>>;
}

/** The same tools, their calls noted in `work` until they end. */
const noted = (tools: Tool[], work: Client["work"]): Tool[] =>
  tools.map((tool) => ({
    ...tool,
    call: (args, ctx) => {
      const call = tool.call(args, ctx);
      work.add(call);
      return call.finally(() => work.delete(call));
    },
  }));

async function send(res: ServerResponse, answer: Response): Promise<void> {
  if (res.destroyed) return void answer.body?.cancel().catch(() => {});
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  if (!answer.body) return void res.end();
  // A client that hangs up ends the answer, not the program.
  await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), res).catch(() => {});
}

function refuse(res: ServerResponse, error: unknown): void {
  // The client hung up: nobody to tell, and nothing worth a line in the log.
  if (res.destroyed) return;
  const known = error instanceof Refusal;
  if (!known) process.stderr.write(logLine(error instanceof Error ? error : new Error(String(error))));
  if (res.headersSent) return void res.destroy();
  const { status, headers, code, message } = known ? error : new Refusal(500, "Internal error", {}, -32_603);
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }));
}

const keyId = (key: string) => createHash("sha256").update(key).digest("base64url");

export class McpHttpServer {
  private readonly calls = new Slots(HTTP_LIMITS.calls);
  private readonly streams = new Slots(HTTP_LIMITS.streams);
  private readonly bodies = new Arrivals(HTTP_LIMITS.bodies);
  private readonly tools = createTools();
  /** Requests to finish before the program ends; an open stream is not one. */
  private readonly open = new Set<Promise<void>>();
  private readonly handler: McpHttpHandler;
  private readonly server: Server;
  private readonly baseUrl: string;
  private readonly options: HttpOptions;
  private readonly oauth: OAuthDoor | null;
  private readonly unproven = new Slots(HTTP_LIMITS.unproven);
  private readonly checks = new Budget(HTTP_LIMITS.unprovenPerSecond, 1_000);
  /** Keys the engine made here or accepted last time, by their hash, the latest one last: they never wait among strangers. The engine is still asked. */
  private readonly proven = new Set<string>();
  /** Checks of other keys under way: an app's first calls come together, and share one. */
  private readonly checking = new Map<string, Promise<Scope | null>>();
  private stopping = false;

  constructor(baseUrl: string, options: HttpOptions) {
    this.baseUrl = baseUrl;
    this.options = options;
    const { door } = options;
    this.oauth = door?.host
      ? new OAuthDoor(
          door.host,
          createClient({ baseUrl, door: true, userAgent: mcpUserAgent() }),
          (line) => process.stderr.write(`diversify-mcp: ${strangerLine(line)}\n`),
          // An app that has just signed in never waits among strangers.
          (key) => this.remember(keyId(key)),
        )
      : null;
    this.handler = createMcpHandler(
      ({ authInfo }) => {
        const { api, scope, work } = authInfo!.extra!.client as Client;
        const { server, ctx } = createMcpServer(api, scope, noted(this.tools, work));
        // The next request asks for the scope again: there is no list here to bring up to date.
        ctx.onScope = undefined;
        return server;
      },
      { maxSubscriptions: HTTP_LIMITS.streams.total, onerror: (error) => process.stderr.write(logLine(error)) },
    );
    const { headersMs, requestMs, idleMs, connections } = HTTP_LIMITS;
    // Node looks for requests that are late only this often, by itself every 30 s.
    const late = { headersTimeout: headersMs, requestTimeout: requestMs, connectionsCheckingInterval: 1_000 };
    this.server = createServer(late, (req, res) => {
      if (this.stopping) res.setHeader("connection", "close");
      const work: Client["work"] = new Set();
      const done: Promise<void> = this.serve(req, res, work, () => this.open.delete(done))
        .catch((error: unknown) => refuse(res, error))
        .then(() => Promise.allSettled(work))
        .then(() => void this.open.delete(done));
      this.open.add(done);
    });
    this.server.setTimeout(idleMs);
    this.server.maxConnections = connections.total;
    boundWaiting(this.server);
  }

  /** The address clients use, once it listens. */
  async listen(): Promise<string> {
    const { host, port } = this.options;
    await new Promise<void>((done, failed) => {
      this.server.once("error", failed);
      this.server.listen(port, host.replace(/^\[|\]$/g, ""), done);
    });
    return `http://${host}:${(this.server.address() as AddressInfo).port}${PATH}`;
  }

  /** Takes no more requests, lets the calls at work finish (a write must not be cut off), then closes everything. */
  async close(): Promise<void> {
    this.stopping = true;
    this.server.close();
    const late = sleep(DRAIN_MS, true, { ref: false });
    while (this.open.size > 0) if ((await Promise.race([Promise.allSettled(this.open), late])) === true) break;
    await this.handler.close();
    this.server.closeAllConnections();
  }

  private async serve(req: IncomingMessage, res: ServerResponse, work: Client["work"], forget: () => void): Promise<void> {
    if (this.stopping) throw new Refusal(503, "This server is stopping.", { "retry-after": "5" });
    // From the first moment: a client that is gone before its call begins gets nothing done.
    const gone = new AbortController();
    res.once("close", () => gone.abort());
    checkAddress(req, this.options);
    if (await this.oauth?.answer(req, res)) return;
    checkEndpoint(req);
    const key = this.keyOf(req);
    const api = createClient({ baseUrl: this.baseUrl, apiKey: key, door: this.options.door !== null, userAgent: mcpUserAgent() });
    // From the internet nobody sends a body, or takes a place, before the engine knows the key.
    const known = this.options.door ? await this.provenScope(api, key) : undefined;
    const body = parseBody(await this.bodies.text(req, HTTP_LIMITS.bodyBytes, key));
    const asked = whatIsAsked(body);
    const release = asked.stop ? () => {} : (asked.stream ? this.streams : this.calls).take(key, asked.count);
    if (!release) throw new Refusal(429, "Too many requests at once. Wait for earlier ones to finish, then repeat this one.", { "retry-after": "2" });
    if (asked.stream) forget();
    try {
      const scope = known === undefined ? await this.scopeOf(api) : known;
      if (gone.signal.aborted && !asked.stop) return;
      // The engine can't be asked: a call still goes to it and comes back with what is wrong, and a stop may yet get through.
      const client: Client = { api, scope: scope ?? (asked.calls ? "full" : "read"), work };
      await send(res, await this.handler.fetch(this.request(req, asked.stop ? null : gone.signal), { parsedBody: body, authInfo: authInfo(client) }));
    } finally {
      void Promise.allSettled(work).then(release);
    }
  }

  /** 401 as this server gives it: at the door it also says where an app can sign in. */
  private unauthorized(message: string, detail = ""): Refusal {
    return unauthorized(message, detail + (this.oauth?.challenge ?? ""));
  }

  private keyOf(req: IncomingMessage): string {
    const key = keyOf(req, (message, detail) => this.unauthorized(message, detail));
    if (this.options.door && !KEY_SHAPE.test(key)) throw this.unauthorized("This is not a diversify API key.", ', error="invalid_token"');
    return key;
  }

  private async scopeOf(api: DiversifyClient): Promise<Scope | null> {
    const scope = await checkKey(api);
    if (scope === "refused") throw this.unauthorized("The engine does not accept this API key.", ', error="invalid_token"');
    return scope;
  }

  /**
   * The key's scope at the public door. A key the engine accepted last time is checked at once and passes even when the engine can't be
   * asked: a stop may yet get through. Any other one waits for a place among the strangers, and gets nothing until the engine has said yes.
   */
  private async provenScope(api: DiversifyClient, key: string): Promise<Scope | null> {
    const id = keyId(key);
    const known = this.proven.has(id);
    try {
      const scope = await (known ? this.scopeOf(api) : this.firstCheck(api, id));
      if (scope === null && !known) throw new Refusal(503, "The diversify engine doesn't answer. Try again later.", { "retry-after": "10" });
      if (scope !== null) this.remember(id);
      return scope;
    } catch (error) {
      if (error instanceof Refusal && error.status === 401) this.proven.delete(id);
      throw error;
    }
  }

  private firstCheck(api: DiversifyClient, id: string): Promise<Scope | null> {
    const underWay = this.checking.get(id);
    if (underWay) return underWay;
    const release = this.checks.take() ? this.unproven.take(id) : null;
    if (!release) throw new Refusal(429, "Too many requests at once. Repeat this one.", { "retry-after": "2" });
    const check = this.scopeOf(api).finally(() => {
      this.checking.delete(id);
      release();
    });
    this.checking.set(id, check);
    return check;
  }

  private remember(id: string): void {
    this.proven.delete(id);
    this.proven.add(id);
    if (this.proven.size > HTTP_LIMITS.proven) this.proven.delete([...this.proven][0]!);
  }

  /** The request as the SDK takes it, without the key: nothing behind this line can quote it. */
  private request(req: IncomingMessage, signal: AbortSignal | null): Request {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers))
      if (value !== undefined && name !== "authorization" && name !== "cookie") headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    return new Request(`http://${req.headers.host}${PATH}`, { method: "POST", headers, signal });
  }
}

const authInfo = (client: Client) => ({ token: "", clientId: "", scopes: [client.scope], extra: { client } });
