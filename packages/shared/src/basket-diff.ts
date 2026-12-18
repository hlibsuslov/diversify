import { normalizeAsset, type ChainKey } from "./chains.ts";

export interface BasketLine {
  token: string;
  weightBps: number;
  /** The token's chain when it is not the basket's own (a basket across chains). */
  chain?: ChainKey | undefined;
}

export interface BasketDiff {
  added: BasketLine[];
  removed: BasketLine[];
  reweighted: { token: string; fromBps: number; toBps: number; chain?: ChainKey }[];
}

/**
 * What changed between two versions of a basket. A token is the same token whenever chain and address are the same
 * (EVM addresses compare without case), whatever its symbol or name says today. `chain` is the basket's own; a line that names
 * another chain is on that one. Lines on the basket's own chain are reported without a chain, as they always were.
 */
export function diffBasket(chain: ChainKey, before: readonly BasketLine[], after: readonly BasketLine[]): BasketDiff {
  const index = (lines: readonly BasketLine[]) =>
    new Map(
      lines.map((i) => {
        const on = i.chain ?? chain;
        const token = normalizeAsset(on, i.token);
        return [`${on}:${token}`, { token, weightBps: i.weightBps, ...(on !== chain ? { chain: on } : {}) }] as const;
      }),
    );
  const was = index(before);
  const now = index(after);
  const added: BasketLine[] = [];
  const reweighted: BasketDiff["reweighted"] = [];
  for (const [key, line] of now) {
    const old = was.get(key);
    if (old === undefined) added.push(line);
    else if (old.weightBps !== line.weightBps)
      reweighted.push({ token: line.token, fromBps: old.weightBps, toBps: line.weightBps, ...(line.chain ? { chain: line.chain } : {}) });
  }
  const removed = [...was].filter(([key]) => !now.has(key)).map(([, line]) => line);
  return { added, removed, reweighted };
}

export const basketDiffIsEmpty = (d: BasketDiff): boolean => d.added.length === 0 && d.removed.length === 0 && d.reweighted.length === 0;
