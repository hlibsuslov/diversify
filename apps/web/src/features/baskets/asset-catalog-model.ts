/** How a catalog row reads, as plain data (test/asset-catalog-model.test.ts). The ranking and its reasons come from the server. */
import { type AssetCatalogRow, type MeasureWait, ownSizeUsd, type PlacementWhy, type UnderlyingKey } from "@diversify/shared";
import type { Locale } from "@/lib/i18n";
import { UNDERLYINGS_UK } from "@/lib/i18n/underlyings";

const DEFAULT_BUY_USD = 5;

export const defaultBuyUsd = (sliceUsd: number | undefined): number => sliceUsd ?? DEFAULT_BUY_USD;

/** One row's share of the typical batch; undefined when no strategy (and nobody) has said what a batch is. */
export function typicalSliceUsd(known: boolean, batchUsd: number, rows: number): number | undefined {
  return known && batchUsd > 0 ? ownSizeUsd(Math.max(0.1, batchUsd / Math.max(1, rows))) : undefined;
}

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

export function matchesSearch(r: AssetCatalogRow, search: string, locale: Locale = "en"): boolean {
  const q = search.trim().toLowerCase();
  return [r.ticker, r.name, r.underlyingName, followsName(r, locale), rowOption(r)?.symbol ?? ""].some((s) => s.toLowerCase().includes(q));
}
