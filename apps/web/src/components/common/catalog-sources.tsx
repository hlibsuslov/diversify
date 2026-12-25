import { TriangleAlertIcon } from "lucide-react";
import type { AssetKind, CatalogSource, ProviderStatus } from "@diversify/shared";
import { useCatalogSources } from "@/hooks/use-catalog-sources";
import { formatClock, timeAgo } from "@/lib/format";
import { type Translate, useT } from "@/lib/i18n";
import { serverText } from "@/lib/i18n/server-text";

const SOURCES_OF: Record<AssetKind, readonly CatalogSource[]> = {
  crypto: ["coingecko"],
  stock: ["xstocks", "ondo", "bstocks", "backpack"],
  etf: ["xstocks", "ondo", "bstocks", "backpack", "funds"],
  commodity: ["xstocks", "ondo", "bstocks", "backpack", "funds"],
};

/** What an old list says: since when, why, and when it is asked again. Null for one read lately. */
export function sourceText(s: ProviderStatus, t: Translate): string | null {
  if (s.state !== "degraded") return null;
  // Never asked yet: a first start, the answer is on its way.
  if (s.lastSuccessAt === null && s.consecutiveFailures === 0) return null;
  const next = s.openUntil && Date.parse(s.openUntil) > Date.now() ? t("sources.next", { at: formatClock(s.openUntil) }) : null;
  return [
    s.lastSuccessAt ? t("sources.old", { name: s.label, when: timeAgo(s.lastSuccessAt) }) : t("sources.never", { name: s.label }),
    s.lastError ? serverText(s.lastError) : null,
    next,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The lists behind this kind that are out of date; nothing while all are fresh. */
export function OldSources({ kind }: { kind?: AssetKind }) {
  const t = useT();
  const lines = useCatalogSources(kind && SOURCES_OF[kind]).flatMap((s) => sourceText(s, t) ?? []);
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-xs text-warning" data-testid="old-sources">
      {lines.map((line) => (
        <li key={line} className="flex items-start gap-1.5">
          <TriangleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{line}</span>
        </li>
      ))}
    </ul>
  );
}

/** Every list and its age, in one line: "Lists read: CoinGecko 3 h ago · xStocks 5 h ago". */
export function SourceAges() {
  const t = useT();
  const sources = useCatalogSources();
  if (sources.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-muted-foreground tabular-nums">
        {t("sources.read")}: {sources.map((s) => `${s.label} ${s.lastSuccessAt ? timeAgo(s.lastSuccessAt) : "—"}`).join(" · ")}
      </p>
      <OldSources />
    </div>
  );
}
