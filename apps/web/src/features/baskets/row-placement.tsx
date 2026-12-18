import { useMemo } from "react";
import type { ChainKey, Placement } from "@diversify/shared";
import { ChainBadge } from "@/components/common/chain-badge";
import { useDebounced } from "@/hooks/use-debounced";
import { usePlacement } from "@/hooks/use-tokens";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type Line = { tone: "muted" | "warning"; text: string };

/**
 * Why this chain, in one line: the cheapest place for this token (and what a buy costs there), a cheaper one on another chain, or
 * the rule it fails. Nothing when the placement can't tell yet: the chip alone says where it is.
 */
export function placementLine(placement: Placement | undefined, chain: ChainKey, token: string, t: Translate): Line | null {
  if (!placement) return null;
  const mine = placement.options.find((o) => o.chain === chain && o.address.toLowerCase() === token.toLowerCase());
  if (!mine) return null;
  if (mine.recommended && mine.costPct.total !== null) return { tone: "muted", text: t("baskets.lanes.best", { pct: formatPct(mine.costPct.total) }) };
  const best = placement.options.find((o) => o.recommended);
  if (best && best !== mine && best.costPct.total !== null) {
    return { tone: "warning", text: t("baskets.lanes.cheaper", { chain: chainShortName(best.chain), pct: formatPct(best.costPct.total) }) };
  }
  const failed = mine.checks.find((c) => c.ok === false);
  return failed ? { tone: "warning", text: failed.text } : null;
}

/**
 * The chain of a basket row when the basket spans chains: a chip with its name and, next to it, the engine's reason (placement of
 * this very token at this row's buy). The owner chose what to buy; the chain is the engine's choice.
 */
export function RowPlacement({ chain, token, buyUsd }: { chain: ChainKey; token: string; buyUsd: number }) {
  return (
    <>
      <ChainBadge chain={chain} />
      <PlacementReason chain={chain} token={token} buyUsd={buyUsd} />
    </>
  );
}

/** The engine's reason for a token's chain, in one line, or nothing while it can't tell. */
export function PlacementReason({ chain, token, buyUsd }: { chain: ChainKey; token: string; buyUsd: number }) {
  const t = useT();
  // A slider dragged over many weights asks once it holds still, for a buy rounded to the dollar.
  const buy = useDebounced(Math.max(1, Math.round(buyUsd)), 400);
  const request = useMemo(() => ({ chain, token, buyUsd: buy }), [chain, token, buy]);
  const placement = usePlacement(token.length >= 20 ? request : null);
  const line = placementLine(placement.data, chain, token, t);
  return line ? <span className={cn("text-xs", line.tone === "warning" ? "text-warning" : "text-muted-foreground")}>{line.text}</span> : null;
}
