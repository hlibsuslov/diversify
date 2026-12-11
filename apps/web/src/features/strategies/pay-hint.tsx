import { CHAINS, type ChainKey } from "@diversify/shared";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { payingList, payingWith } from "./strategy-words";

/** What to send to a strategy's address, and what the chain's coin does there: it pays the fees unless the strategy lists it. */
export function PayHint({ chain, assets, className }: { chain: ChainKey; assets: readonly string[]; className?: string }) {
  const t = useT();
  const symbol = CHAINS[chain].nativeSymbol;
  const paying = payingWith(chain, assets);
  // The native coin has its own line, so the list names tokens only.
  const named = payingList(
    { ...paying, native: false },
    symbol,
    (n, other) => t.plural(other ? "strategies.words.otherTokens" : "strategies.words.tokens", n),
    t("strategies.summary.orJoin"),
  );
  return (
    <div className={cn("flex flex-col gap-0.5 text-sm text-pretty", className)}>
      {paying.any ? <p>{t("strategies.deposit.payAny")}</p> : named && <p>{t("strategies.deposit.payWith", { assets: named })}</p>}
      <p className="text-muted-foreground">{t(paying.native ? "strategies.deposit.nativeSpent" : "strategies.deposit.nativeFees", { symbol })}</p>
    </div>
  );
}
