import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { verifyMessage, isAddress, getAddress } from "viem";
import type { ApiKeyScope, AuthAdmin, AuthSession } from "@diversify/shared";
import type { Config } from "../config.ts";
import type { Store } from "../db/store.ts";
import { getKey, hasExpired, keyByHash } from "../engine/key-bounds.ts";

export interface Principal {
  kind: "evm" | "solana" | "local" | "apikey";
  address: string | null;
  /** An owner's session is "admin"; what only the owner may do is told by `kind`, never by the scope. */
  scope: ApiKeyScope;
  /** The API key's id and name (never its secret), for the audit log. */
  keyId?: string;
  keyName?: string;
  /** The session's id (never its token), for a wallet sign-in. */
  sessionId?: string;
}

interface Admin {
  kind: "evm" | "solana";
  address: string;
}

type Purpose = "signin" | "link";
const sameAdmin = (a: Admin, b: Admin) => a.kind === b.kind && a.address === b.address;
const ownerKey = (p: Pick<Principal, "kind" | "address">) => `${p.kind}:${p.address}`;

const CHALLENGE_TTL_MS = 5 * 60_000;
const MAX_CHALLENGES = 256;
/** "Last active" is written at most this often: every request reads the session, few should write it. */
const SEEN_EVERY_MS = 5 * 60_000;
/** A key's "last used" is written at most this often: an agent asks many times a minute, and each write is a synced one. */
const KEY_USED_EVERY_MS = 60_000;
const MAX_USER_AGENT = 300;
export const SESSION_COOKIE = "diversify_session";
/**
 * Session cookie of versions before 0.3 (the project's former name). Accepted until 0.4.0 so an upgrade does not sign
 * anyone out: a valid one is replaced by SESSION_COOKIE on the next request (see http.ts).
 */
export const LEGACY_SESSION_COOKIE = "accrue_session";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** The part of the server's start-up notice for the first owner. Behind Docker or a proxy only the owner knows the panel's address. */
export function setupNotice(code: string): string[] {
  return [
    ` First sign-in setup code: ${code}  (makes the signing wallet the owner)`,
    // After "#", so the code never leaves the browser in a request line, a proxy's log or a Referer.
    ` To have it filled in, open your panel's address with this at the end: /#setup=${code}`,
  ];
}

/** Whose flood it is: an IPv4 address, or the /64 network one IPv6 user usually has to themselves. */
export function network(ip: string): string {
  const address = ip.replace(/^::ffff:(?=\d+\.)/i, "");
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.split("%")[0]!.split("::");
  const [start, end] = [head, tail ?? ""].map((part) => (part ? part.split(":") : [])) as [string[], string[]];
  const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - start.length - end.length)).fill("0");
  return [...start, ...zeros, ...end]
    .slice(0, 4)
    .map((h) => Number.parseInt(h, 16))
    .join(":");
}

/** Drops the oldest entry of the network that holds the most, so a flood pushes out its own and not the owner's. */
export function dropFromBusiest(entries: Map<string, { network: string }>): void {
  const held = new Map<string, string[]>();
  for (const [key, e] of entries) held.set(e.network, [...(held.get(e.network) ?? []), key]);
  let busiest: string[] = [];
  for (const keys of held.values()) if (keys.length > busiest.length) busiest = keys;
  entries.delete(busiest[0]!);
}

/**
 * Wallet sign-in (EIP-4361 style message for EVM, the same text for Solana) for the local admin panel.
 * Owners are wallet addresses; the first one is registered with a one-time setup code printed in the
 * server log, which proves control of the machine without relying on the client IP (Docker NAT).
 */
export class Auth {
  private challenges = new Map<
    string,
    { message: string; kind: Admin["kind"]; address: string; host: string; network: string; expires: number; purpose: Purpose; by: string | null }
  >();
  private setupCode: string | null = null;
  /** When an AI client's MCP server last called, by key id. In memory: a restart forgets. A sign of progress that decides nothing (ADR 0030). */
  private agents = new Map<string, string>();
  private store: Store;
  private config: Config;

  constructor(store: Store, config: Config) {
    this.store = store;
    this.config = config;
  }

  get mode(): "wallet" | "none" {
    return this.config.authMode;
  }

  private configured(): Admin[] {
    return this.config.adminAddresses.map((a): Admin => (a.startsWith("0x") ? { kind: "evm", address: a.toLowerCase() } : { kind: "solana", address: a }));
  }

  admins(): Admin[] {
    const stored = this.store.getKv<Admin[]>("admins") ?? [];
    const all: Admin[] = [];
    for (const a of [...this.configured(), ...stored]) if (!all.some((x) => sameAdmin(x, a))) all.push(a);
    return all;
  }

  /** Wallets that can sign in, for the owner's "Sign-in wallets" list. */
  adminList(current: Principal): AuthAdmin[] {
    const configured = this.configured();
    return this.admins().map((a) => ({
      ...a,
      current: current.kind === a.kind && current.address === a.address,
      configured: configured.some((c) => sameAdmin(c, a)),
    }));
  }

  setupRequired(): boolean {
    return this.mode === "wallet" && this.admins().length === 0;
  }

  /** Generated once per process while no owner exists; printed by main.ts. */
  issueSetupCode(): string | null {
    if (!this.setupRequired()) return null;
    this.setupCode ??= randomBytes(6).toString("hex").toUpperCase().match(/.{4}/g)!.join("-");
    return this.setupCode;
  }

  /** `linkedBy` set: the challenge is for adding this wallet from that owner's session, and works for nothing else. */
  challenge(
    kind: Admin["kind"],
    address: string,
    { host, ip }: { host: string; ip: string },
    linkedBy?: Principal,
  ): { message: string; nonce: string; expiresAt: string } {
    const addr = normalize(kind, address);
    const nonce = randomBytes(16).toString("hex");
    const issued = new Date();
    const expires = new Date(issued.getTime() + CHALLENGE_TTL_MS);
    const account = kind === "evm" ? "Ethereum" : "Solana";
    const message = [
      `${host} wants you to sign in with your ${account} account:`,
      kind === "evm" ? getAddress(addr) : addr,
      "",
      linkedBy
        ? "Link this wallet as another owner of diversify. This request does not trigger a transaction or cost any fees."
        : "Sign in to diversify. This request does not trigger a transaction or cost any fees.",
      "",
      `URI: ${this.config.cookieSecure ? "https" : "http"}://${host}`,
      "Version: 1",
      kind === "evm" ? "Chain ID: 1" : "Chain ID: mainnet",
      `Nonce: ${nonce}`,
      `Issued At: ${issued.toISOString()}`,
      `Expiration Time: ${expires.toISOString()}`,
    ].join("\n");
    for (const [k, c] of this.challenges) if (c.expires < Date.now()) this.challenges.delete(k);
    // Bounded: unauthenticated callers can't grow this map without limit.
    if (this.challenges.size >= MAX_CHALLENGES) dropFromBusiest(this.challenges);
    this.challenges.set(nonce, {
      message,
      kind,
      address: addr,
      host,
      network: network(ip),
      expires: expires.getTime(),
      purpose: linkedBy ? "link" : "signin",
      by: linkedBy ? ownerKey(linkedBy) : null,
    });
    return { message, nonce, expiresAt: expires.toISOString() };
  }

  /** Checks that the request answers a challenge we issued for this purpose, and that the wallet signed it. Single use. */
  private async consume(
    req: { kind: Admin["kind"]; address: string; message: string; signature: string },
    purpose: Purpose,
    by: string | null,
    host: string,
  ): Promise<string> {
    const nonce = /Nonce: ([0-9a-f]{32})/.exec(req.message)?.[1];
    const challenge = nonce ? this.challenges.get(nonce) : undefined;
    if (!nonce || !challenge || challenge.message !== req.message || challenge.expires < Date.now())
      throw new AuthError("Challenge expired or unknown; request a new one");
    this.challenges.delete(nonce);
    const address = normalize(req.kind, req.address);
    if (challenge.kind !== req.kind || challenge.address !== address) throw new AuthError("Challenge was issued for another address");
    // EIP-4361: the message must name the host it is redeemed on.
    if (challenge.host !== host) throw new AuthError("Challenge was issued for another host name");
    if (challenge.purpose !== purpose || challenge.by !== by) throw new AuthError("Challenge was issued for another request");

    const valid = req.kind === "evm" ? await verifyEvm(address, req.message, req.signature) : verifySolana(address, req.message, req.signature);
    if (!valid) throw new AuthError("Invalid signature");
    return address;
  }

  /** Verifies the signature over a challenge we issued; returns a new session token. */
  async verify(
    req: { kind: Admin["kind"]; address: string; message: string; signature: string; setupCode?: string },
    client: { host: string; userAgent?: string | undefined },
  ): Promise<{ token: string; address: string }> {
    const address = await this.consume(req, "signin", null, client.host);

    if (this.setupRequired()) {
      if (!this.setupCode || !req.setupCode || !safeEqual(codeCharacters(req.setupCode), codeCharacters(this.setupCode)))
        throw new AuthError("Setup code is missing or wrong (see the server log)");
      this.store.setKv("admins", [{ kind: req.kind, address }]);
      this.setupCode = null;
    } else if (!this.admins().some((a) => a.kind === req.kind && a.address === address)) {
      throw new AuthError("This wallet is not an owner of this instance");
    }

    return { token: this.open({ kind: req.kind, address }, client.userAgent).token, address };
  }

  /** A new session for an owner wallet: after its signature, or for a terminal this owner let in (device-login.ts). */
  open(admin: Admin, userAgent: string | undefined): { token: string; expiresAt: string } {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.store.db
      .prepare("INSERT INTO sessions (token_hash, address, kind, expires_at, id, created_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        sha256(token),
        admin.address,
        admin.kind,
        now + this.sessionMs,
        randomBytes(12).toString("hex"),
        now,
        now,
        userAgent?.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").slice(0, MAX_USER_AGENT) || null,
      );
    this.store.db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
    return { token, expiresAt: new Date(now + this.sessionMs).toISOString() };
  }

  session(token: string | undefined): Principal | null {
    if (!token) return null;
    const row = this.store.db.prepare("SELECT * FROM sessions WHERE token_hash = ?").get(sha256(token)) as SessionRow | undefined;
    if (!row || !this.valid(row)) return null;
    const now = Date.now();
    if (now - (row.last_seen_at ?? 0) >= SEEN_EVERY_MS) this.store.db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now, row.id);
    return { kind: row.kind, address: row.address, scope: "admin", sessionId: row.id };
  }

  /** Not expired, and its wallet is still an owner (one removed from env/config takes its sessions with it). */
  private valid(row: SessionRow): boolean {
    return row.expires_at >= Date.now() && this.admins().some((a) => a.kind === row.kind && a.address === row.address);
  }

  private get sessionMs(): number {
    return this.config.sessionHours * 3600_000;
  }

  /** Whether what let a long-lived connection in still would: its session or API key may have been ended since. */
  stillValid(p: Principal | null): boolean {
    if (p?.sessionId) {
      const row = this.store.db.prepare("SELECT * FROM sessions WHERE id = ?").get(p.sessionId) as SessionRow | undefined;
      return row !== undefined && this.valid(row);
    }
    if (p?.keyId) {
      const key = getKey(this.store, p.keyId);
      return key !== null && key.scope === p.scope && !hasExpired(key.bounds);
    }
    return p?.kind === "local";
  }

  /** The signed-in browsers of every owner wallet: this one first, then the latest seen. */
  sessions(current: Principal): AuthSession[] {
    const iso = (ms: number) => new Date(ms).toISOString();
    return (this.store.db.prepare("SELECT * FROM sessions").all() as unknown as SessionRow[])
      .filter((s) => this.valid(s))
      .map((s) => {
        const created = s.created_at ?? s.expires_at - this.sessionMs;
        return {
          id: s.id,
          kind: s.kind,
          address: s.address,
          userAgent: s.user_agent,
          createdAt: iso(created),
          lastSeenAt: iso(s.last_seen_at ?? created),
          expiresAt: iso(s.expires_at),
          current: s.id === current.sessionId,
        };
      })
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt.localeCompare(a.lastSeenAt));
  }

  /** Whether a session (this one, or any) started after the caller's own; in the same millisecond counts as after. */
  startedAfter(current: Principal, id?: string): boolean {
    const sessions = this.sessions(current);
    const own = sessions.find((s) => s.current)?.createdAt;
    return sessions.some((s) => !s.current && (id === undefined || s.id === id) && (own === undefined || s.createdAt >= own));
  }

  /** Ends one session by its id; false when there is none. */
  endSession(id: string): boolean {
    return this.store.db.prepare("DELETE FROM sessions WHERE id = ?").run(id).changes > 0;
  }

  /** Ends every session but the current one; returns how many. */
  endOtherSessions(current: Principal): number {
    return Number(this.store.db.prepare("DELETE FROM sessions WHERE id IS NOT ?").run(current.sessionId ?? null).changes);
  }

  logout(token: string | undefined): void {
    if (token) this.store.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  /** Adds the signing wallet as another owner. `owner` is the signed-in session that requested the challenge. */
  async link(owner: Principal, req: { kind: Admin["kind"]; address: string; message: string; signature: string }, host: string): Promise<Admin> {
    const address = await this.consume(req, "link", ownerKey(owner), host);
    const added: Admin = { kind: req.kind, address };
    if (this.admins().some((a) => sameAdmin(a, added))) throw new AdminError(409, "already_linked", "This wallet is already linked");
    this.store.setKv("admins", [...(this.store.getKv<Admin[]>("admins") ?? []), added]);
    return added;
  }

  /** The linked wallet at this address, if it may be removed: never the wallet in use, never the last one. */
  removable(owner: Principal, kind: Admin["kind"], rawAddress: string): Admin {
    const target: Admin = { kind, address: normalize(kind, rawAddress) };
    const admins = this.admins();
    if (!admins.some((a) => sameAdmin(a, target))) throw new AdminError(404, "not_found", "That wallet is not linked");
    if (owner.kind === target.kind && owner.address === target.address) throw new AdminError(409, "current_wallet", "You are signed in with this wallet");
    if (admins.length <= 1) throw new AdminError(409, "last_owner", "At least one sign-in wallet is required");
    if (this.configured().some((a) => sameAdmin(a, target)))
      throw new AdminError(409, "configured", "This wallet is set in DIVERSIFY_ADMIN_ADDRESSES; remove it there");
    return target;
  }

  /** Removes a linked wallet and ends its sessions. */
  unlink(owner: Principal, kind: Admin["kind"], rawAddress: string): Admin {
    const target = this.removable(owner, kind, rawAddress);
    this.store.setKv(
      "admins",
      (this.store.getKv<Admin[]>("admins") ?? []).filter((a) => !sameAdmin(a, target)),
    );
    this.store.db.prepare("DELETE FROM sessions WHERE address = ? AND kind = ?").run(target.address, target.kind);
    return target;
  }

  /** Told of every accepted request with a key: the MCP server names itself in its User-Agent. */
  noteAgent(keyId: string, userAgent: string | undefined): void {
    if (userAgent?.startsWith("diversify-mcp/")) this.agents.set(keyId, new Date().toISOString());
  }

  agentSeenAt(keyId: string): string | null {
    return this.agents.get(keyId) ?? null;
  }

  /** `door`: the request came in from the internet, where only a key made for it counts (ADR 0023). */
  apiKey(secret: string, door = false): Principal | null {
    const key = keyByHash(this.store, sha256(secret));
    if (!key || hasExpired(key.bounds) || (door && !key.remote)) return null;
    const now = Date.now();
    if (!(now - Date.parse(key.lastUsedAt ?? "") < KEY_USED_EVERY_MS))
      this.store.db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").run(new Date(now).toISOString(), key.id);
    return { kind: "apikey", address: null, scope: key.scope, keyId: key.id, keyName: key.name };
  }
}

interface SessionRow {
  id: string;
  address: string;
  kind: Admin["kind"];
  expires_at: number;
  created_at: number | null;
  last_seen_at: number | null;
  user_agent: string | null;
}

export class AuthError extends Error {}

/** A refused owner-list change; the routes turn it into an HTTP status. */
export class AdminError extends Error {
  status: 404 | 409;
  code: string;
  constructor(status: 404 | 409, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function normalize(kind: Admin["kind"], address: string): string {
  if (kind === "evm") {
    if (!isAddress(address, { strict: false })) throw new AuthError("Invalid EVM address");
    return address.toLowerCase();
  }
  if (base58Decode(address)?.length !== 32) throw new AuthError("Invalid Solana address");
  return address;
}

async function verifyEvm(address: string, message: string, signature: string): Promise<boolean> {
  if (!/^0x[0-9a-fA-F]+$/.test(signature)) return false;
  try {
    return await verifyMessage({ address: getAddress(address), message, signature: signature as `0x${string}` });
  } catch {
    return false;
  }
}

function verifySolana(address: string, message: string, signature: string): boolean {
  const sig = base58Decode(signature);
  const pub = base58Decode(address);
  if (!sig || sig.length !== 64 || !pub) return false;
  try {
    return ed25519.verify(sig, new TextEncoder().encode(message), pub);
  } catch {
    return false;
  }
}

/** A setup code as compared: people retype it without the hyphens or in lower case. */
const codeCharacters = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58Decode(s: string): Uint8Array | null {
  if (!s || s.length > 128) return null;
  let n = 0n;
  for (const c of s) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const c of s) {
    if (c !== "1") break;
    bytes.unshift(0);
  }
  return new Uint8Array(bytes);
}
