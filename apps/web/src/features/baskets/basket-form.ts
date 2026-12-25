import { CASH, ChainKey, type Basket } from "@diversify/shared";
import { fingerprint } from "@/lib/drafts";
import { allocated, equalWeights, rowKey, TOTAL, type WeightRow } from "./weight-math";

/** Everything the basket editor edits; also what its draft keeps. */
export interface BasketForm {
  name: string;
  chain: ChainKey;
  sector: string;
  description: string;
  rows: WeightRow[];
}

export interface BasketSeed {
  chain?: ChainKey;
  token?: string;
}

/** What the basket editor opens on: a saved basket, a new one (with a seed from the catalog, maybe), or a duplicate. */
export interface BasketTarget {
  basket?: Basket;
  seed?: BasketSeed;
  /** Duplicate: a new basket filled with `of`'s contents. */
  copy?: { of: Basket; name: string };
}

/** The form a basket editor opens with: the saved basket, or a new one (with a token from the catalog, or two empty rows). */
export function initialForm(basket: Basket | undefined, seed: BasketSeed | undefined): BasketForm {
  if (basket) {
    return {
      name: basket.name,
      chain: basket.chain,
      sector: basket.sector,
      description: basket.description,
      rows: basket.items.map((i) => ({
        token: i.token,
        bps: i.weightBps,
        pinned: 0,
        ...(i.chain ? { chain: i.chain } : {}),
        ...(i.alternatives?.length ? { alternatives: i.alternatives } : {}),
      })),
    };
  }
  return {
    name: "",
    chain: seed?.chain ?? "ethereum",
    sector: "",
    description: "",
    rows: seed?.token ? [{ token: seed.token, bps: TOTAL, pinned: 0 }] : equalWeights(2).map((bps) => ({ token: "", bps, pinned: 0 })),
  };
}

/** What Save sends, before the shared schema checks it. The same choices always give the same payload. */
export function basketPayload(form: BasketForm) {
  return {
    name: form.name.trim(),
    chain: form.chain,
    description: form.description.trim(),
    sector: form.sector.trim(),
    items: form.rows.map((r) => ({
      token: r.token,
      weightBps: r.bps,
      ...(r.chain ? { chain: r.chain } : {}),
      ...(r.alternatives?.length ? { alternatives: r.alternatives } : {}),
    })),
  };
}

/** Fingerprint of a saved basket, for its draft: a draft made from another one is stale. */
export const basketBase = (basket: Basket): string => fingerprint(basketPayload(initialForm(basket, undefined)));

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

function rowOf(raw: unknown): WeightRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.token !== "string" || !Number.isInteger(r.bps) || !Number.isInteger(r.pinned)) return null;
  const bps = r.bps as number;
  const pinned = r.pinned as number;
  if (bps < 0 || bps > TOTAL || pinned < 0) return null;
  if (r.alternatives !== undefined && !isStrings(r.alternatives)) return null;
  const chain = r.chain === undefined ? undefined : ChainKey.safeParse(r.chain);
  if (chain && !chain.success) return null;
  return {
    token: r.token,
    bps,
    pinned,
    ...(chain ? { chain: chain.data } : {}),
    ...(isStrings(r.alternatives) && r.alternatives.length ? { alternatives: [...r.alternatives] } : {}),
  };
}

/**
 * Stored draft values back in the form's shape, or null when they don't make a basket the editor can show: an unknown chain, a
 * damaged row, or weights that do not add up to 100%.
 */
export function sanitizeBasketDraft(raw: unknown): BasketForm | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const chain = ChainKey.safeParse(r.chain);
  if (!chain.success || !Array.isArray(r.rows) || r.rows.length === 0) return null;
  const rows = r.rows.map(rowOf);
  if (rows.some((x) => x === null)) return null;
  const valid = rows as WeightRow[];
  if (allocated(valid) !== TOTAL) return null;
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return { name: text(r.name), chain: chain.data, sector: text(r.sector), description: text(r.description), rows: valid };
}

/**
 * The rows an edit took a pin from: pinned before, free after, with another share. The editor names them, so a pinned weight never
 * changes without a word. Rows are matched by what they hold (a token, the stablecoin share); an empty row can't be matched.
 */
export function releasedPins(before: readonly WeightRow[], after: readonly WeightRow[]): string[] {
  const out: string[] = [];
  for (const row of after) {
    if (!row.token || row.pinned > 0) continue;
    const was = before.find((b) => b.token === row.token && b.chain === row.chain);
    if (was && was.pinned > 0 && was.bps !== row.bps) out.push(rowKey(row));
  }
  return out;
}

/** How much of the basket is pinned, how much the free rows share, and how many rows have nothing yet. */
export function weightSummary(rows: readonly WeightRow[]): { total: number; pinned: number; pinnedRows: number; zeroRows: number } {
  const pinnedRows = rows.filter((r) => r.pinned > 0);
  return {
    total: allocated(rows),
    pinned: allocated(pinnedRows),
    pinnedRows: pinnedRows.length,
    zeroRows: rows.filter((r) => r.bps === 0).length,
  };
}

/** The stablecoin share is always listed last; the rest keep their order. Each entry keeps the row's index in the form. */
export const orderedEntries = (rows: readonly WeightRow[]) =>
  rows.map((row, i) => ({ row, i })).sort((a, b) => Number(a.row.token === CASH) - Number(b.row.token === CASH));
