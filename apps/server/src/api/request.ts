import { type ChainKey, isLookalike } from "@diversify/shared";
import type { ZodTypeProvider } from "@fastify/type-provider-zod";
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from "fastify";
import type { App } from "../app.ts";
import { HttpError } from "../lib/http-error.ts";
import { type Principal, SESSION_COOKIE } from "./auth.ts";

/** What every route file needs of a request: who is asking, what they may do, and how to refuse. http.ts puts the routes together. */

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal | null;
  }
}

export type ZodApi = FastifyInstance<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, FastifyBaseLogger, ZodTypeProvider>;
export { HttpError };

/** Nothing new is bought as a known copy of a real token, whoever asks. Selling one stays possible. */
export function assertNotLookalike(chain: ChainKey, address: string): void {
  if (isLookalike(chain, address))
    throw new HttpError(400, "lookalike", `${address} is a known copy with the name of a real token, not the issuer's own`, "Pick the issuer's token.");
}

/** Without sign-in everyone on this machine is the owner, so there is nobody to let in, and nothing to open to the internet. */
export const noSignIn = (): HttpError => new HttpError(409, "no_sign_in", "This engine runs without sign-in: there is nothing to log in to");

/** The scopes that may configure: admin and everything above it. */
export const configures = (scope: Principal["scope"]): boolean => scope === "admin" || scope === "full";

export function requireAdmin(req: FastifyRequest): void {
  if (!req.principal || !configures(req.principal.scope)) throw new HttpError(403, "forbidden", "Owner session required");
}

/** Whether this is the owner's own session (a wallet sign-in, or the local no-login mode), never an API key of any scope. */
export function isOwner(req: FastifyRequest): boolean {
  return req.principal !== null && req.principal.kind !== "apikey" && req.principal.scope === "admin";
}

/**
 * For the few changes that decide where money goes (a strategy's destination address and delivery policy, a manual buy paid
 * to another address). An agent's API key can configure a strategy, but only the owner can point it somewhere else.
 */
export function requireOwner(req: FastifyRequest, what: string): void {
  if (!isOwner(req)) throw new HttpError(403, "owner_required", `Owner session required: ${what}. An API key can't do this, whatever its scope.`);
}

/** A `full` API key, checked again in the route like every other money right. The owner has the panel's own dialog. */
export function requireSender(req: FastifyRequest): { keyId: string; keyName: string } {
  const p = req.principal;
  if (p?.kind !== "apikey" || p.scope !== "full" || !p.keyId) {
    throw new HttpError(403, "forbidden", "This needs an API key with the full scope. The owner sends from the panel (Wallets, Send).");
  }
  return { keyId: p.keyId, keyName: p.keyName ?? p.keyId };
}

/**
 * An API key below admin (read, control) sees only its own rows of these: what other keys called and moved, and the owner's settings changes
 * (which name keys, wallets and addresses), are not its business. An admin key and the owner see every row.
 */
const OWN_ROWS_ONLY = ["owner.answer", "apikey.audit", "withdraw.apikey", "fund.apikey", "settings.audit"];

export function eventVisibleTo(principal: Principal | null, event: { type: string; data: unknown }): boolean {
  if (!OWN_ROWS_ONLY.includes(event.type) || principal?.kind !== "apikey" || configures(principal.scope)) return true;
  return (event.data as { keyId?: unknown } | null)?.keyId === principal.keyId;
}

export function setSessionCookie(app: App, reply: FastifyReply, token: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: app.config.cookieSecure,
    path: "/",
    maxAge: app.config.sessionHours * 3600,
  });
}

/** Removes a session cookie (the current or the former one), with the attributes it was set with. */
export function clearSessionCookie(app: App, reply: FastifyReply, name: string): void {
  reply.clearCookie(name, { httpOnly: true, sameSite: "strict", secure: app.config.cookieSecure, path: "/" });
}

/** Linking wallets needs a wallet sign-in: an API key or the no-login local mode has no wallet to compare against. */
export function walletSession(req: FastifyRequest): Principal {
  const p = req.principal;
  if (!p || (p.kind !== "evm" && p.kind !== "solana") || !p.address) throw new HttpError(403, "forbidden", "Sign in with a wallet to manage sign-in wallets");
  return p;
}
