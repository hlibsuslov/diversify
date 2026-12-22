import { CASH, itemChain, type Basket, type Strategy } from "@diversify/shared";
import { Badge } from "@/components/ui/badge";
import { useTokensOnChains } from "@/hooks/use-tokens";
import { useT } from "@/lib/i18n";
import { isStock } from "@/lib/stocks";
import { cn } from "@/lib/utils";
import { activeBasketOf } from "./basket-mix";
import { stockWaitLine } from "./policy-model";

/**
 * How a strategy buys stocks, in one line: its pricing policy as a small chip and, while its stock tokens wait, why ("premium 3.2%
 * > 2%", "waiting for the session · 14:30 UTC", "3 stocks wait · …"). Nothing for a strategy whose basket holds no stock. A paused
 * strategy waits for nothing, so it shows the chip only.
 */
export function StockPolicyLine({ strategy: s, baskets, className }: { strategy: Strategy; baskets: Basket[]; className?: string }) {
  const t = useT();
  const basket = activeBasketOf(s, baskets);
  const tokens = useTokensOnChains((basket?.items ?? []).filter((i) => i.token !== CASH).map((i) => ({ chain: itemChain(i, basket!), address: i.token })));
  // Absent from a server that predates the field.
  const waits = s.state.stockWaits ?? [];
  if (waits.length === 0 && !tokens.some(isStock)) return null;
  const reason = s.enabled ? stockWaitLine(waits, s.pricingPolicy, new Date()) : null;
  return (
    <div className={cn("flex min-w-0 items-baseline gap-x-2 text-xs", className)}>
      <Badge variant="neutral" className="shrink-0" title={t(`strategies.policy.${s.pricingPolicy}.name`)}>
        <span className="sr-only">{t("strategies.stockWait.label")}: </span>
        {t(`strategies.brief.policy.${s.pricingPolicy}`)}
      </Badge>
      {reason && (
        // Wraps: a cut line would lose the time it waits for.
        <span className="min-w-0 text-muted-foreground">{reason}</span>
      )}
    </div>
  );
}
