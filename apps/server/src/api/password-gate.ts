import type { FastifyRequest } from "fastify";
import { VaultError } from "../vault/vault.ts";

const MAX_WRONG = 5;
const WINDOW_MS = 60_000;

export class TooManyPasswordsError extends Error {
  constructor() {
    super("Too many wrong passwords: wait a minute, then try again");
  }
}

/**
 * The one way the API asks the vault about the master password. Wrong answers are counted together for all routes, because a
 * limit per route lets a thief go on guessing at the next one; and per caller, so the guesses made with a stolen session do not
 * pause the owner's. test/auth/password-gate.test.ts fails for a route that goes around it.
 */
export class PasswordGate {
  private wrong = new Map<string, number[]>();

  /** Runs `ask`, which checks the password; what it throws goes through `refused`, which logs it and gives the answer to send. */
  async check<T>(req: FastifyRequest, ask: () => Promise<T>, refused: (err: unknown) => unknown): Promise<T> {
    const since = Date.now() - WINDOW_MS;
    for (const [k, times] of this.wrong) if (times.every((at) => at <= since)) this.wrong.delete(k);
    const key = caller(req);
    const times = (this.wrong.get(key) ?? []).filter((at) => at > since);
    this.wrong.set(key, times);
    if (times.length >= MAX_WRONG) throw new TooManyPasswordsError();
    // Counted before the check, which takes a while: guesses sent at once must not all get in. Taken back unless it was wrong.
    const now = Date.now();
    times.push(now);
    const takeBack = () => {
      const current = this.wrong.get(key);
      const i = current?.indexOf(now) ?? -1;
      if (i >= 0) current!.splice(i, 1);
    };
    try {
      const result = await ask();
      takeBack();
      return result;
    } catch (err) {
      if (!(err instanceof VaultError && err.code === "wrong_password")) takeBack();
      throw refused(err);
    }
  }
}

/** API keys share one count: a session can make as many as it likes. */
function caller(req: FastifyRequest): string {
  if (req.principal?.kind === "apikey") return "apikeys";
  return limitKey(req);
}

/** Whose requests a rate limit counts: a signed-in browser's own, else the address's. */
export function limitKey(req: FastifyRequest): string {
  return req.principal?.sessionId ? `session:${req.principal.sessionId}` : req.ip;
}
