import type { TopUp } from "@diversify/shared";
import { CopyTextButton } from "@/components/common/copy-button";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";

/** The deposit that ends a pot's wait for its size, with the address it goes to: the server has counted the split over the lanes in. */
export function TopUpLine({ topUp, copy = true }: { topUp: TopUp; copy?: boolean }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
      <p className="min-w-0 flex-1 basis-48 text-xs font-medium tabular-nums">
        {t("strategies.wait.topUp", { amount: topUp.depositUsd.toFixed(2), coin: topUp.coin, chain: chainShortName(topUp.chain) })}
      </p>
      {copy && (
        <CopyTextButton value={topUp.address} size="default" variant="outline">
          {t("explorer.copyAddress")}
        </CopyTextButton>
      )}
    </div>
  );
}
