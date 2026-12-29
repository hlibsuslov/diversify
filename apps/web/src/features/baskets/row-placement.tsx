import type { ChainKey, Placement, PlacementOption, PlacementRequest } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChainComparison } from "@/components/common/chain-comparison";
import { compareRequest, costWithPct, optionWho, sameToken, stateText } from "@/components/common/chain-comparison-model";
import { RetryLine } from "@/components/common/states";
import { useDebounced } from "@/hooks/use-debounced";
import { usePlacement } from "@/hooks/use-tokens";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT, type Translate } from "@/lib/i18n";

type Line = { tone: "muted" | "warning"; text: string };
/** Why the engine wouldn't choose this token now, for one it doesn't recommend: the rule it fails, or what isn't known yet. */
export function notRecommendedText(o: PlacementOption, t: Translate): string {
  const why = o.state === "unmeasured" && o.why && o.why.code !== "not_measured" && o.why.code !== "outdated" ? o.why.code : null;
  const reason =
    why === "market_closed"
      ? t(o.costPct.total === null ? "baskets.finder.marketClosed" : "compare.measuredClosed")
      : why
        ? t(`compare.why.${why}`, { usd: "—", pct: "—" })
        : t("baskets.finder.notMeasured");
  return t("baskets.lanes.notRecommended", { why: reason });
}

/**
 * Why this chain, in one line: the best chain for this token (and what a buy costs there), the rule it fails, or a chain where the
 * same buy costs less. One the rules can't judge yet says it isn't recommended, and why.
 */
export function placementLine(placement: Placement | undefined, chain: ChainKey, token: string, t: Translate): Line | null {
  if (!placement) return null;
  const mine = placement.options.find((o) => o.chain === chain && o.address.toLowerCase() === token.toLowerCase());
  if (!mine) return null;
  if (mine.recommended && mine.costPct.total !== null)
    return { tone: "muted", text: t("baskets.lanes.best", { cost: costWithPct(mine.costPct.total, placement.buyUsd) }) };
  const best = placement.options.find((o) => o.recommended);
  if (mine.state === "fails") {
    const failed = stateText(mine, best, t, placement.buyUsd);
    return failed ? { tone: "warning", text: failed } : null;
  }
  if (mine.eligible === null) return { tone: "muted", text: notRecommendedText(mine, t) };
  // Cheaper only when both costs are known and differ in the two digits shown.
  if (mine.eligible !== true || !best || mine.costPct.total === null || best.costPct.total === null) return null;
  if (mine.costPct.total - best.costPct.total < 0.005) return null;
  const where = { chain: chainShortName(best.chain), cost: costWithPct(best.costPct.total, placement.buyUsd) };
  // Another issuer's token is another instrument: named, and no fault of this chain.
  return best.issuer === mine.issuer
    ? { tone: "warning", text: t("baskets.lanes.cheaper", where) }
    : { tone: "muted", text: t("baskets.lanes.cheaperIssuer", { ...where, issuer: optionWho(best) }) };
}

export interface PlacedToken {
  chain: ChainKey;
  token: string;
  buyUsd: number;
  /** Where the basket's money lands: the cost then counts moving it. */
  deposit?: PlacementRequest["deposit"];
  /** Puts another option in this one's place. Without it the comparison only reads. */
  onUse?: (option: PlacementOption) => void;
}

/** The placement of a row's asset. A slider dragged over many weights asks once it holds still, and a row out of sight doesn't ask. */
export function useRowPlacement({ chain, token, buyUsd, deposit }: Omit<PlacedToken, "onUse">, ask = true) {
  const buy = useDebounced(buyUsd, 400);
  return usePlacement(ask && token.length >= 20 ? compareRequest({ chain, address: token }, buy, deposit) : null);
}

/**
 * Every chain and issuer of a row's asset, a line each, with "Use" on the ones that may take this one's place. Mounted with the
 * row's details: nothing is asked before it opens. `onDone` runs after "Use".
 */
export function Comparison({ onUse, onDone, compact = false, ...placed }: PlacedToken & { onDone?: () => void; compact?: boolean }) {
  const t = useT();
  const placement = useRowPlacement(placed);
  const current = { chain: placed.chain, address: placed.token };
  if (placement.isError && !placement.data)
    return (
      <RetryLine text={placement.error instanceof Error ? placement.error.message : t("baskets.finder.failed")} onRetry={() => void placement.refetch()} />
    );
  if (!placement.data) return <Skeleton className="h-20 w-full" />;
  return (
    <ChainComparison
      compact={compact}
      placement={placement.data}
      current={current}
      moving={placed.deposit !== undefined}
      {...(onUse && {
        action: (o: PlacementOption) =>
          !sameToken(o, current) &&
          o.eligible !== false && (
            <Button
              type="button"
              size="xs"
              variant={o.recommended ? "default" : "outline"}
              aria-label={t("compare.useLabel", { name: `${optionWho(o)} · ${chainShortName(o.chain)}` })}
              onClick={() => {
                onUse(o);
                onDone?.();
              }}
            >
              {t("compare.use")}
            </Button>
          ),
      })}
    />
  );
}
