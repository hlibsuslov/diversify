import { randomBytes, randomInt } from "node:crypto";
import type { DeviceLoginRequest, DeviceLoginStarted } from "@diversify/shared";
import { dropFromBusiest, network, sha256, type Principal } from "./auth.ts";

const TTL_MS = 10 * 60_000;
const MAX_PENDING = 128;
/** How often the terminal may ask, seconds. */
const INTERVAL_S = 2;
/** No vowels (no words) and nothing that looks like something else when read off a screen. */
const LETTERS = "BCDFGHJKLMNPQRSTVWXZ";

interface Pending {
  userCode: string;
  name: string;
  ip: string;
  network: string;
  startedAt: number;
  expires: number;
  /** The owner who confirmed it. */
  by: Principal | null;
}

const letters = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();

/**
 * Signing in a terminal (the flow of RFC 8628): the terminal shows a short code, the owner types it in the panel and confirms with
 * the master password, and the terminal gets an owner session of its own. The terminal never sees the wallet or the password.
 * In memory only: a restart forgets what was pending, and the terminal asks again.
 */
export class DeviceLogins {
  /** By the hash of the terminal's secret; the short code alone gets nobody a session. */
  private pending = new Map<string, Pending>();

  start(name: string, ip: string): DeviceLoginStarted {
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
      userCode,
      name: clean || "a terminal",
      ip,
      network: network(ip),
      startedAt: now,
      expires: now + TTL_MS,
      by: null,
    });
    return {
      deviceCode,
      userCode: `${userCode.slice(0, 4)}-${userCode.slice(4)}`,
      expiresAt: new Date(now + TTL_MS).toISOString(),
      intervalSeconds: INTERVAL_S,
    };
  }

  /** What the owner is about to let in, or null when the code is unknown, expired or answered. */
  request(userCode: string): DeviceLoginRequest | null {
    const p = this.find(userCode);
    return p && p.by === null ? { name: p.name, ip: p.ip, startedAt: new Date(p.startedAt).toISOString() } : null;
  }

  approve(userCode: string, by: Principal): boolean {
    const p = this.find(userCode);
    if (!p || p.by !== null) return false;
    p.by = by;
    return true;
  }

  /** "Sign out everywhere else" covers a terminal that was let in but has not asked again yet. How many there were. */
  withdrawApprovals(): number {
    const granted = [...this.pending].filter(([, p]) => p.by !== null);
    for (const [k] of granted) this.pending.delete(k);
    return granted.length;
  }

  /** The terminal's question. An answer is given once. */
  take(deviceCode: string): { status: "pending" | "expired" } | { status: "approved"; by: Principal; name: string } {
    this.forgetExpired();
    const key = sha256(deviceCode);
    const p = this.pending.get(key);
    if (!p) return { status: "expired" };
    if (p.by === null) return { status: "pending" };
    this.pending.delete(key);
    return { status: "approved", by: p.by, name: p.name };
  }

  private find(userCode: string): Pending | undefined {
    this.forgetExpired();
    const typed = letters(userCode);
    return [...this.pending.values()].find((p) => p.userCode === typed);
  }

  private forgetExpired(): void {
    const now = Date.now();
    for (const [k, p] of this.pending) if (p.expires <= now) this.pending.delete(k);
  }
}
