import { ArrowRightIcon } from "lucide-react";
import type { Execution } from "@accrue/shared";
import { AssetSymbol, TokenAmount } from "@/components/common/token-amount";
import { useT } from "@/lib/i18n";

/** "1.2 ETH -> USDC" style summary of what an execution moved. */
export function ExecutionSwap({ execution: ex }: { execution: Execution }) {
  const t = useT();
  const out = ex.actualOut ?? ex.expectedOut;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <TokenAmount chain={ex.chain} asset={ex.assetIn} amount={ex.amountIn} />
      {ex.assetOut && (
        <>
          <ArrowRightIcon className="size-3 text-muted-foreground" aria-label={t("activity.arrowTo")} />
          {out ? <TokenAmount chain={ex.chain} asset={ex.assetOut} amount={out} /> : <AssetSymbol chain={ex.chain} asset={ex.assetOut} />}
        </>
      )}
    </span>
  );
}
