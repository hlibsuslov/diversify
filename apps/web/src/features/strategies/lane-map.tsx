import type { Basket, Strategy } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { CopyButton } from "@/components/common/copy-button";
import { TokenStack } from "@/components/common/token-stack";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct, shortMiddle } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { activeBasketOf } from "./basket-mix";
import { laneRows } from "./lane-gate";
import { Heading } from "./strategy-ui";

/**
 * The basket by chain, as the engine placed it: each lane's share, its tokens and the strategy's wallet there. A view, not a choice:
 * the chain of a token follows its placement. Nothing for a strategy on one chain.
 */
export function LaneMap({ strategy, baskets }: { strategy: Strategy; baskets: Basket[] }) {
  const t = useT();
  const rows = laneRows(strategy.lanes, activeBasketOf(strategy, baskets));
  if (rows.length === 0) return null;
  return (
    <section aria-label={t("strategies.laneMap.title")} className="flex min-w-0 flex-col gap-2">
      <Heading>{t("strategies.laneMap.title")}</Heading>
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {rows.map((row) => (
          <li key={row.chain} className="flex min-w-0 flex-col gap-1 py-2 first:pt-0 last:pb-0">
            <span className="inline-flex min-w-0 items-center gap-2">
              <ChainIcon chain={row.chain} size={16} />
              <span className="font-medium">{chainShortName(row.chain)}</span>
              <span className="tabular-nums text-muted-foreground">{formatPct(row.bps / 100, { digits: row.bps % 100 === 0 ? 0 : 1 })}</span>
              {row.tokens.length > 0 && <TokenStack chain={row.chain} tokens={row.tokens} max={5} size="xs" />}
            </span>
            <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <span>{t("strategies.laneMap.wallet")}</span>
              <span data-private className="font-mono text-foreground" title={row.address}>
                {shortMiddle(row.address, 6, 4)}
              </span>
              <CopyButton value={row.address} label={t("explorer.copyAddress")} />
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
