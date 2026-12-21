import type { ChainKey } from "@diversify/shared";
import { ChainIcon } from "@/components/common/chain-icon";
import { sizeText } from "@/components/common/liquidity-chip-model";
import { chainShortName } from "@/features/wallets/chain-names";
import { formatPct } from "@/lib/format";
import { useT, type Translate } from "@/lib/i18n";
import type { BatchLimit } from "./basket-liquidity";
import { groupByChain } from "./by-chain";
import type { WeightRow } from "./weight-math";

/** The basket in one line: which chains its money goes to, and the token that limits how large a batch may be. */
export function BasketPlaces({
  chain,
  rows,
  limit,
  nameOf,
}: {
  chain: ChainKey;
  rows: WeightRow[];
  limit: BatchLimit | null;
  nameOf: (row: WeightRow) => string;
}) {
  const t = useT();
  const { groups } = groupByChain(rows, chain);
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums" data-testid="basket-places">
      {groups.map((g) => (
        <span key={g.chain} className="inline-flex items-center gap-1.5">
          <ChainIcon chain={g.chain} size={12} />
          {chainShortName(g.chain)} {formatPct(g.bps / 100, { digits: g.bps % 100 === 0 ? 0 : 1 })}
        </span>
      ))}
      {limit && <span className={limit.kind === "over" ? "text-warning" : undefined}>{limitText(limit, nameOf, t)}</span>}
    </p>
  );
}

const OVER = { limit: "baskets.places.overLimit", comfort: "baskets.places.overComfort", closed: "baskets.places.closed" } as const;

function limitText(limit: BatchLimit, nameOf: (row: WeightRow) => string, t: Translate): string {
  switch (limit.kind) {
    case "unmeasured":
      return t.plural("baskets.places.unmeasured", limit.count);
    case "over":
      return t(OVER[limit.severity], { name: nameOf(limit.row) });
    case "upTo":
      return t("baskets.places.upTo", { usd: `${sizeText(roundDown(limit.batchUsd))}${limit.atMax ? "+" : ""}`, name: nameOf(limit.row) });
  }
}

/** Two digits, down: a limit is never rounded up past what was measured. */
function roundDown(usd: number): number {
  const step = 10 ** Math.max(0, Math.floor(Math.log10(usd)) - 1);
  return Math.floor(usd / step) * step;
}
