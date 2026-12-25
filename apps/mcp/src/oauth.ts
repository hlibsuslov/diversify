import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DeviceLoginResult, HOSTED_CLIENTS, type HostedClient, publicMcpUrl, redactSecrets } from "@diversify/shared";
import type { DiversifyClient } from "./client.ts";
import { Arrivals, Budget, Refusal } from "./http-request.ts";
import { codePage, messagePage, PAGE_HEADERS } from "./oauth-page.ts";

/**
 * Signing in ChatGPT and Claude at the public door (ADR 0023): OAuth 2.1 with PKCE, as MCP's authorization asks for it. The owner pastes a
 * code from the panel on the page the app opened; the engine turns it into an API key, and the app gets that key as its token.
 * The apps are pinned, so nothing is registered or fetched. In memory only: a restart forgets a sign-in half done, and it starts again.
 */

export const OAUTH_LIMITS = {
  formBytes: 8 * 1024,
  /** Forms still on their way: one comes in a single packet, so only slow senders are dropped. */
  forms: { total: 16, perKey: 16 },
  /** Codes given out and not exchanged yet. */
  codes: 64,
  codeMs: 60_000,
  /**
   * Of all strangers together. A code can't be guessed, so this only spares the engine, and is wide: a narrow limit would let anyone keep the
   * owner out with a request a second. The token has none: it is looked up here, and a used-up limit would waste the owner's code.
   */
  triesPerSecond: 10,
  logPerMinute: 10,
};

export const OAUTH_SCOPE = "diversify";
const RESOURCE_METADATA = "/.well-known/oauth-protected-resource";
const NO_STORE = { "cache-control": "no-store", "content-type": "application/json" };

const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");
/** 32 random bytes, a SHA-256, or a code of the panel: all 43 characters. */
const CODE_43 = /^[\w-]{43}$/;
const VERIFIER = /^[\w.~-]{43,128}$/;

/** What an app asks for, checked. */
interface Asked {
  client: HostedClient;
  challenge: string;
  state: string | null;
}
interface Grant {
  key: string;
  keyExpires: number;
  client: HostedClient;
  challenge: string;
  expires: number;
}
type Redeemed = { code: string } | { status: number; wrong: string };
/** A fault told to the app at its own page, or in the token's answer. */
class OAuthFault extends Error {
  readonly error: string;
  constructor(error: string, description: string) {
    super(description);
    this.error = error;
  }
}

/** One value or none: a parameter given twice means something else to whoever reads the other one. */
function one(params: URLSearchParams, name: string): string | null {
  const all = params.getAll(name);
  if (all.length > 1) throw new OAuthFault("invalid_request", `${name} is given more than once`);
  return all[0] || null;
}

export class OAuthDoor {
  /** The address the apps know this server by: `iss` in every answer. */
  readonly issuer: string;
  private readonly resource: string;
  private readonly engine: DiversifyClient;
  private readonly log: (line: string) => void;
  private readonly issued: (key: string) => void;
  /** By the hash of the code. */
  private readonly grants = new Map<string, Grant>();
  /** What a pasted code was answered with, by the hash of it and of the app's request, as long as that answer is good. */
  private readonly answers = new Map<string, { code: string; expires: number }>();
  private readonly redeeming = new Map<string, Promise<Redeemed>>();
  private readonly forms = new Arrivals(OAUTH_LIMITS.forms);
  private readonly budgets = { tries: new Budget(OAUTH_LIMITS.triesPerSecond, 1_000), log: new Budget(OAUTH_LIMITS.logPerMinute, 60_000) };

  /** `engine`: a client without a key, that names itself as the door. `issued` hears of every key the engine gives. */
  constructor(host: string, engine: DiversifyClient, log: (line: string) => void, issued: (key: string) => void) {
    this.issuer = `https://${host}`;
    this.resource = publicMcpUrl(host);
    this.engine = engine;
    this.log = log;
    this.issued = issued;
  }

  /** What an app without a valid key is told besides 401: where to read how to get one. */
  get challenge(): string {
    return `, resource_metadata="${this.issuer}${RESOURCE_METADATA}/mcp", scope="${OAUTH_SCOPE}"`;
  }

  /** Answers a request for one of its own addresses; false when it is not one. */
  async answer(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = URL.parse(req.url ?? "/", this.issuer);
    if (!url) return false;
    const { pathname, searchParams } = url;
    switch (pathname) {
      case RESOURCE_METADATA:
      case `${RESOURCE_METADATA}/mcp`:
        this.document(req, res, {
          resource: this.resource,
          authorization_servers: [this.issuer],
          scopes_supported: [OAUTH_SCOPE],
          bearer_methods_supported: ["header"],
          resource_name: "diversify",
        });
        return true;
      case "/.well-known/oauth-authorization-server":
        this.document(req, res, {
          issuer: this.issuer,
          authorization_endpoint: `${this.issuer}/oauth/authorize`,
          token_endpoint: `${this.issuer}/oauth/token`,
          response_types_supported: ["code"],
          response_modes_supported: ["query"],
          grant_types_supported: ["authorization_code"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: [OAUTH_SCOPE],
          client_id_metadata_document_supported: true,
          authorization_response_iss_parameter_supported: true,
        });
        return true;
      case "/oauth/authorize":
        await this.authorize(req, res, searchParams);
        return true;
      case "/oauth/token":
        await this.token(req, res);
        return true;
      default:
        return false;
    }
  }

  private document(req: IncomingMessage, res: ServerResponse, body: object): void {
    if (req.method !== "GET" && req.method !== "HEAD") throw new Refusal(405, "Method not allowed.", { allow: "GET, HEAD" });
    res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=300" });
    res.end(JSON.stringify(body));
  }

  private page(res: ServerResponse, status: number, html: string): void {
    res.writeHead(status, PAGE_HEADERS);
    res.end(html);
  }

  /**
   * The app a request comes from, or null. Without a known app and its own page there is nowhere safe to send an answer: the fault stays
   * here, and the log says what was asked, because a vendor that changes its address shows up exactly like this.
   */
  private appOf(params: URLSearchParams): HostedClient | null {
    const [ids, pages] = [params.getAll("client_id"), params.getAll("redirect_uri")];
    const found = HOSTED_CLIENTS.find((c) => ids.length === 1 && pages.length === 1 && c.clientId === ids[0] && c.redirectUri === pages[0]);
    if (!found && this.budgets.log.take()) this.log(`refused an app that is not known here: client_id=${ids.join(" ")} redirect_uri=${pages.join(" ")}`);
    return found ?? null;
  }

  private asked(client: HostedClient, params: URLSearchParams): Asked {
    if (one(params, "response_type") !== "code") throw new OAuthFault("unsupported_response_type", "Only response_type=code is supported");
    const challenge = one(params, "code_challenge");
    if (!challenge || !CODE_43.test(challenge) || one(params, "code_challenge_method") !== "S256")
      throw new OAuthFault("invalid_request", "PKCE with code_challenge_method=S256 is required");
    this.checkResource(params);
    return { client, challenge, state: one(params, "state") };
  }

  private checkResource(params: URLSearchParams): void {
    const resource = one(params, "resource");
    if (resource !== null && resource !== this.resource) throw new OAuthFault("invalid_target", `The only resource here is ${this.resource}`);
  }

  /** Back to the app's own page, with what it needs to know that the answer is ours. */
  private back(res: ServerResponse, client: HostedClient, params: URLSearchParams, answer: Record<string, string>): void {
    const to = new URL(client.redirectUri);
    const state = params.getAll("state");
    for (const [k, v] of Object.entries(answer)) to.searchParams.set(k, v);
    if (state.length === 1 && state[0]) to.searchParams.set("state", state[0]);
    to.searchParams.set("iss", this.issuer);
    res.writeHead(303, { location: to.href, "cache-control": "no-store", "referrer-policy": "no-referrer" });
    res.end();
  }

  private async authorize(req: IncomingMessage, res: ServerResponse, params: URLSearchParams): Promise<void> {
    if (req.method !== "GET" && req.method !== "POST") throw new Refusal(405, "Method not allowed.", { allow: "GET, POST" });
    const client = this.appOf(params);
    if (!client)
      return this.page(res, 400, messagePage("This app can't connect here", "Only ChatGPT and Claude can sign in on this page. Nothing was changed."));
    let asked: Asked;
    try {
      asked = this.asked(client, params);
    } catch (error) {
      if (!(error instanceof OAuthFault)) throw error;
      return this.back(res, client, params, { error: error.error, error_description: error.message });
    }
    if (req.method === "GET") return this.page(res, 200, codePage(client.name));
    const pasted = new URLSearchParams(await this.forms.text(req, OAUTH_LIMITS.formBytes)).get("code")?.trim() ?? "";
    const code = await this.redeem(asked, pasted);
    if ("wrong" in code) return this.page(res, code.status, codePage(client.name, code.wrong));
    this.back(res, client, params, { code: code.code });
  }

  /** The form sent twice (a double click) gets one answer twice: the panel's code works once, and the browser shows only the last answer. */
  private async redeem(asked: Asked, pasted: string): Promise<Redeemed> {
    const same = sha256(`${asked.client.id} ${asked.challenge} ${pasted}`);
    this.forgetExpired();
    const given = this.answers.get(same) ?? this.redeeming.get(same);
    if (given) return given;
    const redeeming = this.trade(asked, pasted).finally(() => this.redeeming.delete(same));
    this.redeeming.set(same, redeeming);
    const answer = await redeeming;
    if ("code" in answer) this.answers.set(same, { code: answer.code, expires: Date.now() + OAUTH_LIMITS.codeMs });
    return answer;
  }

  /** The panel's code for a key at the engine, kept for the minute the app needs to come for it. */
  private async trade({ client, challenge }: Asked, pasted: string): Promise<Redeemed> {
    const refused = { status: 400, wrong: "This code is wrong, was used already or has expired. Make a new one in the panel." };
    if (!CODE_43.test(pasted)) return refused;
    if (!this.budgets.tries.take()) return { status: 429, wrong: "Too many tries. Paste the code again in a few seconds." };
    let given: DeviceLoginResult;
    try {
      given = await this.engine.post("/api/auth/device/token", { deviceCode: pasted, client: client.id }, DeviceLoginResult);
    } catch (error) {
      this.log(`could not check a code at the engine: ${error instanceof Error ? error.message : String(error)}`);
      return { status: 503, wrong: "diversify doesn't answer right now. Check that it runs, then paste the code again." };
    }
    // A key without an end is not one the engine makes for the internet.
    if (given.status !== "approved_key" || !given.expiresAt) return refused;
    this.issued(given.key);
    this.forgetExpired();
    if (this.grants.size >= OAUTH_LIMITS.codes) this.grants.delete([...this.grants.keys()][0]!);
    const code = randomBytes(32).toString("base64url");
    this.grants.set(sha256(code), {
      key: given.key,
      keyExpires: Date.parse(given.expiresAt),
      client,
      challenge,
      expires: Date.now() + OAUTH_LIMITS.codeMs,
    });
    this.log(`${client.name} was let in with a ${given.scope} key`);
    return { code };
  }

  private async token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") throw new Refusal(405, "Method not allowed.", { allow: "POST" });
    const answer = (status: number, body: object) => {
      res.writeHead(status, NO_STORE);
      res.end(JSON.stringify(body));
    };
    try {
      if (!/^application\/x-www-form-urlencoded\b/i.test(req.headers["content-type"] ?? ""))
        throw new OAuthFault("invalid_request", "Send the parameters as application/x-www-form-urlencoded");
      answer(200, this.exchange(new URLSearchParams(await this.forms.text(req, OAUTH_LIMITS.formBytes))));
    } catch (error) {
      if (!(error instanceof OAuthFault)) throw error;
      answer(400, { error: error.error, error_description: error.message });
    }
  }

  private exchange(params: URLSearchParams): object {
    if (one(params, "grant_type") !== "authorization_code") throw new OAuthFault("unsupported_grant_type", "Only authorization_code is supported");
    const [code, verifier] = [one(params, "code") ?? "", one(params, "code_verifier") ?? ""];
    this.checkResource(params);
    this.forgetExpired();
    const hash = sha256(code);
    const grant = this.grants.get(hash);
    // One try, right or wrong: whoever holds a stolen code can't go on guessing the verifier.
    this.grants.delete(hash);
    const [client, page] = [one(params, "client_id"), one(params, "redirect_uri")];
    const right =
      grant && client === grant.client.clientId && page === grant.client.redirectUri && VERIFIER.test(verifier) && sha256(verifier) === grant.challenge;
    if (!right) throw new OAuthFault("invalid_grant", "The code is wrong, was used already or has expired");
    return {
      access_token: grant.key,
      token_type: "Bearer",
      expires_in: Math.max(0, Math.floor((grant.keyExpires - Date.now()) / 1000)),
      scope: OAUTH_SCOPE,
    };
  }

  private forgetExpired(): void {
    const now = Date.now();
    for (const kept of [this.grants, this.answers]) for (const [k, { expires }] of kept) if (expires <= now) kept.delete(k);
  }
}

/** A line about a stranger's request: no secret, no control characters, short. */
export const strangerLine = (text: string): string =>
  redactSecrets(text)
    .replace(/[^\x20-\x7e]+/g, " ")
    .slice(0, 300);
