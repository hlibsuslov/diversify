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
  type Token,
  type UnverifiedTokens,
} from "@diversify/shared";
import type { z } from "zod";
import type { App } from "../app.ts";
import { errorMessage } from "../chains/registry.ts";
import { HttpError } from "./request.ts";
import { placementToken } from "../engine/placement.ts";

/** What a basket has to meet before it is saved, and how a saved one and its change are told. */

type Unverified = z.infer<typeof UnverifiedTokens>[number];

/** How a token is read: `catalog.ensure` stores one it did not know, `catalog.look` leaves everything as it was. */
export type ReadToken = (chain: ChainKey, token: string) => Promise<Token>;

/** A token of a basket, by its address as stored. */
type Listed = { address: string; row: Token };

const keysOf = (b: Pick<Basket, "chain" | "items">, of: (i: BasketItem) => string[]) =>
  new Set(b.items.flatMap((i) => of(i).map((k) => `${i.chain ?? b.chain}:${k}`)));

function assertChainOn(app: App, chain: ChainKey): void {
  if (!app.chains.enabled(chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server`);
}

/** The item's token and its alternatives, in that order; the alternatives are the owner's own list of other tokens for the same thing. */
async function readItem(app: App, item: BasketItem, chain: ChainKey, read: ReadToken): Promise<[Listed, ...Listed[]]> {
  const d = app.chains.get(chain);
  const readOne = async (asked: string): Promise<Listed> => {
    const address = normalizeAsset(chain, asked);
    const row = await read(chain, address).catch((err) => {
      throw new HttpError(400, "bad_token", `Can't read token ${asked}: ${errorMessage(err)}`);
    });
    return { address, row };
  };
  if (item.token === NATIVE || !d.isValidAddress(item.token)) throw new HttpError(400, "bad_token", `Invalid token address: ${item.token}`);
  const tokens: [Listed, ...Listed[]] = [await readOne(item.token)];
  for (const alt of item.alternatives ?? []) {
    if (alt === NATIVE || alt === CASH || !d.isValidAddress(alt)) throw new HttpError(400, "bad_token", `Invalid alternative token address: ${alt}`);
    tokens.push(await readOne(alt));
  }
  return tokens;
}

/** A known look-alike is refused even where it was saved before; a listing the engine can't follow only where it is added. */
function assertMayHold({ address, row }: Listed, saved: boolean): void {
  const hold = basketHold(row);
  if (hold && (!saved || hold.code === "lookalike"))
    throw new HttpError(
      400,
      hold.code,
      saved ? `${row.symbol} (${address}) can't stay in a basket: ${hold.reason}` : `${row.symbol} (${address}) can't be added to a basket: ${hold.reason}`,
      saved ? "Remove it from the basket, then save." : undefined,
    );
}

/**
 * The basket as it is stored, or the refusal of its first fault. The one check behind saving a basket and behind checking one, which
 * differ in `read` alone. `before`: the basket as saved, whose tokens stay whatever their listing: this check is about what is added.
 */
export async function validateBasket(
  app: App,
  input: BasketInput,
  before: Pick<Basket, "chain" | "items"> | null = null,
  read: ReadToken = (chain, token) => app.catalog.ensure(chain, token),
): Promise<BasketInput> {
  assertChainOn(app, input.chain);
  const saved = before ?? { chain: input.chain, items: [] };
  const had = keysOf(saved, (i) => [i.token, ...(i.alternatives ?? [])]);
  const paired = keysOf(saved, (i) => (i.alternatives ?? []).map((a) => `${i.token}>${a}`));
  const items: BasketItem[] = [];
  const listed = new Set<string>();
  for (const item of input.items) {
    if (item.token === CASH) {
      items.push(item);
      continue;
    }
    // An item names its chain only when it is not the basket's own, so a basket on one chain is stored as it always was.
    const chain = item.chain ?? input.chain;
    assertChainOn(app, chain);
    const [own, ...others] = await readItem(app, item, chain, read);
    // The same token twice, one naming the basket's chain and one not, is only seen once the chain is filled in.
    for (const t of [own, ...others]) {
      const key = `${chain}:${t.address}`;
      if (listed.has(key)) throw new HttpError(400, "bad_token", `A token can be listed once, as an item or as one alternative: ${t.address}`);
      listed.add(key);
      assertMayHold(t, had.has(key));
    }
    for (const alt of others)
      if ((own.row.stock || alt.row.stock) && !sameShare(own.row, alt.row) && !paired.has(`${chain}:${own.address}>${alt.address}`))
        throw new HttpError(400, "other_share", `${alt.row.symbol} can't be an alternative of ${own.row.symbol}: it is not a token of the same share`);
    const alternatives = others.map((t) => t.address);
    items.push({
      token: own.address,
      weightBps: item.weightBps,
      ...(chain !== input.chain ? { chain } : {}),
      ...(alternatives.length ? { alternatives } : {}),
    });
  }
  return { ...input, items };
}

/** Every token of a basket, alternatives too, with its chain. */
export const tokensOf = (b: Pick<Basket, "chain" | "items">): { chain: ChainKey; token: string }[] =>
  b.items.flatMap((i) => (i.token === CASH ? [] : [i.token, ...(i.alternatives ?? [])].map((token) => ({ chain: i.chain ?? b.chain, token }))));

/** Tokens of a basket that no trusted source confirms (placement rule 1): the owner may hold them, and is told. */
export const unverifiedIn = (b: Pick<Basket, "chain" | "items">, tokenOf: (chain: ChainKey, token: string) => Token | null): Unverified[] =>
  tokensOf(b).flatMap((ref) => {
    const t = CHAINS[ref.chain].testnet ? null : tokenOf(ref.chain, ref.token);
    return t && !placementToken(t).verified ? [{ ...ref, symbol: t.symbol }] : [];
  });

/** The saved basket as answered, its unverified tokens named; the ones just added are also written down as a warning. */
export function savedAnswer(app: App, b: Basket, before: Pick<Basket, "chain" | "items"> | null): Basket {
  const unverified = unverifiedIn(b, (chain, token) => app.store.getToken(chain, token));
  const had = new Set(before ? tokensOf(before).map((t) => `${t.chain}:${t.token}`) : []);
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
