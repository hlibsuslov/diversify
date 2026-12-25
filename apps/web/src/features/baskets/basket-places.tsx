import { sizeText } from "@/components/common/liquidity-chip-model";
import { useT, type Translate } from "@/lib/i18n";
import type { BatchLimit } from "./basket-liquidity";
import type { WeightRow } from "./weight-math";

/** The line under the batch: the token that limits how large a batch may be, or how many are not measured yet. */
export function BatchLimitLine({ limit, nameOf }: { limit: BatchLimit; nameOf: (row: WeightRow) => string }) {
  const t = useT();
  return (
    <p className={limit.kind === "over" ? "text-sm text-warning" : "text-xs text-muted-foreground"} data-testid="basket-limit">
      {limitText(limit, nameOf, t)}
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
