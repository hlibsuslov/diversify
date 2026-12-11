import type { ChainKey } from "@diversify/shared";
import { CHAINS } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import { ChainIcon } from "./chain-icon";

export function ChainBadge({ chain }: { chain: ChainKey }) {
  const t = useT();
  const meta = CHAINS[chain];
  const name = meta.name.replace(" (testnet)", "").replace("BNB Smart Chain", "BNB Chain");
  return (
    <Badge variant="outline" className="gap-1.5 pl-1.5">
      <ChainIcon chain={chain} size={12} />
      {name}
      {meta.testnet && chain !== "mock" ? t("status.test") : ""}
    </Badge>
  );
}
