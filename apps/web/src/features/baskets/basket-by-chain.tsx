import { useMemo } from "react";
import { CircleDollarSignIcon } from "lucide-react";
import type { ChainKey, LanePreviewRequest } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { costWithPct } from "@/components/common/chain-comparison-model";
import { useDebounced } from "@/hooks/use-debounced";
import { useLanePreviewOf } from "@/hooks/use-crosschain";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct, formatUsd } from "@/lib/format";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { depositSplit, groupByChain, laneCost, lanePreviewRequest, type ChainGroup, type LaneCost } from "./by-chain";
import type { BasketEditor } from "./use-basket-editor";
import { CASH_TINT, chainTint } from "./weight-bar";

/** A share as short as it is exact: 40%, 54.5%, 20.86%. */
export const shareText = (bps: number) => formatPct(bps / 100, { digits: bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2 });

/** The basket by the chain the engine buys each row on, and what a typical batch landing on the basket's chain costs to spread. */
export interface ChainCosts {
  /** The chains in the bar's order: the basket's own first. */
  groups: ChainGroup[];
  cashBps: number;
  /** What moving a chain's share costs; null while it is asked, and when nothing is owed there. */
  costOf: (chain: ChainKey) => LaneCost | null;
  /** The batch the costs were asked for: never read against one typed after. */
  usd: number;
  /** One batch in two parts, once the answer is in: what stays on the basket's chain and what goes to the others. */
  split: { stays: number; moves: number } | null;
  /** Why the costs can't be said; null when they can. */
  failed: string | null;
}

/**
 * A view of the placement, never a choice: an asset's chain changes only with the asset or its issuer (ADR 0002). The cost is
 * advice; it never changes a weight.
 */
export function useChainCosts(editor: BasketEditor): ChainCosts {
  const { rows, batchUsd } = editor;
  const chain = editor.form.chain;
  const { groups, cashBps } = groupByChain(rows, chain);
  const coin = editor.deposit?.coin;
  // Weights dragged on a slider ask once they hold still; the same request is the same cache entry.
  // The batch travels with its request, so a preview is never read against a batch typed after it was asked.
  const key = useDebounced(JSON.stringify({ request: lanePreviewRequest(groups, cashBps, chain, batchUsd, coin), usd: batchUsd }), 400);
  const { request, usd } = useMemo(() => JSON.parse(key) as { request: LanePreviewRequest | null; usd: number }, [key]);
  const preview = useLanePreviewOf(request);
  const data = request ? preview.data : undefined;
  const split = data ? depositSplit(data, usd) : null;
  return {
    groups,
    cashBps,
    costOf: (on) => (on === chain ? { kind: "home" } : data ? laneCost(data, on, usd) : null),
    usd,
    split: split && { stays: split.stays, moves: split.owed },
    failed: request && preview.isError ? (preview.error instanceof Error ? preview.error.message : String(preview.error)) : null,
  };
}

const LINE = "grid grid-cols-[10px_16px_minmax(0,1fr)_auto] items-baseline gap-x-2";
const SWATCH = "size-2.5 self-center rounded-[3px]";
const NAME = "flex min-w-0 flex-wrap items-baseline gap-x-1.5";

/** The rail's list of chains: each with its tint in the bar, what moving its share costs, and its share. Stablecoins last. */
export function BasketChains({ costs }: { costs: ChainCosts }) {
  const t = useT();
  const { groups, cashBps } = costs;
  if (groups.length === 0 && cashBps === 0) return null;
  return (
    <ul className="flex flex-col gap-1.5 text-sm" data-testid="basket-chains">
      {groups.map((g, place) => (
        <li key={g.chain} className={LINE}>
          <span aria-hidden="true" className={SWATCH} style={{ background: chainTint(place, true) }} />
          <ChainIcon chain={g.chain} size={16} className="self-center" />
          <span className={NAME}>
            <span className="font-medium">{chainShortName(g.chain)}</span>
            <CostNote cost={costs.costOf(g.chain)} usd={costs.usd} />
          </span>
          <span className="font-medium tabular-nums">{shareText(g.bps)}</span>
        </li>
      ))}
      {cashBps > 0 && (
        <li className={LINE}>
          <span aria-hidden="true" className={SWATCH} style={{ background: CASH_TINT }} />
          <CircleDollarSignIcon className="size-4 self-center text-muted-foreground" aria-hidden="true" />
          <span className={NAME}>
            <span className="font-medium">{t("baskets.bar.stablecoins")}</span>
            <span className="text-xs text-muted-foreground">{t("baskets.byChain.cash")}</span>
          </span>
          <span className="font-medium tabular-nums">{shareText(cashBps)}</span>
        </li>
      )}
    </ul>
  );
}

/** Under the batch: where one batch goes, or why that can't be said. */
export function BatchSplit({ costs, chain }: { costs: ChainCosts; chain: ChainKey }) {
  const t = useT();
  return (
    <>
      {costs.split && (
        <p className="text-xs text-muted-foreground" data-testid="by-chain-deposit">
          <span className="tabular-nums">
            {t("baskets.editor.split", { stays: formatUsd(costs.split.stays), chain: chainShortName(chain), moves: formatUsd(costs.split.moves) })}
          </span>{" "}
          {t("baskets.byChain.switches")}
        </p>
      )}
      {costs.failed && (
        <p role="status" className="text-xs text-warning">
          {t("baskets.byChain.noCost", { reason: costs.failed })}
        </p>
      )}
    </>
  );
}

function CostNote({ cost, usd }: { cost: LaneCost | null; usd: number }) {
  const t = useT();
  if (!cost) return null;
  const text =
    cost.kind === "home"
      ? t("baskets.byChain.home")
      : cost.kind === "never"
        ? t("baskets.byChain.never")
        : cost.live
          ? t("baskets.byChain.moves", { cost: costWithPct(cost.pct, usd) })
          : `${t("baskets.byChain.moves", { cost: costWithPct(cost.pct, usd) })} · ${t("baskets.byChain.planOnly")}`;
  return (
    <span className={cn("text-xs", cost.kind === "never" || (cost.kind === "moves" && !cost.live) ? "text-warning" : "text-muted-foreground")}>{text}</span>
  );
}
