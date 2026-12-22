import { useState } from "react";
import type { PlacementOption } from "@diversify/shared";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useDebounced } from "@/hooks/use-debounced";
import { usePlacement } from "@/hooks/use-tokens";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";
import { ChainComparison } from "./chain-comparison";
import { compareRequest, costWithPct, optionWho, type TokenRef } from "./chain-comparison-model";
import { sizeText } from "./liquidity-chip-model";
import { RetryLine } from "./states";

/** The picker doesn't know the weight yet: the size the list's own grades are read at. */
const BUY_USD = 100;

/**
 * Under the picker's list: where the token the person is on is best bought, in one line, with the comparison a click away. Outside the
 * list, because its rows are options and can hold no control.
 */
export function PickerPlaces({
  token,
  symbol,
  onPick,
  picked,
}: {
  token: TokenRef;
  symbol: string;
  onPick?: (o: PlacementOption) => void;
  picked?: (o: PlacementOption) => boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // Arrow keys run over many rows: ask about the one they stop on.
  const settled = useDebounced(`${token.chain}|${token.address}|${symbol}`, 400);
  const [chain, address, name] = settled.split("|") as [TokenRef["chain"], string, string];
  const placement = usePlacement(address.length >= 20 ? compareRequest({ chain, address }, BUY_USD) : null);
  if (!placement.data) {
    if (!placement.isLoading && !placement.isError) return null;
    return (
      <div className="flex min-h-10 shrink-0 items-center border-t px-4 py-2 sm:px-6" data-testid="picker-places">
        {placement.isError ? (
          <RetryLine text={t("compare.failed", { name })} onRetry={() => void placement.refetch()} />
        ) : (
          <Skeleton aria-hidden="true" className="h-4 w-56 max-w-full" />
        )}
      </div>
    );
  }
  const { options } = placement.data;
  const best = options.find((o) => o.state === "best");
  const usd = sizeText(BUY_USD);
  return (
    <div className="flex shrink-0 flex-col gap-1 border-t px-4 py-2 sm:px-6" data-testid="picker-places">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 text-xs text-muted-foreground tabular-nums">
          {best
            ? t("compare.bestOn", {
                name,
                chain: `${chainShortName(best.chain)}${best.issuer ? ` (${optionWho(best)})` : ""}`,
                cost: best.costPct.total === null ? "—" : costWithPct(best.costPct.total, placement.data.buyUsd),
                usd,
              })
            : t(options.some((o) => o.state === "unmeasured") ? "compare.noneYet" : "compare.noneFits", { name, usd })}
        </p>
        <Button type="button" variant="ghost" size="xs" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? "compare.hide" : "compare.show")}
        </Button>
      </div>
      {open && (
        <div className="max-h-56 overflow-y-auto overscroll-contain">
          <ChainComparison
            placement={placement.data}
            moving={false}
            {...(onPick && {
              action: (o: PlacementOption) => (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={o.eligible === false || picked?.(o)}
                  aria-label={t("compare.pickLabel", { name: `${optionWho(o)} · ${chainShortName(o.chain)}` })}
                  onClick={() => onPick(o)}
                >
                  {t("compare.pick")}
                </Button>
              ),
            })}
          />
        </div>
      )}
    </div>
  );
}
