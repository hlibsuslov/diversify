import { normalizeAsset, type ChainKey } from "./chains.ts";

export interface BasketLine {
  token: string;
  weightBps: number;
}

export interface BasketDiff {
  added: BasketLine[];
  removed: BasketLine[];
  reweighted: { token: string; fromBps: number; toBps: number }[];
}

/**
 * What changed between two versions of a basket. A token is the same token whenever chain and address are the same
 * (EVM addresses compare without case), whatever its symbol or name says today.
 */
export function diffBasket(chain: ChainKey, before: readonly BasketLine[], after: readonly BasketLine[]): BasketDiff {
  const key = (token: string) => normalizeAsset(chain, token);
  const was = new Map(before.map((i) => [key(i.token), i.weightBps]));
  const now = new Map(after.map((i) => [key(i.token), i.weightBps]));
  const added: BasketLine[] = [];
  const reweighted: BasketDiff["reweighted"] = [];
  for (const [token, weightBps] of now) {
    const old = was.get(token);
    if (old === undefined) added.push({ token, weightBps });
    else if (old !== weightBps) reweighted.push({ token, fromBps: old, toBps: weightBps });
  }
  const removed = [...was].filter(([token]) => !now.has(token)).map(([token, weightBps]) => ({ token, weightBps }));
  return { added, removed, reweighted };
}

export const basketDiffIsEmpty = (d: BasketDiff): boolean => d.added.length === 0 && d.removed.length === 0 && d.reweighted.length === 0;
