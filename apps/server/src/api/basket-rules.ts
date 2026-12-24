import {
  type Basket,
  CASH,
  type BasketInput,
  CHAINS,
  type ChainKey,
  basketHold,
  sameShare,
  NATIVE,
  normalizeAsset,
  type BasketDiff,
  type BasketItem,
} from "@diversify/shared";
import type { App } from "../app.ts";
import { HttpError } from "./request.ts";
import { placementToken } from "../engine/placement.ts";

/** What a basket has to meet before it is saved, and how a saved one and its change are told. */

/** `before`: the basket as saved, whose tokens stay whatever their listing: this check is about what is added. */
export async function validateBasket(app: App, input: BasketInput, before: Pick<Basket, "chain" | "items"> | null = null): Promise<BasketInput> {
  if (!app.chains.enabled(input.chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[input.chain].name} is disabled on this server`);
  const had = new Set((before?.items ?? []).flatMap((i) => [i.token, ...(i.alternatives ?? [])].map((t) => `${i.chain ?? before!.chain}:${t}`)));
  const paired = new Set((before?.items ?? []).flatMap((i) => (i.alternatives ?? []).map((a) => `${i.chain ?? before!.chain}:${i.token}>${a}`)));
  const items = [];
  const listed = new Set<string>();
  for (const item of input.items) {
    if (item.token === CASH) {
      items.push(item);
      continue;
    }
    // An item names its chain only when it is not the basket's own, so a basket on one chain is stored as it always was.
    const chain = item.chain ?? input.chain;
    if (!app.chains.enabled(chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server`);
    const d = app.chains.get(chain);
    if (item.token === NATIVE || !d.isValidAddress(item.token)) throw new HttpError(400, "bad_token", `Invalid token address: ${item.token}`);
    const token = normalizeAsset(chain, item.token);
    await app.catalog.ensure(chain, token).catch((err) => {
      throw new HttpError(400, "bad_token", `Can't read token ${item.token}: ${(err as Error).message}`);
    });
    // Logical baskets: the owner's own list of other tokens for the same thing, each a real token of the item's chain.
    const alternatives: string[] = [];
    for (const alt of item.alternatives ?? []) {
      if (alt === NATIVE || alt === CASH || !d.isValidAddress(alt)) throw new HttpError(400, "bad_token", `Invalid alternative token address: ${alt}`);
      const normal = normalizeAsset(chain, alt);
      await app.catalog.ensure(chain, normal).catch((err) => {
        throw new HttpError(400, "bad_token", `Can't read token ${alt}: ${(err as Error).message}`);
      });
      alternatives.push(normal);
    }
    // The same token twice, one naming the basket's chain and one not, is only seen once the chain is filled in.
    for (const t of [token, ...alternatives]) {
      if (listed.has(`${chain}:${t}`)) throw new HttpError(400, "bad_token", `A token can be listed once, as an item or as one alternative: ${t}`);
      listed.add(`${chain}:${t}`);
      const row = app.store.getToken(chain, t)!;
      const saved = had.has(`${chain}:${t}`);
      const hold = basketHold(row);
      if (hold && (!saved || hold.code === "lookalike"))
        throw new HttpError(
          400,
          hold.code,
          saved ? `${row.symbol} (${t}) can't stay in a basket: ${hold.reason}` : `${row.symbol} (${t}) can't be added to a basket: ${hold.reason}`,
          saved ? "Remove it from the basket, then save." : undefined,
        );
    }
    const own = app.store.getToken(chain, token)!;
    for (const a of alternatives) {
      const alt = app.store.getToken(chain, a)!;
      if ((own.stock || alt.stock) && !sameShare(own, alt) && !paired.has(`${chain}:${token}>${a}`))
        throw new HttpError(400, "other_share", `${alt.symbol} can't be an alternative of ${own.symbol}: it is not a token of the same share`);
    }
    items.push({ token, weightBps: item.weightBps, ...(chain !== input.chain ? { chain } : {}), ...(alternatives.length ? { alternatives } : {}) });
  }
  return { ...input, items };
}

/** Tokens of a saved basket that no trusted source confirms (placement rule 1): the owner may hold them, and is told. */
const unverifiedIn = (app: App, b: Basket) =>
  b.items
    .flatMap((i) => (i.token === CASH ? [] : [i.token, ...(i.alternatives ?? [])].map((token) => ({ chain: i.chain ?? b.chain, token }))))
    .flatMap((ref) => {
      const t = CHAINS[ref.chain].testnet ? null : app.store.getToken(ref.chain, ref.token);
      return t && !placementToken(t).verified ? [{ ...ref, symbol: t.symbol }] : [];
    });

/** The saved basket as answered, its unverified tokens named; the ones just added are also written down as a warning. */
export function savedAnswer(app: App, b: Basket, before: Pick<Basket, "chain" | "items"> | null): Basket {
  const unverified = unverifiedIn(app, b);
  const had = new Set((before?.items ?? []).flatMap((i) => [i.token, ...(i.alternatives ?? [])].map((t) => `${i.chain ?? before!.chain}:${t}`)));
  const added = unverified.filter((u) => !had.has(`${u.chain}:${u.token}`));
  if (added.length > 0)
    app.bus.log(
      "warn",
      "baskets",
      `Basket '${b.name}' has tokens whose address is not verified: ${added.map((u) => `${u.symbol} on ${CHAINS[u.chain].name}`).join(", ")}`,
      { basketId: b.id, tokens: added },
    );
  return { ...b, ...(unverified.length ? { unverified } : {}) };
}

/** The alternatives of every item, as one comparable string. */
export const alternativesOf = (items: BasketItem[]): string =>
  JSON.stringify(
    items
      .map((i) => [i.token.toLowerCase(), (i.alternatives ?? []).map((a) => a.toLowerCase())] as const)
      // The order of the items is the owner's layout; the order of one item's alternatives is its priority and counts.
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

/** "removed AAA, BBB; added CCC; AAA 20% → 30%" for the log. */
export function describeDiff(app: App, chain: ChainKey, diff: BasketDiff): string {
  const name = (token: string) => (token === CASH ? "stablecoins" : (app.store.getToken(chain, token)?.symbol ?? `${token.slice(0, 6)}…`));
  const pct = (bps: number) => `${bps / 100}%`;
  return [
    diff.removed.length ? `removed ${diff.removed.map((i) => name(i.token)).join(", ")}` : "",
    diff.added.length ? `added ${diff.added.map((i) => `${name(i.token)} ${pct(i.weightBps)}`).join(", ")}` : "",
    diff.reweighted.length ? `weights ${diff.reweighted.map((i) => `${name(i.token)} ${pct(i.fromBps)} → ${pct(i.toBps)}`).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}
