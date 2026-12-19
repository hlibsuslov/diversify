import { useMemo } from "react";
import { CircleDollarSignIcon } from "lucide-react";
import type { ChainKey, LanePreviewRequest } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { useDebounced } from "@/hooks/use-debounced";
import { useLanePreviewOf } from "@/hooks/use-crosschain";
import { useStrategies } from "@/hooks/use-strategies";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { usesBasket } from "./basket-liquidity";
import { depositCoin, depositSplit, groupByChain, laneCost, lanePreviewRequest, type LaneCost } from "./by-chain";
import { PlacementReason } from "./row-placement";
import type { WeightRow } from "./weight-math";

const pct = (bps: number) => formatPct(bps / 100, { digits: bps % 100 === 0 ? 0 : 1 });

/**
 * The basket by chain, read-only: where the engine places each asset (with its reason), each chain's share, and what moving that
 * share costs for a typical batch arriving on the basket's chain. A view of the placement, never a choice: an asset's chain
 * changes only with the asset or its issuer (ADR 0002). The cost is advice; it never changes a weight.
 */
export function BasketByChain({
  basketId,
  chain,
  rows,
  rowName,
  depositUsd,
}: {
  basketId: string | undefined;
  chain: ChainKey;
  rows: WeightRow[];
  rowName: (row: WeightRow, i: number) => string;
  depositUsd: number;
}) {
  const t = useT();
  const { groups, cashBps } = groupByChain(rows, chain);
  const strategies = useStrategies().data ?? [];
  const coin = depositCoin(
    chain,
    strategies.filter((s) => basketId !== undefined && s.chain === chain && usesBasket(s, basketId)).map((s) => s.triggerAssets),
  );
  // Weights dragged on a slider ask once they hold still; the same request is the same cache entry.
  // The deposit travels with its request, so a preview is never read against a batch typed after it was asked.
  const key = useDebounced(JSON.stringify({ request: lanePreviewRequest(groups, cashBps, chain, depositUsd, coin), depositUsd }), 400);
  const { request, depositUsd: asked } = useMemo(() => JSON.parse(key) as { request: LanePreviewRequest | null; depositUsd: number }, [key]);
  const preview = useLanePreviewOf(request);
  const data = request ? preview.data : undefined;
  const split = data && depositSplit(data, asked);

  return (
    <div className="flex flex-col gap-3" data-testid="basket-by-chain">
      <ul className="flex flex-col divide-y divide-border/70 text-sm">
        {groups.map((g) => (
          <li key={g.chain} className="flex min-w-0 flex-col gap-1.5 py-2.5 first:pt-0">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
              <ChainIcon chain={g.chain} size={16} />
              <span className="font-medium">{chainShortName(g.chain)}</span>
              <span className="tabular-nums text-muted-foreground">{pct(g.bps)}</span>
              <CostNote cost={g.chain === chain ? { kind: "home" } : data ? laneCost(data, g.chain, asked) : null} />
            </div>
            <ul className="flex flex-col gap-1 pl-6">
              {g.rows.map(({ row, i }) => (
                <li key={i} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="font-medium">{rowName(row, i)}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{pct(row.bps)}</span>
                  {row.token && <PlacementReason chain={g.chain} token={row.token} buyUsd={depositUsd * (row.bps / 10_000)} />}
                </li>
              ))}
            </ul>
          </li>
        ))}
        {cashBps > 0 && (
          <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 py-2.5">
            <CircleDollarSignIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="font-medium">{t("baskets.bar.stablecoins")}</span>
            <span className="tabular-nums text-muted-foreground">{pct(cashBps)}</span>
            <span className="text-xs text-muted-foreground sm:ml-auto">{t("baskets.byChain.cash")}</span>
          </li>
        )}
      </ul>
      {split && (
        <div className="flex flex-col gap-0.5 text-xs text-muted-foreground" data-testid="by-chain-deposit">
          <p className="tabular-nums">
            {t("baskets.byChain.deposit", { usd: formatUsd(asked), chain: chainShortName(chain), stays: formatUsd(split.stays), owed: formatUsd(split.owed) })}
          </p>
          <p>{t("baskets.byChain.switches")}</p>
        </div>
      )}
      {request && preview.isError && (
        <p role="status" className="text-xs text-warning">
          {t("baskets.byChain.noCost", { reason: preview.error instanceof Error ? preview.error.message : String(preview.error) })}
        </p>
      )}
    </div>
  );
}

function CostNote({ cost }: { cost: LaneCost | null }) {
  const t = useT();
  if (!cost) return null;
  const text =
    cost.kind === "home"
      ? t("baskets.byChain.home")
      : cost.kind === "never"
        ? t("baskets.byChain.never")
        : cost.live
          ? t("baskets.byChain.moves", { pct: formatPct(cost.pct, { digits: cost.pct < 0.1 ? 2 : 1 }) })
          : `${t("baskets.byChain.moves", { pct: formatPct(cost.pct, { digits: cost.pct < 0.1 ? 2 : 1 }) })} · ${t("baskets.byChain.planOnly")}`;
  return (
    <span
      className={
        cost.kind === "never" || (cost.kind === "moves" && !cost.live) ? "text-xs text-warning sm:ml-auto" : "text-xs text-muted-foreground sm:ml-auto"
      }
    >
      {text}
    </span>
  );
}
