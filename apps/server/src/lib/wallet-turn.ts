/**
 * Whatever reads a wallet's free money and then claims it (a funding, a withdrawal, a bridge) takes the wallet's turn: two of them
 * side by side would both read the same free balance and both claim it. The key is the wallet, not the strategy: strategies on one
 * wallet draw from the same balance.
 *
 * With `timeoutMs` a turn that takes longer (a hung RPC) is given up: the caller gets a TurnTimeoutError, the next turn runs, and
 * `signal` tells the dropped one it no longer holds the turn, so it must not write what it read (check `signal.aborted` before any
 * write). A caller that writes without checking must not pass a timeout.
 */
export class TurnTimeoutError extends Error {
  constructor(key: string, ms: number) {
    super(`The turn of wallet ${key} took more than ${ms} ms and was given up`);
  }
}

const turns = new Map<string, Promise<void>>();
export async function walletTurn<T>(key: string, fn: (signal: AbortSignal) => Promise<T>, opts: { timeoutMs?: number } = {}): Promise<T> {
  const abort = new AbortController();
  const run = (turns.get(key) ?? Promise.resolve()).then(() => {
    const work = fn(abort.signal);
    if (opts.timeoutMs === undefined) return work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new TurnTimeoutError(key, opts.timeoutMs!));
      }, opts.timeoutMs);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  });
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  turns.set(key, settled);
  try {
    return await run;
  } finally {
    if (turns.get(key) === settled) turns.delete(key);
  }
}
