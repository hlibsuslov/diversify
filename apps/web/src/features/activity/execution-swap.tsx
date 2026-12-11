import { ArrowRightIcon } from "lucide-react";
import type { Execution } from "@diversify/shared";
import { AssetSymbol, TokenAmount } from "@/components/common/token-amount";
import { useT } from "@/lib/i18n";

/** "1.2 ETH -> USDC" style summary of what an execution moved. */
export function ExecutionSwap({ execution: ex }: { execution: Execution }) {
  const t = useT();
  const out = ex.actualOut ?? ex.expectedOut;
  // A confirmed amount the receipt could not prove is the guaranteed minimum, never shown as if it had been received.
  const minimum = ex.actualOut !== null && ex.outMeasured === false && ex.mode === "live";
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <TokenAmount chain={ex.chain} asset={ex.assetIn} amount={ex.amountIn} />
      {ex.assetOut && (
        <>
          <ArrowRightIcon className="size-3 text-muted-foreground" aria-label={t("activity.arrowTo")} />
          {out ? (
            <span className="inline-flex items-center gap-1">
              {minimum && (
                <span role="img" title={t("activity.guaranteedMin")} aria-label={t("activity.guaranteedMin")} className="cursor-help text-muted-foreground">
                  ≥
                </span>
              )}
              <TokenAmount chain={ex.chain} asset={ex.assetOut} amount={out} />
            </span>
          ) : (
            <AssetSymbol chain={ex.chain} asset={ex.assetOut} />
          )}
        </>
      )}
    </span>
  );
}
