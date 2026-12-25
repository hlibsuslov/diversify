import type { Basket, ChainKey, Placement, PlacementOption } from "@diversify/shared";
import { CASH } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { compareRequest, costUsdText, optionWho } from "@/components/common/chain-comparison-model";
import { useDebounced } from "@/hooks/use-debounced";
import { usePlacement } from "@/hooks/use-tokens";
import { chainName } from "@/lib/chains";
import { useT } from "@/lib/i18n";

/** The first option on `home` that passes every rule and the engine may choose (ADR 0027), for a share or fund; undefined otherwise, or while any of that isn't known. */
export function homeOption(placement: Placement | undefined, home: ChainKey): PlacementOption | undefined {
  if (!placement || (placement.kind !== "stock" && placement.kind !== "etf")) return undefined;
  return placement.options.find((o) => o.chain === home && o.eligible === true && !o.ownerPicked);
}

/**
 * Before a basket takes a second chain: the same company's token on its own chain, when the placement rules pass it at this size
 * (the engine's ranking, first one). Nothing for crypto, while unmeasured, or when none passes: never a guess.
 */
export function SameCompany({
  token,
  home,
  buyUsd,
  onUse,
  ask = true,
}: {
  token: { chain: ChainKey; address: string };
  home: ChainKey;
  buyUsd: number;
  onUse?: (option: PlacementOption) => void;
  /** False for a row out of sight: nothing is asked for it. */
  ask?: boolean;
}) {
  const t = useT();
  // A batch size being typed asks once it holds still, as the row's own placement does.
  const buy = useDebounced(buyUsd, 400);
  const placement = usePlacement(!ask || token.chain === home ? null : compareRequest(token, buy));
  const data = placement.data;
  const option = token.chain === home ? undefined : homeOption(data, home);
  if (!data || !option) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="same-company">
      <span className="min-w-0">
        {t("baskets.sameCompany.text", {
          symbol: option.symbol,
          chain: chainName(home),
          who: optionWho(option),
          cost: costUsdText(option.costPct.total, data.buyUsd),
        })}
      </span>
      {onUse && (
        <Button type="button" size="sm" variant="outline" onClick={() => onUse(option)}>
          {t("baskets.sameCompany.use", { symbol: option.symbol })}
        </Button>
      )}
    </span>
  );
}

/** The same, for every token a saved basket holds off its own chain; `batchUsd` sizes each row's buy. */
export function BasketSameCompany({ basket, batchUsd }: { basket: Basket | undefined; batchUsd: number }) {
  if (!basket) return null;
  return basket.items.flatMap((i) =>
    i.chain && i.chain !== basket.chain && i.token !== CASH
      ? [
          <SameCompany
            key={`${i.chain}:${i.token}`}
            token={{ chain: i.chain, address: i.token }}
            home={basket.chain}
            buyUsd={(batchUsd * i.weightBps) / 10_000}
          />,
        ]
      : [],
  );
}
