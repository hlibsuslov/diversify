/**
 * Whatever reads a wallet's free money and then claims it (a funding, a withdrawal, a bridge) takes the wallet's turn: two of them
 * side by side would both read the same free balance and both claim it. The key is the wallet, not the strategy: strategies on one
 * wallet draw from the same balance.
 */
const turns = new Map<string, Promise<void>>();
export async function walletTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (turns.get(key) ?? Promise.resolve()).then(fn);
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
