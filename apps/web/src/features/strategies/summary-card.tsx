import { CHAINS, type Basket, type ChainKey, type Wallet } from "@diversify/shared";
import { useT } from "@/lib/i18n";
import type { StrategyDraft } from "./strategy-draft";
import { describeStrategy } from "./strategy-summary";

interface Props {
  draft: StrategyDraft;
  wallet: Wallet | undefined;
  chain: ChainKey | undefined;
  baskets: Basket[];
}

/** The strategy read back in two short sentences. */
export function SummaryCard({ draft, wallet, chain, baskets }: Props) {
  const t = useT();
  const sentences = describeStrategy(draft, { walletLabel: wallet?.label, chain, nativeSymbol: chain ? CHAINS[chain].nativeSymbol : undefined, baskets });
  return (
    <p className="text-sm leading-relaxed text-pretty text-muted-foreground" aria-live="polite" aria-label={t("strategies.summary.label")}>
      {sentences.join(" ")}
    </p>
  );
}
