import type { ChainKey } from "@diversify/shared";
import { addRow, type WeightRow } from "./weight-math";

/**
 * Tokens picked in the token picker dialog, added to the basket in the order they were picked. Rows still waiting for a
 * token get one first (preferring a row on its network), keeping their share; every other token comes as a new row the way `addRow` adds one: an equal
 * share of the new total, taken from the rows not pinned. `chain`: the tokens are on a chain other than the basket's own.
 */
export function addTokens(rows: readonly WeightRow[], tokens: readonly string[], chain?: ChainKey): WeightRow[] {
  let next = [...rows];
  for (const token of tokens) {
    const matching = next.findIndex((r) => r.token === "" && r.chain === chain);
    const waiting = matching >= 0 ? matching : next.findIndex((r) => r.token === "");
    next =
      waiting >= 0 ? next.map((r, i) => (i === waiting ? { token, bps: r.bps, pinned: r.pinned, ...(chain && { chain }) } : r)) : addRow(next, token, chain);
  }
  return next;
}

/** How many tokens the picker may still add: the free places, plus the rows still waiting for a token. */
export function roomFor(rows: readonly WeightRow[], max: number): number {
  return Math.max(0, max - rows.filter((r) => r.token !== "").length);
}
