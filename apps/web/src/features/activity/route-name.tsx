import type { BridgeOp } from "@diversify/shared";
import { chainShortName } from "@/features/wallets/chain-names";
import { useT } from "@/lib/i18n";

/** "Ethereum → Solana", read as "Ethereum to Solana". */
export function RouteName({ op }: { op: BridgeOp }) {
  const t = useT();
  return (
    <>
      {chainShortName(op.sourceChain)}
      <span aria-hidden="true"> → </span>
      <span className="sr-only"> {t("activity.arrowTo")} </span>
      {chainShortName(op.destChain)}
    </>
  );
}
