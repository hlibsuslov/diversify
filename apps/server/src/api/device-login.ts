import { randomBytes, randomInt } from "node:crypto";
import type { ApiKeyScope, DeviceGrant, DeviceLoginRequest, DeviceLoginStarted, HostedClientId, KeyBounds } from "@diversify/shared";
import { dropFromBusiest, network, sha256, type Principal } from "./auth.ts";

const TTL_MS = 10 * 60_000;
const MAX_PENDING = 128;
/** How often the terminal may ask, seconds. */
const INTERVAL_S = 2;
/** No vowels (no words) and nothing that looks like something else when read off a screen. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

/** The key the owner chose to give, whatever was asked for. */
export interface GrantedKey {
  name: string;
  scope: ApiKeyScope;
  bounds: KeyBounds;
  remote: boolean;
}
interface Asks {
  grant: DeviceGrant;
  scope?: ApiKeyScope | undefined;
}
interface Pending extends Asks {
  /** null for an invitation: there is nothing to confirm by typing a code. */
  userCode: string | null;
  /** The hosted app an invitation is for; only the public door asks with one. */
  client: HostedClientId | null;
  name: string;
  ip: string;
  network: string;
  startedAt: number;
  expires: number;
  /** The owner who confirmed it. */
  by: Principal | null;
  key: GrantedKey | null;
}
type Taken =
  | { status: "pending" | "expired" }
  /** `key` for a terminal that asked for one, else it gets a session. */
  | { status: "approved"; by: Principal; name: string; key: GrantedKey | null };

/** What the owner is told of a terminal: nothing of its code. */
const asked = (p: Pending): DeviceLoginRequest => ({
  name: p.name,
  ip: p.ip,
  startedAt: new Date(p.startedAt).toISOString(),
  grant: p.grant,
  ...(p.scope && { scope: p.scope }),
});

const letters = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();

/**
 * Signing in a terminal (the flow of RFC 8628): the terminal shows a short code, the owner types it in the panel and confirms with
 * the master password, and the terminal gets an owner session of its own, or the API key it asked for. It never sees the wallet or the
 * password.
 * In memory only: a restart forgets what was pending, and the terminal asks again.
 */
export class DeviceLogins {
  /** By the hash of the terminal's secret; the short code alone gets nobody anything. */
  private pending = new Map<string, Pending>();

  start(name: string, ip: string, asks: Asks = { grant: "session" }): DeviceLoginStarted {
    this.forgetExpired();
    if (this.pending.size >= MAX_PENDING) dropFromBusiest(this.pending);
    const deviceCode = randomBytes(32).toString("base64url");
    let userCode: string;
    do userCode = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
    while (this.find(userCode));
    const now = Date.now();
    // It stands in the question the owner answers, so it can only be a name: no spaces or quotes to write a sentence with.
    const clean = name.replace(/[^\p{L}\p{N}@._-]/gu, "").slice(0, 40);
    this.pending.set(sha256(deviceCode), {
      grant: asks.grant,
      scope: asks.scope,
      userCode,
      client: null,
      name: clean || "a terminal",
      ip,
      network: network(ip),
      startedAt: now,
      expires: now + TTL_MS,
      by: null,
      key: null,
    });
    return {
      deviceCode,
      userCode: `${userCode.slice(0, 4)}-${userCode.slice(4)}`,
      expiresAt: new Date(now + TTL_MS).toISOString(),
      intervalSeconds: INTERVAL_S,
    };
  }

  /**
   * The other way round, for a hosted app (ADR 0023): the owner has confirmed already and takes the secret to the app's page. Who holds it
   * gets the key, once, and only through that app.
   */
  invite(client: HostedClientId, by: Principal, ip: string, key: GrantedKey): { code: string; expiresAt: string } {
    this.forgetExpired();
    if (this.pending.size >= MAX_PENDING) dropFromBusiest(this.pending);
    const code = randomBytes(32).toString("base64url");
    const now = Date.now();
    this.pending.set(sha256(code), {
      grant: "key",
      userCode: null,
      client,
      name: client,
      ip,
      network: network(ip),
      startedAt: now,
      expires: now + TTL_MS,
      by,
      key,
    });
    return { code, expiresAt: new Date(now + TTL_MS).toISOString() };
  }

  /** What the owner is about to let in, or null when the code is unknown, expired or answered. */
  request(userCode: string): DeviceLoginRequest | null {
    const p = this.find(userCode);
    if (!p || p.by !== null) return null;
    return asked(p);
  }

  /** The terminals that wait for an answer, newest first, without their codes. An invitation is answered already. */
  waiting(): DeviceLoginRequest[] {
    this.forgetExpired();
    return [...this.pending.values()]
      .filter((p) => p.userCode !== null && p.by === null)
      .reverse()
      .map(asked);
  }

  /** False when there is nothing (any more) to confirm, or when it asked for the other kind of access. */
  approve(userCode: string, by: Principal, key: GrantedKey | null = null): boolean {
    const p = this.find(userCode);
    if (!p || p.by !== null || (p.grant === "key") !== (key !== null)) return false;
    p.by = by;
    p.key = key;
    return true;
  }

  /** "Sign out everywhere else" covers a terminal that was let in but has not asked again yet. How many there were. */
  withdrawApprovals(): number {
    const granted = [...this.pending].filter(([, p]) => p.by !== null);
    for (const [k] of granted) this.pending.delete(k);
    return granted.length;
  }

  /** The terminal's question, or the public door's for a hosted app. An answer is given once; a code of the other kind stays as it was. */
  take(deviceCode: string, client: HostedClientId | null = null): Taken {
    this.forgetExpired();
    const key = sha256(deviceCode);
    const p = this.pending.get(key);
    if (!p || p.client !== client) return { status: "expired" };
    if (p.by === null) return { status: "pending" };
    this.pending.delete(key);
    return { status: "approved", by: p.by, name: p.name, key: p.key };
  }

  private find(userCode: string): Pending | undefined {
    this.forgetExpired();
    const typed = letters(userCode);
    return [...this.pending.values()].find((p) => p.userCode !== null && p.userCode === typed);
  }

  private forgetExpired(): void {
    const now = Date.now();
    for (const [k, p] of this.pending) if (p.expires <= now) this.pending.delete(k);
  }
}
