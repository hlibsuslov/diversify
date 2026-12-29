import { DOOR_HEADER } from "@diversify/shared";
import { KeyBuyLimitError } from "../engine/key-buys.ts";
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "@fastify/type-provider-zod";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { ZodError } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import { VaultLockedError } from "../vault/vault.ts";
import { AuthError, LEGACY_SESSION_COOKIE, SESSION_COOKIE, type Principal } from "./auth.ts";
import { limitKey, TooManyPasswordsError } from "./password-gate.ts";
import { clearSessionCookie, configures, HttpError, setSessionCookie } from "./request.ts";
import { assertKeyReach } from "./key-reach.ts";
import { panelDir } from "./client-package.ts";
import { registerAdminRoutes } from "./routes-admin.ts";
import { registerApiKeyRoutes } from "./routes-api-keys.ts";
import { registerIconRoutes } from "./routes-icons.ts";
import { registerIntegrationRoutes } from "./routes-integrations.ts";
import { registerKeyRoutes } from "./routes-keys.ts";
import { registerReadyRoute } from "./routes-ready.ts";
import { registerBookRoutes } from "./routes-book.ts";
import { registerPortfolioRoutes } from "./routes-portfolio.ts";
import { registerWatchlistRoutes } from "./routes-watchlist.ts";
import { registerVaultRoutes } from "./routes-vaults.ts";
import { registerStrategyRoutes } from "./routes-strategies.ts";
import { registerTokenAccountRoutes } from "./routes-token-accounts.ts";
import { registerTradingRoutes } from "./routes-trading.ts";
import { registerDiagnosticsRoutes } from "./routes-diagnostics.ts";
import { registerRunRoutes } from "./routes-runs.ts";
import { registerAssetRoutes } from "./routes-assets.ts";
import { registerCheckRoutes } from "./routes-checks.ts";
import { registerPrimaryRoutes } from "./routes-primary.ts";
import { registerTransferRequestRoutes } from "./routes-transfer-requests.ts";
import { registerProviderRoutes } from "./routes-providers.ts";
import { registerConvertRoutes } from "./routes-convert.ts";
import { registerSendRoutes } from "./routes-send.ts";
import { registerCrossChainRoutes } from "./routes-crosschain.ts";

const PUBLIC = new Set([
  "/api/health",
  "/api/ready",
  "/api/auth/session",
  "/api/auth/challenge",
  "/api/auth/verify",
  "/api/auth/logout",
  "/api/auth/device/start",
  "/api/auth/device/token",
]);

/**
 * What only a `full` key may do on top of admin (ADR 0009): send a wallet's free balance, as it is or converted, to the owner's wallets
 * or the address book, within the owner's daily cap. The routes enforce those bounds (requireSender); here is who gets to them.
 */
const FULL_ONLY: [RegExp, RegExp][] = [
  [/.*/, /^\/api\/send(\/|$)/],
  [/^POST$/, /^\/api\/convert\/execute$/],
];

/**
 * Owner-only, whatever the API key scope: keys and the phrase, the vault, live mode, moving funds
 * out, closing token accounts, the address book (the allowlist of destinations), API keys, integrations, deleting wallets,
 * who may sign in, and data sources (RPC nodes, explorers, checkers).
 * An AI agent with a key can configure everything else, but a poisoned token description can never make it send funds to an
 * address the owner did not allow, or read a secret.
 */
const OWNER_ONLY: [RegExp, RegExp][] = [
  [/.*/, /^\/api\/vault(\/|$)/],
  // Non-custodial vaults: preparing one names its owner, who can withdraw everything from it.
  [/.*/, /^\/api\/vaults(\/|$)/],
  [/.*/, /^\/api\/wallets\/[^/]+\/reveal$/],
  [/.*/, /^\/api\/settings\/trading-mode$/],
  [/.*/, /^\/api\/withdraw$/],
  // Where money is returned to on close: the owner's choice alone.
  [/^(PUT|DELETE)$/, /^\/api\/primary-wallets(\/|$)/],
  // An agent may ask for a transfer between the owner's wallets; carrying it out (or turning it down) is the owner's alone.
  [/^POST$/, /^\/api\/transfer-requests\/[^/]+\/(approve|reject)$/],
  // Provider settings hold this installation's service keys: the owner's alone (reading them masked too).
  [/.*/, /^\/api\/providers(\/|$)/],
  [/.*/, /^\/api\/wallets\/[^/]+\/withdraw-estimate$/],
  // Reading the token accounts is open to every key; closing them is not.
  [/.*/, /^\/api\/wallets\/[^/]+\/close-token-accounts$/],
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/address-book(\/|$)/],
  // The owner's watchlist: every key may read it.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/watchlist(\/|$)/],
  [/.*/, /^\/api\/api-keys(\/|$)/],
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/integrations(\/|$)/],
  [/^DELETE$/, /^\/api\/wallets\/[^/]+$/],
  [/.*/, /^\/api\/auth\/(link|admins|sessions|device)(\/|$)/],
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/settings\/sources(\/|$)/],
  // The limits on what keys may send and buy: raising them is never a key's.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/settings\/key-(sends|buys)$/],
  // Cross-chain: turning bridging on, and every bridge operation (planning, approving, resuming) move or free money across chains.
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/settings\/cross-chain$/],
  // The engine closing token accounts by itself signs live transactions nobody confirmed one by one: the owner's switch (ADR 0026).
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/settings\/reclaim-rent$/],
  // Whether removing something erases what was bought with it, for good (ADR 0029).
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/settings\/history$/],
  [/^(POST|PUT|PATCH|DELETE)$/, /^\/api\/crosschain\/bridges(\/|$)/],
  // Writes credits back to the pots: the owner's decision after reading the dry run.
  [/^POST$/, /^\/api\/diagnostics\/reconciliation\/repair$/],
  [/^POST$/, /^\/api\/diagnostics\/scan-gaps\/[^/]+\/dismiss$/],
];

/** POSTs that only read (quotes, previews, dry runs): open to every key scope, like GET. */
const READ_POSTS: RegExp[] = [
  /^\/api\/trade\/quote$/,
  // Convert and send: the plan only (quotes and checks); executing it is the owner's or a full key's.
  /^\/api\/convert\/preview$/,
  // A send's preview (full keys only, see FULL_ONLY): nothing moves.
  /^\/api\/send\/preview$/,
  /^\/api\/strategies\/[^/]+\/preview$/,
  /^\/api\/strategies\/[^/]+\/next-split$/,
  // Tradability: quotes only, nothing moves.
  /^\/api\/tradability$/,
  /^\/api\/tokens\/[^/]+\/[^/]+\/check$/,
  /^\/api\/baskets\/[^/]+\/tradability$/,
  // A basket checked before it is saved: the same rules, nothing stored or measured.
  /^\/api\/baskets\/check$/,
  // Cross-chain route comparison: quotes and fee estimates only.
  /^\/api\/crosschain\/preview$/,
  // Lane split of a deposit over a basket's chains: arithmetic over the route model.
  /^\/api\/crosschain\/lanes\/preview$/,
  // Asset placement: the rules and the last assessments, nothing moves.
  /^\/api\/assets\/placement$/,
  // Liquidity profiles: the last quotes; looking may queue a measurement (quotes only, paced behind real buys).
  /^\/api\/liquidity$/,
  // Replanning: a dry run reads only; applying it checks the admin scope in the route.
  /^\/api\/strategies\/[^/]+\/replan$/,
  /^\/api\/tokens\/[^/]+\/[^/]+\/refresh$/,
];

/** Text from a request, safe for one log line: no control characters, at most `max` characters. */
function oneLine(text: string, max: number): string {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "?").slice(0, max);
}

/** A request that changes nothing: what every key scope may send, and what the API-key audit leaves out. */
export function isReadRequest(method: string, path: string): boolean {
  return method === "GET" || (method === "POST" && READ_POSTS.some((r) => r.test(path)));
}

/**
 * read: reads, quotes and analysis. control: + strategy on/off, the kill switch (turning it ON; the route lets only the owner
 * turn it off) and a question to the owner in Telegram. admin: + configuration. full: + sends within their bounds.
 */
export function apiKeyAllowed(scope: Principal["scope"], method: string, url: string): boolean {
  const path = url.split("?")[0]!;
  if (OWNER_ONLY.some(([m, p]) => m.test(method) && p.test(path))) return false;
  if (FULL_ONLY.some(([m, p]) => m.test(method) && p.test(path))) return scope === "full";
  if (isReadRequest(method, path)) return true;
  if (configures(scope)) return true;
  if (scope !== "control") return false;
  return (
    (method === "PATCH" && /^\/api\/strategies\/[^/]+$/.test(path)) ||
    (method === "POST" && (path === "/api/settings/kill-switch" || path === "/api/owner-questions"))
  );
}

/** A read that takes longer is written down: what the panel waits for on the owner's machine is known nowhere else. */
const SLOW_READ_MS = 500;

const pack = promisify(gzip);
/** The length from which an answer is worth packing: a shorter one is a few packets either way. */
const PACK_FROM = 8 * 1024;

/** A long JSON answer, packed for a client that takes gzip. The panel's files come packed from the build. */
async function packed(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> {
  // An answer marked no-store may hold a secret: sent as it is.
  if (typeof payload !== "string" || payload.length < PACK_FROM || reply.hasHeader("cache-control")) return payload;
  reply.header("vary", "accept-encoding");
  if (!/\bgzip\b/.test(String(req.headers["accept-encoding"]))) return payload;
  // Off the event loop: the engine's steps don't wait for it.
  const small = await pack(payload);
  reply.header("content-encoding", "gzip");
  return small;
}

/** By the route's pattern alone, never what was asked for. The time includes the wait for the engine's own work: so does the owner's. */
function noteSlowReads(server: FastifyInstance, app: App): void {
  server.addHook("onResponse", async (req, reply) => {
    const route = req.routeOptions.url;
    if (req.method !== "GET" || !route?.startsWith("/api/") || route === "/api/stream" || reply.elapsedTime <= SLOW_READ_MS) return;
    const ms = Math.round(reply.elapsedTime);
    app.bus.logThrottled(`slow:${route}`, 3_600_000, "info", "api.slow", `GET ${route} took ${ms} ms`, { route, ms });
  });
}

export async function buildServer(app: App): Promise<FastifyInstance> {
  const server = Fastify({ logger: { level: app.config.logLevel === "debug" ? "info" : "warn" }, trustProxy: false, bodyLimit: 256 * 1024 });
  server.setValidatorCompiler(validatorCompiler);
  server.setSerializerCompiler(serializerCompiler);
  await server.register(cookie);
  await server.register(rateLimit, { global: false, keyGenerator: limitKey });
  server.decorateRequest("principal", null);

  server.addHook("onRequest", async (req, reply) => {
    // Only origin-form request targets ("/path"): an absolute-form target ("http://x/api/...") would otherwise be
    // routed by the router while slipping past the path checks below.
    if (!req.url.startsWith("/")) return reply.code(400).send({ error: "bad_request", message: "Bad request target" });
    // DNS rebinding: a hostile page re-pointed at this box sends its own Host. Only names the owner allows pass.
    if (!hostAllowed(req.headers.host, app.config.allowedHosts)) {
      return reply.code(421).send({ error: "host_not_allowed", message: "Unknown host name. Add it to DIVERSIFY_ALLOWED_HOSTS." });
    }
    // Decide on the path the ROUTER will use, never on the raw URL: "/%61pi/vault" routes to "/api/vault".
    const path = canonicalPath(req);
    if (path === null) return reply.code(400).send({ error: "bad_request", message: "Malformed path" });
    if (!path.startsWith("/api/")) return;
    req.principal = authenticate(app, req, reply);
    if (req.principal?.keyId) app.auth.noteAgent(req.principal.keyId, req.headers["user-agent"]);
    if (PUBLIC.has(path)) return;
    if (!req.principal) return reply.code(401).send({ error: "unauthorized", message: "Sign in required" });
    if (req.principal.kind === "apikey" && !apiKeyAllowed(req.principal.scope, req.method, path)) {
      return reply.code(403).send({ error: "forbidden", message: `API key scope '${req.principal.scope}' does not allow this action` });
    }
    // Cookie sessions: reject cross-site writes (SameSite=Strict already blocks most; this covers the rest).
    if (req.method !== "GET" && req.principal.kind !== "apikey" && !sameOrigin(req)) {
      return reply.code(403).send({ error: "bad_origin", message: "Cross-origin request rejected" });
    }
  });

  // The bounds of one key (ADR 0020), with the body read. No await between this and the route: it answers by callback on purpose.
  server.addHook("preHandler", (req, _reply, done) => {
    if (!PUBLIC.has(req.routeOptions.url ?? "")) assertKeyReach(app, req);
    done();
  });

  // Every write an API key sends, allowed or refused, is audited: which key, what, and the answer. Never the body or the secret.
  server.addHook("onResponse", async (req, reply) => {
    const p = req.principal;
    if (p?.kind !== "apikey") return;
    const path = canonicalPath(req);
    if (path === null) return;
    // A replan is a read only as a dry run; applied, it changes the pots.
    const appliedReplan = /^\/api\/strategies\/[^/]+\/replan$/.test(path) && (req.body as { dryRun?: unknown } | undefined)?.dryRun !== true;
    if (isReadRequest(req.method, path) && !appliedReplan) return;
    // path is the route's pattern (or, unrouted, what was asked for: one line, bounded); the ids it was called with are its params.
    const route = oneLine(path, 200);
    const params = Object.fromEntries(Object.entries((req.params ?? {}) as Record<string, unknown>).map(([k, v]) => [k, oneLine(String(v), 100)]));
    const status = reply.statusCode;
    const data = {
      keyId: p.keyId ?? null,
      scope: p.scope,
      method: req.method,
      path: route,
      ...(Object.keys(params).length ? { params } : {}),
      status,
      // A key's repeated refusals are one row with a count: a read key can't flood the log with them.
      ...(status >= 400 ? { groupKey: `apikey.audit|${p.keyId ?? "?"}|${req.method}|${route}|${status}` } : {}),
    };
    app.bus.log("info", "apikey.audit", `API key (${p.scope}) ${req.method} ${route}: ${status}`, data);
  });

  noteSlowReads(server, app);

  // Every response, including errors and the web app. No script-src on purpose: index.html carries a small inline boot script.
  server.addHook("onSend", async (req, reply, payload) => {
    reply.header("x-frame-options", "DENY");
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    // A route's own, stricter policy (the icons) is kept.
    if (!reply.hasHeader("content-security-policy")) reply.header("content-security-policy", "frame-ancestors 'none'");
    return packed(req, reply, payload);
  });

  server.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError)
      return reply.code(err.status).send({
        error: err.code,
        message: err.message,
        ...(err.nextAction ? { nextAction: err.nextAction } : {}),
        ...(err.about ? { about: err.about } : {}),
        ...(err.candidates ? { candidates: err.candidates } : {}),
      });
    if (err instanceof KeyBuyLimitError) return reply.code(409).send({ error: err.code, message: err.message, nextAction: err.nextAction });
    if (err instanceof AuthError) return reply.code(401).send({ error: "auth_failed", message: err.message });
    if (err instanceof TooManyPasswordsError) return reply.code(429).send({ error: "too_many_attempts", message: err.message });
    if (err instanceof VaultLockedError)
      return reply
        .code(423)
        .send({ error: "vault_locked", message: err.message, nextAction: "The owner unlocks the vault in the panel; nothing can be signed until then." });
    if (err instanceof ZodError)
      return reply.code(400).send({ error: "bad_request", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    const e = err as { statusCode?: number; validation?: unknown; code?: string };
    if (e.validation || e.code === "FST_ERR_VALIDATION") return reply.code(400).send({ error: "bad_request", message: errorMessage(err) });
    if (e.statusCode && e.statusCode < 500) return reply.code(e.statusCode).send({ error: "bad_request", message: errorMessage(err) });
    req.log.error(err);
    // Internal details stay in the log; the client gets a generic message.
    return reply.code(500).send({ error: "internal", message: "Internal error" });
  });

  const api = server.withTypeProvider<ZodTypeProvider>();
  registerAdminRoutes(api, app);
  registerApiKeyRoutes(api, app);
  registerReadyRoute(api, app);
  registerKeyRoutes(api, app);
  registerTradingRoutes(api, app);
  registerDiagnosticsRoutes(api, app);
  registerRunRoutes(api, app);
  registerAssetRoutes(api, app);
  registerCheckRoutes(api, app);
  registerPrimaryRoutes(api, app);
  registerTransferRequestRoutes(api, app);
  registerConvertRoutes(api, app);
  registerSendRoutes(api, app);
  registerProviderRoutes(api, app);
  registerTokenAccountRoutes(api, app);
  registerCrossChainRoutes(api, app);
  registerStrategyRoutes(api, app);
  registerIntegrationRoutes(api, app);
  registerBookRoutes(api, app);
  registerIconRoutes(api, app);
  registerVaultRoutes(api, app);
  registerWatchlistRoutes(api, app);
  registerPortfolioRoutes(api, app);

  await servePanel(server, panelDir(app.config));
  return server;
}

/** The panel's build, when there is one: its files, and the page itself for every address the panel routes. */
async function servePanel(server: FastifyInstance, webDir: string): Promise<void> {
  if (!existsSync(join(webDir, "index.html"))) return;
  const assets = resolve(webDir, "assets") + sep;
  await server.register(fastifyStatic, {
    root: resolve(webDir),
    wildcard: false,
    // The build leaves a .br and a .gz beside each text file (apps/web/vite.config.ts); without them the plain file goes out.
    preCompressed: true,
    // A file under /assets/ has its content's hash in its name; index.html and the icons are asked about every time.
    setHeaders: (reply, path) => {
      if (resolve(path).startsWith(assets)) reply.header("cache-control", "public, max-age=31536000, immutable");
      if (path.endsWith(".tgz")) reply.header("content-type", "application/gzip");
    },
  });
  server.setNotFoundHandler((req, reply) => {
    if (/^\/(api|assets|cli)\//.test(req.url) || req.method !== "GET") return reply.code(404).send({ error: "not_found", message: "Not found" });
    return reply.sendFile("index.html");
  });
}

function authenticate(app: App, req: FastifyRequest, reply: FastifyReply): Principal | null {
  const header = req.headers.authorization;
  // The public door says so itself; it can only take rights away. Nothing but a key is a way in from there.
  const door = req.headers[DOOR_HEADER] !== undefined;
  if (header?.startsWith("Bearer ")) return app.auth.apiKey(header.slice(7).trim(), door);
  if (door) return null;
  if (app.auth.mode === "none") return { kind: "local", address: null, scope: "admin" };
  const token = req.cookies[SESSION_COOKIE];
  if (token !== undefined) return app.auth.session(token);
  // A session from before the rename: still valid until 0.4.0, and moved to the current cookie on first use.
  const legacy = req.cookies[LEGACY_SESSION_COOKIE];
  if (legacy === undefined) return null;
  const principal = app.auth.session(legacy);
  if (principal) {
    setSessionCookie(app, reply, legacy);
    clearSessionCookie(app, reply, LEGACY_SESSION_COOKIE);
  }
  return principal;
}

/**
 * The path the router matched: the route pattern when a route matched (e.g. "/api/wallets/:id/reveal" — the OWNER_ONLY
 * patterns match it), else the percent-decoded path. Null when the path can't be decoded.
 */
function canonicalPath(req: FastifyRequest): string | null {
  const routed = req.routeOptions?.url;
  if (routed) return routed;
  const raw = req.url.split("?")[0]!;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** Loopback names always pass; anything else must be listed in DIVERSIFY_ALLOWED_HOSTS (case-insensitive, any port). */
export function hostAllowed(hostHeader: string | undefined, allowed: string[]): boolean {
  if (!hostHeader) return false;
  let name = hostHeader.toLowerCase();
  if (name.startsWith("[")) name = name.slice(0, name.indexOf("]") + 1);
  else name = name.replace(/:\d+$/, "");
  if (["localhost", "127.0.0.1", "[::1]"].includes(name)) return true;
  return allowed.some((h) => h.toLowerCase() === name);
}

function sameOrigin(req: FastifyRequest): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
