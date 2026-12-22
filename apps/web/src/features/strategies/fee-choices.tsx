import type { ChainKey, LaneWait, Strategy } from "@diversify/shared";
import { Link } from "react-router";
import { toast } from "sonner";
import { CopyTextButton } from "@/components/common/copy-button";
import { Button } from "@/components/ui/button";
import { chainShortName } from "@/features/wallets/chain-names";
import { useLaneTransfers } from "@/hooks/use-strategies";
import { formatPct } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { feeBlock } from "./fee-block";

/**
 * What the owner can do about a move the fee limit holds, where the wait is said: raise the limit (the field opens with the value
 * filled in, saved by the owner, since it is every strategy's), send to that chain directly, or buy where the money is.
 */
export function FeeChoices({ strategy, chain, wait }: { strategy: Strategy; chain: ChainKey; wait: LaneWait }) {
  const t = useT();
  const toggle = useLaneTransfers();
  const block = feeBlock(wait.wait);
  if (!block) return null;
  const address = strategy.lanes.find((l) => l.chain === chain)?.address;
  const off = () =>
    toggle.mutateAsync({ id: strategy.id, on: false }).then(
      () => toast.success(t("strategies.laneSwitch.off")),
      () => undefined,
    );
  return (
    <div className="flex flex-wrap gap-2 pt-1">
      {block.raiseTo !== null && (
        <Button asChild variant="outline">
          <Link to={`/settings?bridgeFee=${block.raiseTo}&for=${block.usd}#cross-chain`}>
            {t("strategies.feeWait.raise", { pct: formatPct(block.raiseTo, { digits: 1 }) })}
          </Link>
        </Button>
      )}
      {address && (
        <CopyTextButton value={address} variant="outline">
          {t("strategies.feeWait.send", { chain: chainShortName(chain) })}
        </CopyTextButton>
      )}
      <Button type="button" variant="outline" disabled={toggle.isPending} onClick={() => void off()}>
        {t("strategies.feeWait.spend", { chain: chainShortName(wait.from.chain) })}
      </Button>
    </div>
  );
}
