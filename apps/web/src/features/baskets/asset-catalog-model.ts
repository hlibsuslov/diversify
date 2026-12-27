/** How a catalog row reads, as plain data (test/asset-catalog-model.test.ts). The ranking and its reasons come from the server. */
import { type AssetCatalogRow, type MeasureWait, ownSizeUsd, type PlacementWhy, type UnderlyingKey } from "@diversify/shared";
import type { Locale } from "@/lib/i18n";
import { UNDERLYINGS_UK } from "@/lib/i18n/underlyings";

/** One row's share of the typical batch, for a token whose weight isn't set yet. */
export const typicalSliceUsd = (batchUsd: number, rows: number): number => ownSizeUsd(Math.max(0.1, batchUsd / Math.max(1, rows)));

/** The option a row speaks for: the best, else the first in rank order. */
export const rowOption = (r: AssetCatalogRow) => r.best ?? r.candidate;

/** One buy's cost; null when it isn't measured at this size. */
export function catalogCost(r: AssetCatalogRow): { usd: number; pct: number } | null {
  const o = rowOption(r);
  return o?.costUsd != null && o.costPct != null ? { usd: o.costUsd, pct: o.costPct } : null;
}

export type CatalogStatus =
  | { kind: "fine" }
  | { kind: "closed" }
  | { kind: "queued"; position: number | null }
  | { kind: "unmeasured"; wait: MeasureWait | null }
  | { kind: "blocked"; why: PlacementWhy };

export function catalogStatus(r: AssetCatalogRow): CatalogStatus {
  if (r.best) return { kind: "fine" };
  const code = r.why?.code;
  if (code === "market_closed") return { kind: "closed" };
  if (!r.why || code === "not_measured" || code === "outdated")
    return r.queued && !r.wait ? { kind: "queued", position: r.position } : { kind: "unmeasured", wait: r.wait };
  return { kind: "blocked", why: r.why };
}

/** The venue's smallest order, when this buy is under it. */
export function minBuyShown(r: AssetCatalogRow, buyUsd: number): number | null {
  const min = rowOption(r)?.minBuy?.usd;
  return min !== undefined && buyUsd < min ? min : null;
}

/** What the row follows, in the panel's language; a company or a coin keeps the name it came with. */
export const followsName = (r: Pick<AssetCatalogRow, "underlying" | "underlyingName">, locale: Locale): string =>
  locale === "uk" && Object.hasOwn(UNDERLYINGS_UK, r.underlying) ? UNDERLYINGS_UK[r.underlying as UnderlyingKey] : r.underlyingName;

/** What a search in the panel's language names: the server knows the English names only. */
export function underlyingsNamed(search: string, locale: Locale): UnderlyingKey[] {
  const q = search.trim().toLowerCase();
  if (locale !== "uk" || q.length < 2) return [];
  return (Object.keys(UNDERLYINGS_UK) as UnderlyingKey[]).filter((k) => UNDERLYINGS_UK[k].toLowerCase().includes(q));
}

/** Whether this buy can be spent on it, in a word; the reason in full is `whyText`'s. */
export type Availability =
  | { kind: "yes" }
  /** From this much a buy it can. */
  | { kind: "from"; usd: number }
  | { kind: "closed" | "measuring" | "unmeasured" | "no" };

export function availability(r: AssetCatalogRow, buyUsd: number): Availability {
  const min = minBuyShown(r, buyUsd);
  if (min !== null) return { kind: "from", usd: min };
  const status = catalogStatus(r);
  if (status.kind === "fine") return { kind: "yes" };
  if (status.kind === "queued") return { kind: "measuring" };
  if (status.kind !== "blocked") return { kind: status.kind };
  const { code, usd } = status.why;
  return (code === "network_fee" || code === "below_minimum") && usd !== null && usd > buyUsd ? { kind: "from", usd } : { kind: "no" };
}
